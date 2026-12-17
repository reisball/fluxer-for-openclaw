import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { auditAccount, probeAccount, probeIssues } from "../src/account-probe.ts";
import { resolveAccount } from "../src/channel.ts";
import { channel } from "../src/identity.ts";

const origin = "https://instance.invalid";
const discovery = "/.well-known/fluxer";
const identity = "/users/@me";
const guild = "/guilds/10";
const member = guild + "/members/@me";
const target = (id: string, rules: unknown[] = []) =>
  ({ id, type: 0, guild_id: "10", permission_overwrites: rules });
const rule = (id: string, allow: string, deny: string) => ({ id, type: id === "50" ? 1 : 0, allow, deny });
const bot = { user: { id: "50" }, roles: ["11", "12"] };
const community = { id: "10", owner_id: "51", roles: [
  { id: "10", permissions: "3072" }, { id: "11", permissions: "0" }, { id: "12", permissions: "0" },
] };

function fixture(t: TestContext) {
  const responses: Record<string, unknown> = {
    [discovery]: { endpoints: { api_public: origin + "/api", gateway: "wss://instance.invalid" } },
    [identity]: { id: "50", bot: true, username: "secret-name" },
    [guild]: community, [member]: bot, "/channels/20": target("20"),
  };
  const calls: string[] = [];
  const fetch = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const key = url === origin + discovery ? discovery : url.slice((origin + "/api/v1").length);
    calls.push(key);
    const data = responses[key];
    if (typeof data === "number") return new Response("secret-response", { status: data });
    if (data === "hang") await delay(500, undefined, { signal: init.signal! });
    return Response.json(data);
  });
  t.after(() => {
    for (const { arguments: [url, init] } of fetch.mock.calls) {
      assert.equal(init?.method, "GET");
      assert.equal(init?.body, undefined);
      assert.equal(init?.redirect, "error");
      assert.ok(String(url).startsWith(origin + "/"));
      assert.equal(new Headers(init?.headers).get("Authorization"), url === origin + discovery ? null : "Bot secret-token");
    }
  });
  const run = async (ids = ["20"], settings = {}, timeoutMs = 5000) => {
    calls.length = 0;
    const targets = ids.length === 1 ? { channelId: ids[0] } :
      ids.length ? { channels: Object.fromEntries(ids.map(id => [id, {}])) } : {};
    const cfg = { channels: { [channel]: { enabled: true, origin, agentId: "test", ...targets, ...settings } } };
    const account = resolveAccount(cfg, { FLUXER_BOT_TOKEN: "secret-token" });
    const before = JSON.stringify(account);
    const probe = await probeAccount({ account, timeoutMs });
    const audit = await auditAccount({ account, probe, timeoutMs });
    const issues: any[] = [];
    probeIssues({ accountId: "default", probe, audit }, "default", issues);
    assert.equal(JSON.stringify(account), before);
    assert.doesNotMatch(JSON.stringify({ probe, audit, issues }), /secret-|instance\.invalid/);
    return { probe, audit, issues };
  };
  return { responses, calls, run };
}

test("identity errors never start channel lookups or retry a rate limit", async t => {
  const { responses, calls, run } = fixture(t);
  for (const [status, reason] of [[401, "unauthorized"], [403, "forbidden"], [404, "missing"],
    [429, "rate_limited"], [503, "unavailable"], [{ id: "50", bot: false }, "identity"], ["hang", "timeout"]] as const) {
    responses[identity] = status;
    const { probe, audit, issues } = await run(["20"], {}, status === "hang" ? 60 : 5000);
    assert.ok(!probe.ok);
    assert.equal(probe.reason, reason);
    assert.equal(issues[0].kind, status === 401 ? "auth" : "runtime");
    assert.equal(audit, undefined);
    assert.deepEqual(calls, [discovery, identity]);
  }
  await run(["20"], { enabled: false });
  assert.deepEqual(calls, []);
  await run(["20"], { origin: "bad" });
  assert.deepEqual(calls, []);
  responses[discovery] = 401;
  const { issues } = await run();
  assert.equal(issues[0].kind, "runtime");
  assert.match(issues[0].message, /discovery/);
  assert.deepEqual(calls, [discovery]);
  responses[discovery] = { endpoints: { api_public: "https://other.invalid", gateway: "wss://instance.invalid" } };
  assert.equal((await run()).probe.ok, false);
  assert.deepEqual(calls, [discovery]);
});

