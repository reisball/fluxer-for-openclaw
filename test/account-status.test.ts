import assert from "node:assert/strict";
import { Socket } from "node:net";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { nativeFixture } from "./fixtures/sdk-bindings.mjs";
import { channel } from "../src/identity.ts";

let sdkRoot: string | undefined;
try {
  sdkRoot = fileURLToPath(new URL("../../", import.meta.resolve("openclaw/plugin-sdk/status-helpers")));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
}

test("native account status explains local configuration failures without exposing values or making requests", {
  skip: !sdkRoot && !process.env.OPENCLAW_SDK_ROOT && "Requires an installed OpenClaw peer SDK",
}, async t => {
  assert.ok(sdkRoot);
  const bind = await nativeFixture(sdkRoot);
  const snapshot = await bind("status", "resolveChannelAccountSnapshot");
  const collect = await bind("channels-status-issues", "collectChannelStatusIssues");
  const { plugin } = await import("../src/index.ts");
  const network = () => { throw new Error("unexpected status request"); };
  const fetch = t.mock.method(globalThis, "fetch", network);
  const connect = t.mock.method(Socket.prototype, "connect", network);
  const base = { enabled: true, origin: "https://service.invalid", agentId: "test" };
  const named = { ...base, token: "secret-token" };
  const cfg = { channels: { [channel]: { accounts: {
    absent_token: base,
    missing: { ...base, token: { source: "env", provider: "env", id: "secret-ref" } },
    absent: { ...named, origin: undefined },
    invalid: { ...named, origin: "https://user:secret-password@secret-host.invalid/path" },
    policy: { ...named, dm: { policy: "open", allowFrom: ["123456789012345678"] } },
    presence: { ...named, presence: { status: "online", activity: "😀".repeat(65) } },
    disabled: { enabled: false },
    paused: { ...named, enabled: false },
    valid: named,
  } } } };
  const accounts = [];
  for (const accountId of plugin.config.listAccountIds(cfg)) {
    const account = plugin.config.resolveAccount(cfg, accountId);
    const description = plugin.config.describeAccount(account);
    const reason = plugin.config.unconfiguredReason(account);
    const runtime = { accountId, running: true, connected: true, lastInboundAt: 123,
      stateReason: "secret-stale-reason", token: "secret-runtime" };
    const direct = plugin.status.buildAccountSnapshot({ account, cfg, runtime });
    const row = await snapshot({ plugin, accountId, cfg, runtime });
    assert.equal(row.enabled, !["disabled", "paused"].includes(accountId));
    assert.equal(row.configured, ["valid", "paused"].includes(accountId));
    assert.equal(row.running, accountId === "valid");
    if (accountId === "valid") {
      assert.equal(row.connected, true);
      assert.equal(row.lastInboundAt, 123);
    }
    assert.equal(row.stateReason, direct.stateReason);
    assert.equal(reason, row.enabled && !row.configured ? row.stateReason : "");
    assert.equal(description.stateReason ?? "", reason);
    assert.doesNotMatch(JSON.stringify({ row, description, direct, reason }), /secret-|123456789012345678/);
    accounts.push(row);
  }
  const issues = collect({ channelAccounts: { [channel]: accounts } }, [plugin]);
  assert.deepEqual(issues.map(({ accountId, kind }: any) => [accountId, kind]), [
    ["absent", "config"], ["absent_token", "auth"], ["invalid", "config"], ["missing", "auth"], ["policy", "config"],
    ["presence", "config"],
  ]);
  assert.match(issues[1].fix, /SecretRef/);
  assert.match(issues[0].message, /origin is required/);
  assert.match(issues[2].fix, /HTTPS/);
  assert.match(issues[3].fix, /SecretRef/);
  assert.match(issues[4].fix, /allowFrom/);
  assert.match(issues[5].message, /presence/);
  assert.match(issues[5].fix, /presence.activity.*128 UTF-16 code units/);
  assert.doesNotMatch(JSON.stringify(issues), /secret-|123456789012345678|😀/);
  const stale = { accountId: "stale", enabled: true, configured: false, stateReason: "secret-other" };
  assert.deepEqual(plugin.status.collectStatusIssues([
    stale, { ...stale, stateReason: issues[0].message, enabled: false },
    { ...stale, stateReason: issues[0].message, configured: true },
  ]), []);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(connect.mock.callCount(), 0);
});

test("the native probe and audit reach OpenClaw status with separate identity and permission results", {
  skip: !sdkRoot && !process.env.OPENCLAW_SDK_ROOT && "Requires an installed OpenClaw peer SDK",
}, async t => {
  assert.ok(sdkRoot);
  const bind = await nativeFixture(sdkRoot);
  const snapshot = await bind("status", "buildChannelAccountSnapshotFromAccount");
  const collect = await bind("channels-status-issues", "collectChannelStatusIssues");
  const { plugin } = await import("../src/index.ts");
  const origin = "https://service.invalid";
  const cfg = { channels: { [channel]: { accounts: {
    alpha: { enabled: true, origin, token: "secret-token", access: { channelIds: ["20"] } },
  } } } };
  const account = plugin.config.resolveAccount(cfg, "alpha");
  const responses = [
    { endpoints: { api_public: origin + "/api", gateway: "wss://service.invalid" } },
    { id: "50", bot: true, username: "secret-name" },
    { id: "20", type: 0, guild_id: "10", permission_overwrites: [] },
    { id: "10", owner_id: "80", roles: [{ id: "10", permissions: "1024" }] },
    { user: { id: "50" }, roles: [] },
  ];
  t.mock.method(globalThis, "fetch", async () => Response.json(responses.shift()));
  const options = { cfg, account, timeoutMs: 2000 };
  const probe = await plugin.status.probeAccount(options);
  const audit = await plugin.status.auditAccount({ ...options, probe });
  const row = await snapshot({ plugin, account, cfg, accountId: "alpha", probe, audit,
    runtime: { running: true, connected: true } });
  assert.equal(row.probe.ok, true);
  assert.equal(row.audit.ok, false);
  const issues = collect({ channelAccounts: { [channel]: [row] } }, [plugin]);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].kind, "permissions");
  assert.match(issues[0].message, /20.*Send Messages/);
  assert.doesNotMatch(JSON.stringify({ row, issues }), /secret-|service\.invalid/);
});
