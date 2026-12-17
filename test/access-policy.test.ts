import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { doctor, security } from "../src/access-policy.ts";
import { configurationError, inboundTrigger, resolveAccount } from "../src/channel.ts";
import { channel } from "../src/identity.ts";
import { nativeFixture } from "./fixtures/sdk-bindings.mjs";

const base = { enabled: true, origin: "https://service.invalid", agentId: "fixture" };
const named = { ...base, token: "secret-token" };
const env = { FLUXER_BOT_TOKEN: "secret-default" };
const doctorFixCommand = "openclaw doctor --fix";
const message = { id: "44", channelId: "20", guildId: "10", senderId: "33",
  senderIsBot: false, mentionedIds: [], text: "question" };

function inspect(settings: object, shared?: object) {
  const root = shared ? { ...shared, accounts: { bot: { ...named, ...settings } } } : { ...base, ...settings };
  const cfg = { channels: { [channel]: root } };
  const account = resolveAccount(cfg, env, shared ? "bot" : "default");
  assert.equal(configurationError(account), undefined);
  const preview = doctor.collectPreviewWarnings({ cfg, env, doctorFixCommand });
  const warnings = security.collectWarnings({ cfg, account, accountId: account.accountId });
  return { account, preview, checks: warnings.map(w => w.checkId.slice(("channels." + channel + ".").length)) };
}

test("community warnings distinguish omitted sender filters from empty and complete lists", () => {
  const channels = { "20": {}, "21": {}, "22": {} };
  const channelAllowFrom = { "20": ["34"], "21": [] };
  const result = inspect({ channels, channelAllowFrom, requireMention: true });
  assert.deepEqual(result.checks, ["group.partial"]);
  assert.deepEqual(result.preview, []);
  function admitted(channelId: string, senderId: string) {
    return !!inboundTrigger({ ...message, channelId, senderId, mentionedIds: ["99"] }, result.account, "99");
  }
  assert.deepEqual(["20", "21", "22"].map(id => admitted(id, "33")), [false, false, true]);
  assert.deepEqual(["20", "21", "22"].map(id => admitted(id, "34")), [true, false, true]);
  assert.deepEqual(inspect({ channelAllowFrom }).checks, ["group.partial"]);
  assert.deepEqual(inspect({ channels, channelAllowFrom: { ...channelAllowFrom, "22": [] } }).checks, []);
  assert.deepEqual(inspect({ channelId: "20", channelAllowFrom }).checks, []);
  assert.deepEqual(inspect({ guildIds: ["10"], requireMention: true }).preview, []);
});

test("blocked scopes cannot be opened by behavior, bot or outbound settings", () => {
  for (const scope of [{ channels: {} }, { guildIds: [] }, { guildId: "10", guildIds: ["11"] },
    { channelId: "20", channelAllowFrom: { "20": [] } }, { enabled: false }]) {
    const result = inspect({ ...scope, behavior: { requireMention: false }, botAllowFrom: ["33"],
      botRequireMention: false, outboundDmRecipients: ["33"], directory: { channels: true, dms: true } });
    assert.deepEqual(result.preview, []);
    assert.deepEqual(result.checks, []);
  }
  assert.deepEqual(inspect({ dmPolicy: "pairing", allowFrom: ["*"] }, { enabled: false }).checks, []);
});

