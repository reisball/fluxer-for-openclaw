import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const channelId = "fluxer-for-openclaw";
const { schema, uiHints } = JSON.parse(readFileSync(new URL("../openclaw.plugin.json", import.meta.url), "utf8"))
  .channelConfigs[channelId];

test("the manifest exposes only shared behavior and named accounts at the channel root", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.openclaw.channel.doctorCapabilities.dmAllowFromMode, "nestedOnly");
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(Object.keys(schema.properties).sort(), ["accounts", "behavior", "dm", "enabled"]);
  const { accounts, behavior, dm } = schema.properties;
  const named = accounts.additionalProperties;
  assert.equal(named.additionalProperties, false);
  assert.deepEqual(named.allOf[0].then.required, ["origin", "token"]);
  assert.deepEqual(named.properties.behavior, behavior);
  assert.deepEqual(named.properties.dm.properties.behavior, dm.properties.behavior);
  assert.deepEqual(Object.keys(dm.properties), ["behavior"]);
  assert.ok(named.properties.token);
  assert.equal(uiHints["accounts.*.token"].sensitive, true);
  for (const path of Object.keys(uiHints)) {
    let field = schema;
    for (const key of path.split(".")) {
      field = key === "*" ? field.additionalProperties : field.properties[key];
      assert.ok(field, path);
    }
  }
});

let hasSdk = true;
try {
  import.meta.resolve("openclaw/plugin-sdk/channel-secret-basic-runtime");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
  hasSdk = false;
}

const sdk = { skip: !hasSdk && "Requires an installed OpenClaw peer SDK" };
const account = (alpha: unknown) => ({ accounts: { alpha } });

test("OpenClaw validates standalone enabled named account configs", sdk, async () => {
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const origin = "https://fluxer.example";
  const named = { enabled: true, origin, token: "fixture-plaintext",
    access: { communityIds: ["42", "43"], channelIds: ["44"], channelAllowFrom: { "44": ["45"] } },
    dm: { policy: "allowlist", allowFrom: ["45"] }, behavior: { statusCard: { replyToMessage: true } },
  };
  const secretRef = { source: "env", provider: "default", id: "FLUXER_SECONDARY_TOKEN" };
  const accepts = (value: unknown) => validateJsonSchemaValue({ schema, value }).ok;
  for (const source of ["env", "file", "exec", "store"]) {
    assert.ok(accepts({ accounts: { "alpha-1_a": named, beta: { ...named, token: { ...secretRef, source } } } }));
  }
  for (const value of [{}, { enabled: true }, { accounts: {} }, account({ enabled: false }), account({})]) {
    assert.ok(accepts(value));
  }
  for (const value of [{ enabled: true, origin, guildId: "42", agentId: "main" }, { token: "fixture-plaintext" },
    account({ enabled: true }), account({ enabled: true, origin }), account({ enabled: true, token: secretRef }),
    account({ ...named, origin: "http://insecure.example" })]) {
    assert.ok(!accepts(value));
  }
  for (const id of ["default", "constructor", "prototype", "__proto__", "UPPER", "-prefix", "dot.name", "a".repeat(65)]) {
    assert.equal(accepts({ accounts: { [id]: named } }), false, id);
  }
  for (const token of [" ", { source: "env", id: "NO_PROVIDER" }, { ...secretRef, extra: true }]) {
    assert.ok(!accepts(account({ ...named, token })));
  }
});