test("the audit cannot restart the identity check's expired time budget", async t => {
  const { calls } = fixture(t);
  const cfg = { channels: { [channel]: { enabled: true, origin, agentId: "test", channelId: "20" } } };
  const account = resolveAccount(cfg, { FLUXER_BOT_TOKEN: "secret-token" });
  const timer = new AbortController();
  const timeout = t.mock.method(AbortSignal, "timeout", () => timer.signal);
  const probe = await probeAccount({ account, timeoutMs: 2000 });
  timeout.mock.restore();
  timer.abort();
  const audit = await auditAccount({ account, probe, timeoutMs: 2000 });
  assert.equal(audit?.channels[0].reason, "timeout");
  assert.deepEqual(calls, [discovery, identity]);
  const invalid = await probeAccount({ account: { ...account, token: "secret token" }, timeoutMs: 2000 });
  assert.ok(!invalid.ok);
  assert.equal(invalid.reason, "invalid_token");
  assert.deepEqual(calls, [discovery, identity]);
});

test("the permission audit applies everyone, combined roles and member overrides in priority order", async t => {
  const { responses, run, calls } = fixture(t);
  const allow = rule("11", "2048", "0");
  const deny = rule("12", "0", "2048");
  const everyone = rule("10", "0", "2048");
  responses["/channels/21"] = target("21", [everyone]);
  responses["/channels/22"] = target("22", [allow, deny, everyone]);
  responses["/channels/23"] = target("23", [rule("50", "0", "2048"), allow]);
  responses["/channels/24"] = target("24", [rule("50", "2048", "0"), deny]);
  responses["/channels/25"] = target("25", [rule("10", "0", "1024")]);
  const { audit, issues } = await run(["20", "21", "22", "23", "24", "25"]);
  assert.equal(audit?.ok, false);
  assert.deepEqual(audit?.channels.map(c => c.reason ?? c.result),
    ["allowed", "cannot_send", "allowed", "cannot_send", "allowed", "cannot_view"]);
  assert.equal(issues.length, 2);
  assert.match(issues[0].message, /21, 23.*Send Messages/);
  for (const path of [discovery, identity, guild, member]) assert.equal(calls.filter(c => c === path).length, 1);
  assert.equal((await run()).audit?.ok, true);
  responses[member] = { ...bot, communication_disabled_until: "2099-01-01T00:00:00Z" };
  assert.equal((await run()).audit?.channels[0].reason, "muted");
  responses[member] = bot;
  responses[guild] = { ...community, roles: [...community.roles.slice(0, 2), { id: "12", permissions: "8" }] };
  assert.equal((await run(["21"])).audit?.ok, true);
});

test("missing evidence and unsupported channels never count as a successful audit", async t => {
  const { responses, run, calls } = fixture(t);
  assert.equal((await run([])).audit?.reason, "no_targets");
  assert.deepEqual(calls, [discovery, identity]);
  assert.equal((await run(["20"], { guildId: "99" })).audit?.channels[0].reason, "outside");
  assert.ok(!calls.includes(guild));
  for (const [path, data] of [
    ["/channels/20", { ...target("20"), permission_overwrites: undefined }],
    ["/channels/20", target("20", [{ id: "11", type: 0 }])],
    ["/channels/20", { ...target("20"), type: 11 }],
    ["/channels/20", target("21")], [guild, { ...community, roles: community.roles.slice(1) }],
    [member, { ...bot, roles: ["999"] }], [member, { ...bot, user: { id: "99" } }],
    [guild, 403], [member, 404], ["/channels/20", 403], ["/channels/20", 404],
  ] as const) {
    const original = responses[path];
    responses[path] = data;
    const { probe, audit, issues } = await run();
    assert.ok(probe.ok);
    assert.equal(audit?.ok, undefined);
    assert.equal(audit?.channels[0].result, "unchecked");
    assert.match(issues[0].message, /unchecked/);
    responses[path] = original;
  }
});

test("a timeout or rate limit stops further requests and preserves earlier evidence", async t => {
  const { responses, run, calls } = fixture(t);
  for (const failure of [429, "hang"] as const) {
    responses["/channels/21"] = failure;
    const { audit, issues } = await run(["20", "21", "22"], {}, failure === 429 ? 5000 : 100);
    assert.equal(audit?.ok, undefined);
    assert.deepEqual(audit?.channels.map(c => c.result), ["allowed", "unchecked", "unchecked"]);
    assert.equal(audit?.channels[1].reason, failure === 429 ? "rate_limited" : "timeout");
    assert.match(issues[0].message, /unchecked in 21, 22/);
    assert.deepEqual(calls, [discovery, identity, "/channels/20", guild, member, "/channels/21"]);
  }
});