test("Doctor explains the effective mention rule only in admitted communities and rooms", () => {
  const scope = { guildId: "10", channelId: "20" };
  const optional = { behavior: { requireMention: false } };
  const required = { behavior: { requireMention: true } };
  assert.deepEqual(inspect(scope).preview, []);
  assert.match(inspect({ channels: { "20": {} } }).preview.join(), /default behavior/);
  const legacy = inspect({ channels: { "20": { requireMention: false } } }, required);
  assert.match(legacy.preview.join(), /channels\.\*\.requireMention/);
  assert.ok(inboundTrigger(message, legacy.account, "99"));
  const inherited = inspect(scope, optional);
  assert.match(inherited.preview.join(), /accounts.bot.*inherited shared behavior/);
  assert.ok(inboundTrigger(message, inherited.account, "99"));
  const excluded = { "11": optional, "10": { rooms: { "21": optional } } };
  const restricted = inspect({ ...scope, ...required, communities: excluded }, optional);
  assert.deepEqual(restricted.preview, []);
  assert.equal(inboundTrigger(message, restricted.account, "99"), undefined);
  const override = inspect({ ...scope, communities: { "10": { rooms: { "20": optional } } } }, required);
  assert.match(override.preview.join(), /room override/);
  assert.ok(inboundTrigger(message, override.account, "99"));
  assert.equal(inboundTrigger({ ...message, guildId: "11" }, override.account, "99"), undefined);
});

test("private visibility, class and category guidance stays conditional and respects stronger overrides", () => {
  const scope = { guildId: "10", channelId: "20" };
  const privateMode = { ...scope, mentionFreePrivateChannels: true };
  assert.match(inspect(privateMode).preview.join(), /can depend/);
  assert.deepEqual(inspect({ ...privateMode, mentionFreePrivateChannelGuildIds: ["11"] }).preview, []);
  for (const rule of [{ channelClasses: { privateText: { requireMention: false } } },
    { categories: { "30": { behavior: { requireMention: false } } } }]) {
    const conditional = inspect({ ...scope, communities: { "10": rule } });
    assert.match(conditional.preview.join(), /can depend/);
    assert.equal(inboundTrigger(message, conditional.account, "99"), undefined);
    assert.ok(inboundTrigger(message, conditional.account, "99", "private",
      { kind: "text", textVisibility: "private", categoryId: "30" }));
    const rooms = { "20": { behavior: { requireMention: true } } };
    assert.deepEqual(inspect({ ...scope, communities: { "10": { ...rule, rooms } } }).preview, []);
  }
});

test("mention-free bot warnings require admission by both sender filters", () => {
  const bot = { channelId: "20", botAllowFrom: ["33"], botRequireMention: false };
  for (const senders of [[], ["34"], ["33"]]) {
    const result = inspect({ ...bot, channelAllowFrom: { "20": senders } });
    const passes = !!inboundTrigger({ ...message, senderIsBot: true }, result.account, "99");
    assert.deepEqual(result.checks, passes ? ["group.bot_mentions"] : []);
    assert.equal(passes, senders.includes("33"));
  }
  assert.deepEqual(inspect({ ...bot, botRequireMention: true }).checks, []);
  assert.deepEqual(inspect({ ...bot, botAllowFrom: [] }).checks, []);
});

let sdkRoot: string | undefined;
try {
  sdkRoot = fileURLToPath(new URL("../../", import.meta.resolve("openclaw/plugin-sdk/status-helpers")));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
}