test("DM policy and sender list must agree, even when policy is omitted", sdk, async () => {
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const accepts = (dm: unknown) => validateJsonSchemaValue({ schema, value: account({ dm }) }).ok;
  for (const dm of [{}, { policy: "disabled" }, { policy: "pairing", allowFrom: [] },
    { policy: "allowlist", allowFrom: ["40"] }, { policy: "open", allowFrom: ["40", "*"] },
    { outboundRecipients: ["45"] }]) {
    assert.ok(accepts(dm), JSON.stringify(dm));
    if (Object.keys(dm).length) assert.ok(!validateJsonSchemaValue({ schema, value: { dm } }).ok);
  }
  for (const dm of [{ policy: "allowlist" }, { policy: "allowlist", allowFrom: [] }, { policy: "open" },
    { policy: "open", allowFrom: ["40"] }, { policy: "open", allowFrom: ["*", "bad"] },
    { allowFrom: ["*"] }, { policy: "pairing", allowFrom: ["*"] }, { policy: "disabled", allowFrom: ["*"] },
    { policy: "allowlist", allowFrom: ["40", "*"] }, { allowFrom: [40] }, { outboundRecipients: ["*"] }]) {
    assert.ok(!accepts(dm), JSON.stringify(dm));
  }
});

test("access rules accept empty filters and preserve exact ID and size limits", sdk, async () => {
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const accepts = (access: unknown) => validateJsonSchemaValue({ schema, value: account({ access }) }).ok;
  const ids = Array.from({ length: 257 }, (_, i) => String(i + 1));
  assert.ok(accepts({ communityIds: [], channelIds: [], channelAllowFrom: { "40": [] }, bots: { allowFrom: [] } }));
  assert.ok(accepts({ channelIds: ids.slice(1), bots: { allowFrom: ids.slice(1), requireMention: false,
    loopProtection: { maxEvents: 120, windowSeconds: 600, cooldownSeconds: 3600 } } }));
  for (const access of [{ communityIds: ["*"] }, { channelIds: [40] }, { channelIds: ids },
    { channelAllowFrom: { "*": ["1"] } }, { channelAllowFrom: { "1": ["*"] } },
    { bots: { allowFrom: ["1", "1"] } }, { bots: { allowFrom: ids } }, { bots: { allowFrom: ["*"] } },
    { bots: { loopProtection: { maxEvents: 121 } } }]) {
    assert.ok(!accepts(access), JSON.stringify(access));
  }
});

test("directory, explicit sends and attachment budgets belong to each account, not behavior", sdk, async () => {
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const accepts = (value: unknown) => validateJsonSchemaValue({ schema, value }).ok;
  const settings = { directory: { channels: true, dms: false, members: false }, outbound: { linkPreview: false },
    attachments: { inbound: { maxCount: 50 }, outbound: { maxFileBytes: 500000000, maxTotalBytes: 500000000,
      preparationTimeoutSeconds: 1, uploadBaseTimeoutSeconds: 30, assumedUploadBitsPerSecond: 2000000 },
    voice: { loadTimeoutSeconds: 2147483 } } };
  assert.ok(accepts(account(settings)));
  for (const [key, value] of Object.entries(settings)) {
    assert.ok(!accepts({ [key]: value }));
    assert.ok(!accepts(account({ behavior: { [key]: value } })));
  }
  for (const invalid of [{ directory: { dms: 1 } }, { directory: { members: "true" } }, { outbound: { linkPreview: "true" } },
    { attachments: { inbound: { maxCount: 51 } } }, { attachments: { outbound: { maxFileBytes: 500000001 } } },
    { attachments: { voice: { loadTimeoutSeconds: 0 } } }, { attachments: { voice: { loadTimeoutSeconds: 2147484 } } }]) {
    assert.ok(!accepts(account(invalid)), JSON.stringify(invalid));
  }
});

