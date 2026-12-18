import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const channelId = "fluxer-for-openclaw";
const { schema, uiHints } = JSON.parse(readFileSync(new URL("../openclaw.plugin.json", import.meta.url), "utf8"))
  .channelConfigs[channelId];

test("named account schema preserves legacy options without inheriting their values", () => {
  const { accounts, ...legacyFields } = schema.properties;
  const named = accounts.additionalProperties;
  const { token, ...namedFields } = named.properties;
  assert.deepEqual(namedFields, legacyFields);
  assert.equal(named.additionalProperties, false);
  assert.deepEqual(schema.allOf[0].then.required, ["origin", "agentId"]);
  assert.deepEqual(named.allOf[0].then.required, ["origin", "token"]);
  assert.deepEqual(named.allOf[1], schema.allOf[1]);
  assert.deepEqual(named.allOf.slice(2), schema.allOf.slice(2));
  assert.ok(token);
  assert.equal(uiHints["accounts.*.token"].sensitive, true);
});

let hasSdk = true;
try {
  import.meta.resolve("openclaw/plugin-sdk/channel-secret-basic-runtime");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
  hasSdk = false;
}

test("OpenClaw validates standalone enabled named account configs", {
  skip: !hasSdk && "Requires an installed OpenClaw peer SDK",
}, async () => {
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const origin = "https://fluxer.example";
  const guildId = "42";
  const named = { enabled: true, origin, token: "fixture-plaintext",
    guildIds: ["42", "43"], channelAllowFrom: { "44": ["45"] },
    dmPolicy: "allowlist", allowFrom: ["45"], behavior: { fluxer: { reply: true } },
  };
  const secretRef = { source: "env", provider: "default", id: "FLUXER_SECONDARY_TOKEN" };
  const accepts = (value: unknown) => validateJsonSchemaValue({ schema, value }).ok;
  assert.equal(accepts({ accounts: { "alpha-1_a": named, beta: { ...named, token: secretRef } } }), true);
  assert.equal(accepts({ enabled: true, origin, guildId, agentId: "main" }), true);
  assert.equal(accepts({ accounts: { alpha: { enabled: false } } }), true);
  assert.equal(accepts({ accounts: { alpha: {} } }), true);
  assert.equal(accepts({ enabled: true, origin, guildId }), false);
  assert.equal(accepts({ token: "fixture-plaintext" }), false);
  assert.equal(accepts({ enabled: true, origin, guildId, agentId: "main", accounts: { alpha: { enabled: true } } }), false);
  for (const id of ["default", "constructor", "prototype", "UPPER", "-prefix", "dot.name", "a".repeat(65)]) {
    assert.equal(accepts({ accounts: { [id]: named } }), false, id);
  }
  for (const token of [" ", { source: "env", id: "NO_PROVIDER" }, { ...secretRef, extra: true }]) {
    assert.equal(accepts({ accounts: { alpha: { ...named, token } } }), false);
  }
  assert.equal(accepts({ accounts: { alpha: { ...named, channelId: "1", channels: { "1": {} } } } }), false);
});

