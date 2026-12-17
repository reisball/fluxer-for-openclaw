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
    dmPolicy: "allowlist", allowFrom: ["45"], statusCardReply: true,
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
    channelClasses: { privateText: { requireMention: false, statusCard: "plain" } },
    categories: { "22": { behavior: { statusCardSummary: false } } },
    rooms: { "33": { behavior: { statusCard: "off" } } },
  } }), true);
  assert.equal(accepts({ wrong: {} }), false);
  assert.equal(accepts({ "11": { rooms: { "33": { behavior: { statusCard: "invalid" } } } } }), false);
});

test("DM scopes accept the behavior fields except mention rules, never access or routing options", {
  skip: !hasSdk && "Requires an installed OpenClaw peer SDK",
}, async () => {
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const { requireMention, ...fields } = schema.properties.behavior.properties;
  assert.deepEqual(schema.properties.dm.properties.behavior.properties, fields);
  for (const wrap of [(dm: unknown) => ({ dm }), (dm: unknown) => ({ accounts: { alpha: { dm } } })]) {
    const accepts = (dm: unknown) => validateJsonSchemaValue({ schema, value: wrap(dm) }).ok;
    for (const replyToMode of ["off", "first", "all"]) {
      assert.ok(accepts({ behavior: { replyToMode, statusCard: "icons", toolProgressMessages: false } }));
    }
    assert.ok(accepts({ behavior: {} }));
    assert.equal(accepts({ replyToMode: "off" }), false);
    for (const behavior of [{ replyToMode: "none" }, { replyToMode: null }, { statusCardMaxToolRows: 13 },
      { requireMention: false }, { dmPolicy: "open" }, { allowFrom: ["*"] }, { agentId: "other" }]) {
      assert.equal(accepts({ behavior }), false, JSON.stringify(behavior));
    }
  }
});

test("reaction and card commentary settings are valid only inside behavior at every scope", {
  skip: !hasSdk && "Requires an installed OpenClaw peer SDK",
}, async () => {
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const accepts = (value: unknown) => validateJsonSchemaValue({ schema, value }).ok;
  for (const ackReactionScope of ["group-mentions", "group-all", "direct", "all", "off", "none"]) {
    const behavior = { statusCardCommentary: true, ackReaction: "", ackReactionScope, statusReactions: { enabled: false } };
    const settings = { behavior, dm: { behavior }, communities: { "11": {
      behavior, channelClasses: { text: behavior, privateText: behavior, voice: behavior },
      categories: { "22": { behavior } }, rooms: { "33": { behavior } },
    } } };
    assert.ok(accepts({ ...settings, accounts: { alpha: settings } }), ackReactionScope);
  }
  assert.ok(accepts({ behavior: { ackReaction: "👀", statusReactions: { enabled: true } } }));
  for (const flat of [{ statusCardCommentary: false }, { ackReaction: "👀" }, { ackReactionScope: "all" }, { statusReactions: { enabled: true } }]) {
    assert.equal(accepts(flat), false);
    assert.equal(accepts({ accounts: { alpha: flat } }), false);
  }
  for (const behavior of [{ statusCardCommentary: "true" }, { ackReaction: false }, { ackReactionScope: "always" }, { statusReactions: {} },
    { statusReactions: { enabled: "false" } }, { statusReactions: { enabled: true, extra: true } }]) {
    assert.equal(accepts({ behavior }), false, JSON.stringify(behavior));
  }
});

test("native progress settings agree with the SDK and reject unsupported preview modes", {
  skip: !hasSdk && "Requires an installed OpenClaw peer SDK",
}, async () => {
  const { ChannelStreamingProgressSchema } = await import("openclaw/plugin-sdk/channel-config-schema");
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const accepts = (value: unknown) => validateJsonSchemaValue({ schema, value }).ok;
  const progress = { label: false, labels: ["Working"], maxLines: 8, maxLineChars: 120,
    toolProgress: true, commandText: "raw", commentary: true, narration: false };
  assert.ok(ChannelStreamingProgressSchema.safeParse(progress).success);
  const streaming = { mode: "partial", preview: { toolProgress: false }, progress };
  const behavior = { streaming, statusCardModel: true, statusCardClock: true };
  const settings = { streaming, behavior, dm: { behavior }, communities: { "11": {
    behavior, channelClasses: { text: behavior, privateText: behavior, voice: behavior },
    categories: { "22": { behavior } }, rooms: { "33": { behavior } },
  } } };
  assert.ok(accepts({ ...settings, accounts: { alpha: settings } }));
  assert.ok(accepts({ streaming: { mode: "off" } }));
  for (const invalid of [{ preview: { toolProgress: "true" } }, { preview: { unknown: true } }, { mode: "block" }, { mode: true }, { progress: { maxLines: 0 } },
    { progress: { commandText: "always" } }, { progress: { narration: "true" } }, { progress: { unknown: true } }]) {
    assert.equal(accepts({ streaming: invalid }), false);
    assert.equal(accepts({ accounts: { alpha: { dm: { behavior: { streaming: invalid } } } } }), false);
  }
  assert.equal(accepts({ behavior: { statusCardModel: "true" } }), false);
  assert.equal(accepts({ behavior: { statusCardClock: "true" } }), false);
});