test("enabled calls require a complete target and microphone input needs exactly one speaker", sdk, async () => {
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const accepts = (voiceCall: unknown) => validateJsonSchemaValue({ schema, value: account({ voiceCall }) }).ok;
  const target = { enabled: true, agentId: "main", communityId: "11", channelId: "22", mediaOrigin: "wss://media.example" };
  assert.ok(accepts({ enabled: false }));
  assert.ok(accepts(target));
  assert.ok(accepts({ ...target, screenShare: { enabled: true }, microphone: { enabled: false } }));
  for (const resolution of ["720p", "1080p"]) {
    assert.ok(accepts({ ...target, screenShare: { enabled: true, resolution, quality: 90, zoom: 100 } }));
  }
  for (const invalid of [{ resolution: "4k" }, { quality: 29 }, { quality: 91 }, { zoom: 49 }, { zoom: 201 }]) {
    assert.ok(!accepts({ ...target, screenShare: { enabled: true, ...invalid } }));
  }
  assert.ok(accepts({ ...target, microphone: { enabled: true, allowFrom: ["42"] } }));
  for (const key of ["agentId", "communityId", "channelId", "mediaOrigin"]) {
    const { [key as keyof typeof target]: _removed, ...incomplete } = target;
    assert.ok(!accepts(incomplete), key);
  }
  for (const invalid of [{ agentId: " " }, { communityId: "*" }, { channelId: 2 }, { mediaOrigin: "https://media.example" },
    { screenShare: true }, { liveSpeakerId: "42" }, { microphone: { enabled: true } },
    ...[[], ["*"], ["1", "2"], [42]].map(allowFrom => ({ microphone: { enabled: true, allowFrom } }))]) {
    assert.ok(!accepts({ ...target, ...invalid }), JSON.stringify(invalid));
  }
});

test("native Fluxer secret contract assigns only enabled named account refs", sdk, async () => {
  const { collectRuntimeConfigAssignments, secretTargetRegistryEntries } = await import("../src/secret-contract-api.ts");
  const namedPath = `channels.${channelId}.accounts`;
  assert.deepEqual(secretTargetRegistryEntries.map((entry) => [
    entry.pathPattern, entry.expectedResolvedValue, entry.accountIdPathSegmentIndex,
  ]), [[`${namedPath}.*.token`, "string", 3]]);
  const ref = (id: string) => ({ source: "env" as const, provider: "default", id });
  const accounts = {
    alpha: { enabled: true, token: ref("ALPHA_TOKEN") },
    "beta-2_a": { enabled: true, token: ref("BETA_TOKEN") },
    disabled: { enabled: false, token: ref("OFF_TOKEN") },
    omitted: { token: ref("OMITTED_TOKEN") },
    literal: { enabled: true, token: "fixture-plaintext" },
    default: { enabled: true, token: ref("NOT_A_NAMED_ACCOUNT") },
    "not.an.id": { enabled: true, token: ref("NOT_A_VALID_ID") },
  };
  const config = { channels: { [channelId]: { token: ref("IGNORED_ROOT"), accounts } } };
  const context = {
    sourceConfig: structuredClone(config),
    env: { FLUXER_BOT_TOKEN: "legacy-fixture" },
    cache: {},
    assignments: [] as import("openclaw/plugin-sdk/channel-secret-basic-runtime").ResolverContext["assignments"],
    warnings: [] as import("openclaw/plugin-sdk/channel-secret-basic-runtime").ResolverContext["warnings"],
    warningKeys: new Set<string>(),
  };
  collectRuntimeConfigAssignments({ config, context });
  assert.deepEqual(context.assignments.map((entry) => [
    entry.path, entry.ownerKind, entry.ownerId, entry.disposition, entry.requiredForGateway, entry.ref.id,
  ]), [
    [`${namedPath}.alpha.token`, "account", `${channelId}:alpha`, "isolate", false, "ALPHA_TOKEN"],
    [`${namedPath}.beta-2_a.token`, "account", `${channelId}:beta-2_a`, "isolate", false, "BETA_TOKEN"],
  ]);
  assert.deepEqual(context.warnings.map(({ code, path }) => [code, path]), [
    ["SECRETS_REF_IGNORED_INACTIVE_SURFACE", `${namedPath}.disabled.token`],
    ["SECRETS_REF_IGNORED_INACTIVE_SURFACE", `${namedPath}.omitted.token`],
  ]);
  const disabledConfig = { channels: { [channelId]: { enabled: false, accounts: structuredClone(accounts) } } };
  const disabledContext = { ...context, sourceConfig: structuredClone(disabledConfig), assignments: [], warnings: [], warningKeys: new Set<string>() };
  collectRuntimeConfigAssignments({ config: disabledConfig, context: disabledContext });
  assert.deepEqual(disabledContext.assignments, []);

  context.assignments[0].apply("resolved-alpha");
  assert.equal(accounts.alpha.token, "resolved-alpha");
  assert.deepEqual(accounts["beta-2_a"].token, ref("BETA_TOKEN"));
  assert.equal(accounts.literal.token, "fixture-plaintext");
  assert.deepEqual(context.sourceConfig.channels[channelId].accounts.alpha.token, ref("ALPHA_TOKEN"));
});