test("native Fluxer secret contract assigns only enabled named account refs", {
  skip: !hasSdk && "Requires an installed OpenClaw peer SDK",
}, async () => {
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
  const config = { channels: { [channelId]: { accounts } } };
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

test("native Fluxer schema accepts scoped behavior and rejects invalid nested values", {
  skip: !hasSdk && "Requires an installed OpenClaw peer SDK",
}, async () => {
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const accepts = (communities: unknown) => validateJsonSchemaValue({ schema, value: {
    behavior: { replyToMode: "off" },
    accounts: { alpha: { behavior: { linkPreview: false }, communities } },
  } }).ok;
  assert.equal(accepts({ "11": {
    behavior: { requireMention: true },
    channelClasses: { privateText: { requireMention: false, streaming: { mode: "partial" } } },
    categories: { "22": { behavior: { fluxer: { summary: { enabled: false } } } } },
    rooms: { "33": { behavior: { fluxer: { summary: { placement: "reply" } } } } },
  } }), true);
  const room = (voice: unknown) => accepts({ "11": { rooms: { "33": { behavior: { voice } } } } });
  assert.ok(room({ stopShareWhenAlone: false, leaveWhenAlone: true, aloneTimeoutSeconds: 0 }));
  for (const invalid of [-1, 0.1, 3601, "10"]) assert.ok(!room({ aloneTimeoutSeconds: invalid }));
  for (const invalid of [{ leaveWhenAlone: 1 }, { stopShareWhenAlone: "true" }, { enabled: true }]) assert.ok(!room(invalid));
  assert.equal(accepts({ wrong: {} }), false);
  assert.equal(accepts({ "11": { rooms: { "33": { behavior: { fluxer: { summary: { placement: "invalid" } } } } } } }), false);
});

test("DM scopes accept the behavior fields except mention and voice call rules, never access or routing options", {
  skip: !hasSdk && "Requires an installed OpenClaw peer SDK",
}, async () => {
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const { requireMention, voice, liveTranscriptStyle, liveVoiceOutput, liveVoiceInterruption, liveVoiceEndSilenceMs, liveVoiceSilenceMs, liveVoiceResumeTimeoutSeconds, ...fields } = schema.properties.behavior.properties;
  assert.deepEqual(liveVoiceInterruption, { type: "string", enum: ["ignore", "pause", "cancel"] });
  assert.deepEqual(liveVoiceEndSilenceMs, { type: "integer", minimum: 0, maximum: 10000 });
  assert.deepEqual(liveVoiceSilenceMs, { type: "integer", minimum: 0, maximum: 60000 });
  assert.deepEqual(liveVoiceResumeTimeoutSeconds, { type: "integer", minimum: 1, maximum: 300 });
  assert.deepEqual(liveVoiceOutput, { type: "string", enum: ["text", "voice", "call", "both"] });
  assert.deepEqual(liveTranscriptStyle, { type: "string", enum: ["embed", "quote", "text"] });
  assert.deepEqual(schema.properties.dm.properties.behavior.properties, fields);
  for (const wrap of [(dm: unknown) => ({ dm }), (dm: unknown) => ({ accounts: { alpha: { dm } } })]) {
    const accepts = (dm: unknown) => validateJsonSchemaValue({ schema, value: wrap(dm) }).ok;
    for (const replyToMode of ["off", "first", "all"]) {
      assert.ok(accepts({ behavior: { replyToMode, fluxer: { toolProgressMessages: false } } }));
    }
    assert.ok(accepts({ behavior: {} }));
    assert.equal(accepts({ replyToMode: "off" }), false);
    for (const behavior of [{ replyToMode: "none" }, { replyToMode: null }, { streaming: { progress: { maxLines: 0 } } },
      { requireMention: false }, { liveVoiceOutput: "call" }, { voice: { leaveWhenAlone: true } }, { dmPolicy: "open" }, { allowFrom: ["*"] }, { agentId: "other" }]) {
      assert.equal(accepts({ behavior }), false, JSON.stringify(behavior));
    }
  }
});

test("reaction settings are valid only inside behavior at every scope", {
  skip: !hasSdk && "Requires an installed OpenClaw peer SDK",
}, async () => {
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const accepts = (value: unknown) => validateJsonSchemaValue({ schema, value }).ok;
  for (const ackReactionScope of ["group-mentions", "group-all", "direct", "all", "off", "none"]) {
    const behavior = { ackReaction: "", ackReactionScope, statusReactions: {
      emojis: { queued: "👀", done: "✅", compacting: "🗜️" }, timing: { debounceMs: 0, stallHardMs: 5000 },
    } };
    const settings = { behavior, dm: { behavior }, communities: { "11": {
      behavior, channelClasses: { text: behavior, privateText: behavior, voice: behavior },
      categories: { "22": { behavior } }, rooms: { "33": { behavior } },
    } } };
    assert.ok(accepts({ ...settings, accounts: { alpha: settings } }), ackReactionScope);
  }
  assert.ok(accepts({ behavior: { ackReaction: "👀", statusReactions: { enabled: true } } }));
  for (const flat of [{ ackReaction: "👀" }, { ackReactionScope: "all" }, { statusReactions: { enabled: true } }]) {
    assert.equal(accepts(flat), false);
    assert.equal(accepts({ accounts: { alpha: flat } }), false);
  }
  assert.ok(accepts({ behavior: { statusReactions: {} } }));
  for (const behavior of [{ ackReaction: false }, { ackReactionScope: "always" },
    { statusReactions: { emojis: { unknown: "❌" } } }, { statusReactions: { emojis: { done: false } } },
    { statusReactions: { emojis: { done: "  " } } }, { statusReactions: { timing: { unknown: 10 } } },
    { statusReactions: { timing: { stallSoftMs: -1 } } }, { statusReactions: { timing: { doneHoldMs: 1.5 } } },
    { statusReactions: { timing: { errorHoldMs: 2147483648 } } },
    { statusReactions: { enabled: "false" } }, { statusReactions: { enabled: true, extra: true } }]) {
    assert.equal(accepts({ behavior }), false, JSON.stringify(behavior));
  }
});

test("reaction menus accept only scoped boolean options and a bounded integer timeout", {
  skip: !hasSdk && "Requires an installed OpenClaw peer SDK",
}, async () => {
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const accepts = (value: unknown) => validateJsonSchemaValue({ schema, value }).ok;
  const withMenus = (reactionMenus: unknown) => ({ behavior: { fluxer: { reactionMenus } } });
  assert.ok(accepts(withMenus({})));
  assert.ok(accepts(withMenus({ enabled: false, model: true, think: false, reasoning: true, verbose: false, timeoutSeconds: 1 })));
  assert.ok(accepts({ accounts: { alpha: { dm: withMenus({ timeoutSeconds: 3600 }) } } }));
  assert.equal(accepts({ reactionMenus: {} }), false);
  assert.equal(accepts({ behavior: { reactionMenus: {} } }), false);
  for (const invalid of [true, { unknown: true }, { enabled: "true" }, { model: 1 }, { think: "false" },
    { reasoning: null }, { verbose: 0 }, { timeoutSeconds: 0 }, { timeoutSeconds: 1.5 }, { timeoutSeconds: 3601 }]) {
    assert.equal(accepts(withMenus(invalid)), false, JSON.stringify(invalid));
  }
});

test("all community scopes use the same closed behavior schema", () => {
  const { behavior, communities } = schema.properties;
  const community = communities.additionalProperties.properties;
  assert.equal(behavior.additionalProperties, false);
  assert.deepEqual(community.behavior, behavior);
  for (const kind of ["text", "privateText", "voice"]) {
    assert.deepEqual(community.channelClasses.properties[kind], behavior);
  }
  for (const scope of [community.categories, community.rooms]) {
    assert.deepEqual(scope.additionalProperties.properties.behavior, behavior);
  }
});

test("removed settings and flat streaming or Fluxer options are rejected, not aliases", {
  skip: !hasSdk && "Requires an installed OpenClaw peer SDK",
}, async () => {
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

test("native progress settings agree with the SDK and nested streaming and Fluxer options are strict", {
  skip: !hasSdk && "Requires an installed OpenClaw peer SDK",
}, async () => {
  const { ChannelStreamingProgressSchema, ChannelStreamingPreviewSchema } = await import("openclaw/plugin-sdk/channel-config-schema");
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const accepts = (value: unknown) => validateJsonSchemaValue({ schema, value }).ok;
  const progress = { label: false, labels: ["Working"], maxLines: 8, maxLineChars: 120,
    toolProgress: true, commandText: "raw", commentary: true, narration: false };
  assert.ok(ChannelStreamingProgressSchema.safeParse(progress).success);
  const preview = { toolProgress: false, commandText: "status",
    chunk: { minChars: 25, maxChars: 500, breakPreference: "sentence" } };
  assert.ok(ChannelStreamingPreviewSchema.safeParse(preview).success);
  const streaming = { mode: "block", preview, progress };
  const fluxer = { minimal: true, plan: false, delegated: false, model: true, clock: false, reply: true, recap: false, toolProgressMessages: false,
    status: { mode: "list", maxLines: 10, icon: "👩🏽‍💻", timestamp: "elapsed" },
    summary: { enabled: false, placement: "append" } };
  const behavior = { streaming, fluxer };
  const settings = { behavior, dm: { behavior }, communities: { "11": {
    behavior, channelClasses: { text: behavior, privateText: behavior, voice: behavior },
    categories: { "22": { behavior } }, rooms: { "33": { behavior } },
  } } };
  assert.ok(accepts({ ...settings, accounts: { alpha: settings } }));
  assert.ok(accepts({ behavior: { streaming: { mode: "off" }, fluxer: { summary: {} } } }));
  assert.ok(accepts({ behavior: { streaming: { preview: { commandText: "raw" } } } }));
  for (const status of [{}, { mode: "headline", maxLines: 1, icon: false, timestamp: "off" },
    { icon: "💬", timestamp: "time" }, { icon: "🇩🇪" }, { icon: "1️⃣" }, { icon: "⚙️" }]) {
    assert.ok(accepts({ behavior: { fluxer: { status } } }), JSON.stringify(status));
  }
  const invalidStreaming = [
    { preview: { toolProgress: "true" } }, { preview: { commandText: "always" } }, { preview: { unknown: true } },
    { preview: { chunk: { minChars: 0 } } }, { preview: { chunk: { maxChars: 1.5 } } },
    { preview: { chunk: { breakPreference: "word" } } }, { preview: { chunk: { unknown: true } } },
    { mode: "plain" }, { mode: "detailed" }, { mode: true }, { unknown: true },
    { progress: { maxLines: 0 } }, { progress: { commandText: "always" } },
    { progress: { narration: "true" } }, { progress: { unknown: true } },
  ];
  const invalidFluxer = [
    ...[false, { unknown: true }, { mode: "progress" }, { timestamp: true }, { timestamp: "always" },
      { maxLines: 0 }, { maxLines: 11 }, { maxLines: 1.5 }, { maxLines: "3" },
      { icon: true }, { icon: "" }, { icon: " " }, { icon: "text" }, { icon: "💬💬" }].map(status => ({ status })),
    { minimal: "false" }, { plan: "false" }, { delegated: 1 },
    { clock: "true" }, { model: "true" }, { reply: 1 }, { recap: null }, { toolProgressMessages: "auto" },
    { summary: false }, { summary: { enabled: "false" } }, { summary: { placement: "before" } },
    { summary: { unknown: true } }, { unknown: true }, { presentation: "plain" },
  ];
  for (const invalid of [...invalidStreaming.map(streaming => ({ streaming })), ...invalidFluxer.map(fluxer => ({ fluxer }))]) {
    assert.equal(accepts({ behavior: invalid }), false, JSON.stringify(invalid));
    assert.equal(accepts({ accounts: { alpha: { dm: { behavior: invalid } } } }), false, JSON.stringify(invalid));
  }
});