test("native Doctor and security audit report effective admission once, offline and without private values", {
  skip: !sdkRoot && !process.env.OPENCLAW_SDK_ROOT && "Requires an installed OpenClaw peer SDK",
}, async t => {
  assert.ok(sdkRoot);
  const dir = await mkdtemp(join(tmpdir(), "fluxer-access-"));
  const previous = process.env.OPENCLAW_STATE_DIR;
  process.env.OPENCLAW_STATE_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.OPENCLAW_STATE_DIR;
    else process.env.OPENCLAW_STATE_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  const bind = await nativeFixture(sdkRoot);
  const { plugin } = await import("../src/index.ts");
  const { resolveStableChannelMessageIngress } = await import("openclaw/plugin-sdk/channel-ingress-runtime");
  const audit = await bind("audit-channel", "collectChannelSecurityFindingsCore");
  const preview = await bind("channel-doctor", "collectChannelDoctorPreviewWarnings");
  const empty = await bind("registry-empty", "createEmptyPluginRegistry");
  const setRegistry = await bind("runtime", "setActivePluginRegistry");
  const registry = empty();
  registry.channels.push({ plugin, pluginId: channel, source: "fixture" });
  setRegistry(registry, "fixture");
  t.after(() => setRegistry(empty(), "reset"));
  const network = () => { throw Error("unexpected network request"); };
  const fetch = t.mock.method(globalThis, "fetch", network);
  const connect = t.mock.method(Socket.prototype, "connect", network);
  const user = "123456789012345678";
  const config = (settings: object) => ({
    channels: { [channel]: { accounts: { bot: { ...named, ...settings } } } },
    session: { dmScope: "main" as const },
  });
  for (const [dmPolicy, allowFrom, expected] of [
    ["open", ["*"], "dispatch"], ["pairing", ["*"], "dispatch"], ["allowlist", ["*"], "dispatch"],
    ["pairing", [user, "*"], "dispatch"], ["allowlist", ["*", user], "dispatch"],
    ["pairing", [user], "pairing-required"], ["allowlist", [user], "drop"], ["disabled", ["*"], "drop"],
  ] as const) {
    const cfg = config({ dmPolicy, allowFrom });
    const before = structuredClone(cfg);
    const { ingress } = await resolveStableChannelMessageIngress({
      cfg, channelId: channel, accountId: "bot", dmPolicy, allowFrom: [...allowFrom],
      useDefaultPairingStore: true, subject: { stableId: "789" }, conversation: { kind: "direct", id: "55" },
      contextBinding: { agentId: "fixture", sessionKey: "agent:fixture:" + channel + ":bot:direct:789",
        messageId: "41", nativeChannelId: "55", inboundEventKind: "user_request" },
    });
    assert.equal(ingress.admission, expected);
    const guidance = await preview({ cfg, doctorFixCommand, env: process.env });
    for (const mode of ["audit", "doctor"]) {
      const findings = await audit({ cfg, plugins: [plugin], mode });
      const ids = findings.map((f: any) => f.checkId);
      assert.ok(!ids.some((id: string) => id.includes("session_collision")));
      assert.deepEqual(ids.filter((id: string) => id.includes(".dm.")),
        expected === "dispatch" ? ["channels." + channel + ".dm.open"] : []);
      const combined = mode === "doctor" ? [...guidance, ...findings] : findings;
      const output = JSON.stringify(combined);
      assert.equal(output.split("No community, channel or human sender filter").length - 1, 1);
      assert.doesNotMatch(output, /secret-|123456789012345678|service\.invalid/);
      if (dmPolicy !== "open" && expected === "dispatch") {
        assert.match(output, /accounts.bot.allowFrom.*Remove '\*'/);
      }
    }
    assert.deepEqual(cfg, before);
  }
  const partial = config({ guildId: "9876543210", channels: { "1234567890": {}, "1234567891": {} },
    channelAllowFrom: { "1234567890": [user] }, botAllowFrom: [user], botRequireMention: false });
  for (const mode of ["doctor", "audit"]) {
    const findings = await audit({ cfg: partial, plugins: [plugin], mode });
    const ids = findings.map((f: any) => f.checkId.split(".").at(-1)).sort();
    assert.deepEqual(ids, ["bot_mentions", "partial"]);
    const guidance = await preview({ cfg: partial, doctorFixCommand, env: process.env });
    assert.doesNotMatch(JSON.stringify([...guidance, ...findings]), /secret-|123456789|987654321/);
  }
  for (const settings of [{ enabled: false }, { origin: undefined }, { channelId: "20" }]) {
    const cfg = config(settings);
    assert.deepEqual(await preview({ cfg, doctorFixCommand, env: process.env }), []);
    assert.deepEqual(await audit({ cfg, plugins: [plugin], mode: "audit" }), []);
  }
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(connect.mock.callCount(), 0);
});