test("native Fluxer schema accepts scoped behavior and rejects invalid nested values", sdk, async () => {
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const accepts = (communities: unknown) => validateJsonSchemaValue({ schema, value: {
    behavior: { messages: { replyToMode: "off" } },
    accounts: { alpha: { behavior: { messages: { linkPreview: false } }, communities } },
  } }).ok;
  assert.ok(accepts({ "11": {
    behavior: { requireMention: true },
    channelTypes: { privateText: { behavior: { requireMention: false, streaming: { mode: "partial" } } } },
    categories: { "22": { behavior: { statusCard: { summary: { enabled: false } } } } },
    channels: { "33": { behavior: { statusCard: { summary: { placement: "reply" } } } } },
  } }));
  const room = (voiceCall: unknown) => accepts({ "11": { channels: { "33": { behavior: { voiceCall } } } } });
  assert.ok(room({ stopShareWhenAlone: false, leaveWhenAlone: true, aloneTimeoutSeconds: 0 }));
  for (const mode of ["text", "voiceNote", "call", "textAndCall"]) {
    assert.ok(room({ input: { endSilenceMs: 0, showTranscript: true, transcriptStyle: "quote" },
      output: { mode, interruption: "pause", resumeSilenceMs: 0, resumeTimeoutSeconds: 300 } }));
  }
  for (const invalid of [-1, 0.1, 3601, "10"]) assert.ok(!room({ aloneTimeoutSeconds: invalid }));
  for (const invalid of [{ leaveWhenAlone: 1 }, { stopShareWhenAlone: "true" }, { enabled: true },
    { output: { mode: "both" } }, { output: { mode: "voice" } }, { input: { endSilenceMs: 10001 } }]) {
    assert.ok(!room(invalid));
  }
  assert.ok(!accepts({ wrong: {} }));
  assert.ok(!accepts({ "11": { channels: { "33": { behavior: { statusCard: { summary: { placement: "invalid" } } } } } } }));
  const many = Object.fromEntries(Array.from({ length: 257 }, (_, i) => [i + 1, {}]));
  for (const invalid of [many, { "11": { categories: many } }, { "11": { channels: many } }]) assert.ok(!accepts(invalid));
  for (const kind of ["privateText", "text", "voice"]) {
    const value = account({ channelTypes: { [kind]: { behavior: { requireMention: false } } } });
    assert.equal(validateJsonSchemaValue({ schema, value }).ok, kind === "privateText");
  }
});

test("DM scopes accept the behavior fields except mention, greeting and voice call rules, never access or routing options", sdk, async () => {
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const { requireMention, greetings, voiceCall, ...fields } = schema.properties.behavior.properties;
  const { input, output } = voiceCall.properties;
  assert.deepEqual(output.properties.interruption, { type: "string", enum: ["ignore", "pause", "cancel"] });
  assert.deepEqual(input.properties.endSilenceMs, { type: "integer", minimum: 0, maximum: 10000 });
  assert.deepEqual(output.properties.resumeSilenceMs, { type: "integer", minimum: 0, maximum: 60000 });
  assert.deepEqual(output.properties.resumeTimeoutSeconds, { type: "integer", minimum: 1, maximum: 300 });
  assert.deepEqual(output.properties.mode, { type: "string", enum: ["text", "voiceNote", "call", "textAndCall"] });
  assert.deepEqual(input.properties.transcriptStyle, { type: "string", enum: ["embed", "quote", "text"] });
  assert.deepEqual(schema.properties.dm.properties.behavior.properties, fields);
  for (const wrap of [(dm: unknown) => ({ dm }), (dm: unknown) => account({ dm })]) {
    const accepts = (dm: unknown) => validateJsonSchemaValue({ schema, value: wrap(dm) }).ok;
    for (const replyToMode of ["off", "first", "all"]) {
      assert.ok(accepts({ behavior: { messages: { replyToMode }, streaming: { toolProgressMessages: false } } }));
    }
    assert.ok(accepts({ behavior: {} }));
    assert.equal(accepts({ replyToMode: "off" }), false);
    for (const behavior of [{ messages: { replyToMode: "none" } }, { messages: { replyToMode: null } },
      { streaming: { progress: { maxLines: 0 } } }, { requireMention: false }, { greetings: {} }, { voiceCall: { output: { mode: "call" } } },
      { voiceCall: { leaveWhenAlone: true } }, { policy: "open" }, { allowFrom: ["*"] }, { agentId: "other" }]) {
      assert.equal(accepts({ behavior }), false, JSON.stringify(behavior));
    }
  }
});

function allScopes(behavior: unknown) {
  const scope = { behavior };
  return { behavior, dm: scope, accounts: { alpha: { behavior, dm: scope, channelTypes: { privateText: scope },
    communities: { "11": { behavior, channelTypes: { text: scope, privateText: scope, voice: scope },
      categories: { "22": scope }, channels: { "33": scope } } } } } };
}

test("reaction settings are valid only inside behavior at every scope", sdk, async () => {
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const accepts = (value: unknown) => validateJsonSchemaValue({ schema, value }).ok;
  for (const scope of ["group-mentions", "group-all", "direct", "all", "off", "none"]) {
    const behavior = { reactions: { acknowledgement: { emoji: "", scope }, status: {
      emojis: { queued: "👀", done: "✅", compacting: "🗜️" }, timing: { debounceMs: 0, stallHardMs: 5000 },
    } } };
    assert.ok(accepts(allScopes(behavior)), scope);
  }
  assert.ok(accepts({ behavior: { reactions: { acknowledgement: { emoji: "👀" }, status: { enabled: true } } } }));
  for (const flat of [{ ackReaction: "👀" }, { ackReactionScope: "all" }, { statusReactions: { enabled: true } },
    { reactions: { acknowledgement: { emoji: "👀" } } }]) {
    assert.equal(accepts(flat), false);
    assert.equal(accepts(account(flat)), false);
  }
  assert.ok(accepts({ behavior: { reactions: { status: {} } } }));
  for (const reactions of [{ acknowledgement: { emoji: false } }, { acknowledgement: { scope: "always" } },
    { status: { emojis: { unknown: "❌" } } }, { status: { emojis: { done: false } } },
    { status: { emojis: { done: "  " } } }, { status: { timing: { unknown: 10 } } },
    { status: { timing: { stallSoftMs: -1 } } }, { status: { timing: { doneHoldMs: 1.5 } } },
    { status: { timing: { errorHoldMs: 2147483648 } } },
    { status: { enabled: "false" } }, { status: { enabled: true, extra: true } }]) {
    assert.equal(accepts({ behavior: { reactions } }), false, JSON.stringify(reactions));
  }
});

test("reaction menus accept only scoped boolean options and a bounded integer timeout", sdk, async () => {
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const accepts = (value: unknown) => validateJsonSchemaValue({ schema, value }).ok;
  const withMenus = (reactionMenus: unknown) => ({ behavior: { reactionMenus } });
  assert.ok(accepts(withMenus({})));
  assert.ok(accepts(withMenus({ enabled: false, commands: { model: true, think: false, reasoning: true, verbose: false }, timeoutSeconds: 1 })));
  assert.ok(accepts(account({ dm: withMenus({ timeoutSeconds: 3600 }) })));
  assert.equal(accepts({ reactionMenus: {} }), false);
  assert.equal(accepts({ behavior: { fluxer: { reactionMenus: {} } } }), false);
  for (const invalid of [true, { unknown: true }, { enabled: "true" }, { model: true },
    { commands: { model: 1 } }, { commands: { think: "false" } }, { commands: { reasoning: null } },
    { commands: { verbose: 0 } }, { commands: { unknown: false } },
    { timeoutSeconds: 0 }, { timeoutSeconds: 1.5 }, { timeoutSeconds: 3601 }]) {
    assert.equal(accepts(withMenus(invalid)), false, JSON.stringify(invalid));
  }
});

test("only shared, account and community behavior include greetings; no scope injects defaults", () => {
  const { behavior, accounts } = schema.properties;
  const { communities, channelTypes } = accounts.additionalProperties.properties;
  const community = communities.additionalProperties.properties;
  assert.equal(behavior.additionalProperties, false);
  assert.doesNotMatch(JSON.stringify(behavior), /"default":/);
  assert.deepEqual(community.behavior, behavior);
  const { greetings, ...fields } = behavior.properties;
  assert.ok(greetings.properties.communityJoin);
  const conversation = { ...behavior, properties: fields };
  assert.deepEqual(channelTypes.properties.privateText.properties.behavior, conversation);
  for (const kind of ["text", "privateText", "voice"]) {
    assert.deepEqual(community.channelTypes.properties[kind].properties.behavior, conversation);
  }
  for (const scope of [community.categories, community.channels]) {
    assert.deepEqual(scope.additionalProperties.properties.behavior, conversation);
  }
});

test("old settings fail at the offending account and community scopes", sdk, async () => {
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const check = (field: string, value: unknown, path: string) => {
    const result = validateJsonSchemaValue({ schema, value });
    assert.ok(!result.ok, field);
    assert.ok(result.errors.some(error => error.path === path && error.message.includes(field)), field);
  };
  for (const field of ["guildId", "guildIds", "channelId", "channels", "channelAllowFrom", "mentionFreePrivateChannels",
    "mentionFreePrivateChannelGuildIds", "dmPolicy", "allowFrom", "outboundDmRecipients", "browserShare",
    "botAllowFrom", "botRequireMention", "botLoop", "inboundAttachments", "outboundAttachments",
    "voiceMediaLoadTimeoutSeconds", "requireMention", "replyToMode", "includeReplyContext", "linkPreview",
    "captionedFinalText", "voiceTranscriptReply", "showVoiceTranscript", "liveVoiceOutput"]) {
    check(field, account({ [field]: true }), "accounts.alpha");
  }
  for (const field of ["rooms", "channelClasses"]) {
    check(field, account({ communities: { "11": { [field]: {} } } }), "accounts.alpha.communities.11");
  }
  for (const field of ["linkPreview", "replyToMode", "includeReplyContext", "fluxer", "voice", "liveVoiceOutput",
    "liveVoiceEndSilenceMs", "liveVoiceSilenceMs", "liveVoiceInterruption", "liveVoiceResumeTimeoutSeconds",
    "liveTranscriptStyle", "voiceTranscriptStyle", "captionedFinalText", "showVoiceTranscript", "voiceTranscriptReply",
    "ackReaction", "ackReactionScope", "statusReactions"]) {
    const room = { behavior: { [field]: true } };
    check(field, account({ communities: { "11": { channels: { "33": room } } } }), "accounts.alpha.communities.11.channels.33.behavior");
  }
});

test("removed settings and flat streaming or Fluxer options are rejected, not aliases", sdk, async () => {
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const accepts = (value: unknown) => validateJsonSchemaValue({ schema, value }).ok;
  const removed = [
    { statusCard: "icons" }, { statusCardReply: true }, { statusCardSummary: false },
    { statusCardSummaryPlacement: "reply" }, { statusCardRecap: true }, { statusCardCommentary: true },
    { statusCardClock: true }, { statusCardModel: true }, { statusCardMaxToolRows: 5 }, { toolProgressMessages: false },
  ];
  for (const flat of [...removed, { streaming: { mode: "progress" } }, { fluxer: { clock: true } }]) {
    assert.equal(accepts(flat), false, JSON.stringify(flat));
    assert.equal(accepts({ accounts: { alpha: flat } }), false, JSON.stringify(flat));
  }
  for (const behavior of [...removed, { unknown: true }]) {
    assert.equal(accepts({ behavior }), false, JSON.stringify(behavior));
    assert.equal(accepts({ accounts: { alpha: { dm: { behavior } } } }), false, JSON.stringify(behavior));
  }
});

test("native progress settings agree with the SDK and nested streaming and status card options are strict", sdk, async () => {
  const { ChannelStreamingProgressSchema, ChannelStreamingPreviewSchema } = await import("openclaw/plugin-sdk/channel-config-schema");
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const accepts = (value: unknown) => validateJsonSchemaValue({ schema, value }).ok;
  const progress = { label: false, labels: ["Working"], maxLines: 8, maxLineChars: 120,
    toolProgress: true, commandText: "raw", commentary: true, narration: false };
  assert.ok(ChannelStreamingProgressSchema.safeParse(progress).success);
  const preview = { toolProgress: false, commandText: "status",
    chunk: { minChars: 25, maxChars: 500, breakPreference: "sentence" } };
  assert.ok(ChannelStreamingPreviewSchema.safeParse(preview).success);
  const streaming = { mode: "block", preview, progress, toolProgressMessages: false };
  const statusCard = { minimal: true, showPlan: false, showSubagentCount: false, showModel: true,
    showClock: false, replyToMessage: true, showRecap: false, showToolStatusIcons: true, showPatchSummary: true,
    status: { mode: "list", maxLines: 10, currentMaxChars: 400, historyMaxChars: 60, icon: "👩🏽‍💻", timestamp: "elapsed" },
    summary: { enabled: false, placement: "append" } };
  assert.ok(accepts(allScopes({ streaming, statusCard })));
  assert.ok(accepts({ behavior: { streaming: { mode: "off" }, statusCard: { summary: {} } } }));
  assert.ok(accepts({ behavior: { streaming: { preview: { commandText: "raw" } } } }));
  for (const status of [{}, { mode: "headline", maxLines: 1, icon: false, timestamp: "off" },
    { icon: "💬", timestamp: "time" }, { icon: "🇩🇪" }, { icon: "1️⃣" }, { icon: "⚙️" }]) {
    assert.ok(accepts({ behavior: { statusCard: { status } } }), JSON.stringify(status));
  }
  const invalidStreaming = [
    { toolProgressMessages: "auto" },
    { preview: { toolProgress: "true" } }, { preview: { commandText: "always" } }, { preview: { unknown: true } },
    { preview: { chunk: { minChars: 0 } } }, { preview: { chunk: { maxChars: 1.5 } } },
    { preview: { chunk: { breakPreference: "word" } } }, { preview: { chunk: { unknown: true } } },
    { mode: "plain" }, { mode: "detailed" }, { mode: true }, { unknown: true },
    { progress: { maxLines: 0 } }, { progress: { commandText: "always" } },
    { progress: { narration: "true" } }, { progress: { unknown: true } },
  ];
  const invalidCard = [
    ...[false, { unknown: true }, { mode: "progress" }, { timestamp: true }, { timestamp: "always" },
      { currentMaxChars: 0 }, { historyMaxChars: 1.5 }, { historyMaxChars: "120" },
      { maxLines: 0 }, { maxLines: 11 }, { maxLines: 1.5 }, { maxLines: "3" },
      { icon: true }, { icon: "" }, { icon: " " }, { icon: "text" }, { icon: "💬💬" }].map(status => ({ status })),
    { minimal: "false" }, { showPlan: "false" }, { showSubagentCount: 1 },
    { showClock: "true" }, { showModel: "true" }, { replyToMessage: 1 }, { showRecap: null }, { toolProgressMessages: false },
    { summary: false }, { summary: { enabled: "false" } }, { summary: { placement: "before" } },
    { summary: { unknown: true } }, { unknown: true }, { presentation: "plain" },
  ];
  for (const invalid of [...invalidStreaming.map(streaming => ({ streaming })), ...invalidCard.map(statusCard => ({ statusCard }))]) {
    assert.equal(accepts({ behavior: invalid }), false, JSON.stringify(invalid));
    assert.equal(accepts({ accounts: { alpha: { dm: { behavior: invalid } } } }), false, JSON.stringify(invalid));
  }
});

test("community greetings are valid only at shared, account and community behavior", sdk, async () => {
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const accepts = (value: unknown) => validateJsonSchemaValue({ schema, value }).ok;
  const scope = (communityJoin: unknown) => ({ behavior: { greetings: { communityJoin } } });
  const shared = scope({ enabled: true, delivery: "separate", timeZone: "Europe/Berlin",
    channel: { channelId: "22", message: { mode: "pool", selection: "roundRobin", items: [{ text: "Hello" }] } },
    dm: { message: { mode: "agent", prompt: "Say hello" } } });
  const local = scope({ enabled: false, dm: { message: { context: [] } } });
  assert.ok(accepts({ ...shared, accounts: { alpha: {
    ...scope({ channel: { message: { selection: "random" } } }), communities: { "11": local },
  } } }));
  for (const delivery of ["channel", "dm", "both", "separate"]) assert.ok(accepts(scope({ delivery })));
  for (const invalid of [{ behavior: { fluxer: shared.behavior } }, { behavior: { greetings: { channelJoin: {} } } },
    { dm: local }, account({ dm: local }), account({ channelTypes: { privateText: local } }),
    ...[{ channelTypes: { text: local } }, { channels: { "22": local } }, { categories: { "33": local } }]
      .map(community => account({ communities: { "11": community } }))]) {
    assert.ok(!accepts(invalid), JSON.stringify(invalid));
  }
  for (const invalid of [{ enabled: 1 }, { delivery: "voice" }, { timeZone: " " }, { channel: { channelId: "*" } },
    { channel: { channelId: 22 } }, { dm: { channelId: "22" } }, { agentId: "other" }]) {
    assert.ok(!accepts(scope(invalid)), JSON.stringify(invalid));
  }
});

test("both greeting sources allow partial messages but require complete pool entries", sdk, async () => {
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  for (const destination of ["channel", "dm"]) {
    const accepts = (message: unknown) => validateJsonSchemaValue({ schema, value: {
      behavior: { greetings: { communityJoin: { [destination]: { message } } } },
    } }).ok;
    assert.ok(accepts({ text: "Hi {username}!" }));
    assert.ok(accepts({ mode: "template" }));
    assert.ok(accepts({ mode: "agent", context: ["username", "displayName", "communityName", "time", "salutation"] }));
    assert.ok(accepts({ mode: "pool", selection: "timeOfDay",
      items: [{ text: "Night", from: "23:59", until: "05:00" }, { text: "Day", from: "05:00", until: "23:59" }] }));
    for (const invalid of [{ mode: "auto" }, { text: " " }, { prompt: "" }, { selection: "first" },
      { context: ["memberId"] }, { context: ["time", "time"] }, { recipient: "55" },
      ...[{}, { text: "" }, { text: "Hi", from: "00:00" }, { text: "Hi", until: "05:00" },
        { text: "Hi", from: "24:00", until: "05:00" }, { text: "Hi", from: "00:00", until: "12:60" },
        { text: "Hi", from: "5:00", until: "12:00" }, { text: "Hi", extra: true }].map(item => ({ items: [item] }))]) {
      assert.ok(!accepts(invalid), JSON.stringify(invalid));
    }
  }
});
