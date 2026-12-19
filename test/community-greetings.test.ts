import test from "node:test";
import assert from "node:assert/strict";
import { PermissionFlags } from "@fluxerjs/core";
import { resolveAccount } from "../src/channel.ts";
import { createCommunityGreetings } from "../src/community-greetings.ts";
import type { JoinGreeting } from "../src/behavior.ts";

const member = { guildId: "11", userId: "44", joinedAt: 123, username: "user", nickname: "Ada" };
const room = { id: "22", guild_id: "11", type: 0, name: "ALLgemein", permission_overwrites: [] };
const agent = { mode: "agent" as const, prompt: "Say hello", context: ["displayName" as const] };
function setup(settings: JoinGreeting = {}) {
  const greeting: JoinGreeting = {
    enabled: true, channel: { message: { text: "Hello {displayName} in {communityName}" } },
    dm: { message: { text: "Private" } }, ...settings,
  };
  const bot = {
    enabled: true, origin: "https://example.org", token: "fixture", agentId: "helper",
    access: { communityIds: ["11"], channelIds: ["22"], channelAllowFrom: { "22": ["44"] } },
    dm: { outboundRecipients: ["44"] }, behavior: { greetings: { communityJoin: greeting } },
  };
  const cfg = { channels: { "fluxer-for-openclaw": { accounts: { lab: bot } } } };
  const options = {
    rooms: [room], permissions: String(PermissionFlags.ViewChannel | PermissionFlags.SendMessages),
    beforeGuild: () => {}, peer: true, fail: "", agentId: "helper", afterGeneration: () => {}, matchedBy: "binding.guild",
  };
  const posted: string[] = [], warnings: string[] = [], opened: string[] = [], reads: string[] = [];
  const calls: any[] = [];
  const greet = createCommunityGreetings({
    account: resolveAccount(cfg, {}, "lab"), config: () => cfg as any, warn: event => warnings.push(event),
    transport: {
      botId: "99", signal: new AbortController().signal,
      async greetingRead(guildId: string, resource: string) {
        reads.push(resource);
        assert.equal(guildId, "11");
        if (resource === "guild") options.beforeGuild();
        if (resource === "guild") return { id: "11", name: "Forum", owner_id: "88",
          roles: [{ id: "11", permissions: options.permissions }] };
        if (resource === "member") return { user: { id: "99" }, roles: [] };
        return options.rooms;
      },
      async send(id: string, text: string, replyTo: unknown, opts: any) {
        assert.equal(replyTo, undefined);
        assert.equal(opts.singleAttempt, true);
        if (options.fail === id) throw new Error("private diagnostic");
        posted.push(id + ":" + text);
        return "123";
      },
      async openDirectConversation(id: string) { opened.push(id); return "55"; },
      async isDirectConversation(id: string, peer: string) { return options.peer && id === "55" && peer === "44"; },
    } as any,
    route(input: any) {
      assert.equal(input.accountId, "lab");
      assert.equal(input.guildId, "11");
      assert.equal(input.peer, undefined);
      return { matchedBy: options.matchedBy, agentId: options.agentId } as any;
    },
    async complete(input) {
      calls.push(input);
      options.afterGeneration();
      return { agentId: input.agentId, text: "Generated" };
    },
  });
  return { greet, posted, opened, warnings, reads, options, calls, bot, greeting };
}

test("no traffic or generation without opt-in or community access", async () => {
  for (const disable of ["unset", "false", "community"]) {
    const f = setup({ channel: { message: agent } });
    if (disable === "unset") Reflect.deleteProperty(f.bot.behavior, "greetings");
    if (disable === "false") f.greeting.enabled = false;
    if (disable === "community") f.bot.access.communityIds = [];
    await f.greet(member);
    assert.deepEqual([...f.calls, ...f.reads, ...f.posted, ...f.opened], []);
  }
});

test("default public only, concurrent replay and reconnect replay suppressed; new join accepted", async () => {
  const f = setup();
  await Promise.all([f.greet(member), f.greet(member)]);
  await f.greet(member);
  await f.greet({ ...member, joinedAt: 321 });
  await f.greet(member);
  assert.deepEqual(f.posted, Array(2).fill("22:Hello Ada in Forum"));
  assert.deepEqual([...f.opened, ...f.calls, ...f.warnings], []);
});

test("DM only opens the new member's conversation; a mismatched peer gets nothing", async () => {
  const f = setup({ delivery: "dm" });
  await f.greet(member);
  f.options.peer = false;
  await f.greet({ ...member, joinedAt: 456 });
  assert.deepEqual(f.opened, ["44", "44"]);
  assert.deepEqual(f.posted, ["55:Private"]);
  assert.deepEqual(f.reads, []);
});

test("both reuses one agent result with only selected context and no routing from the generated text", async () => {
  const f = setup({ delivery: "both", channel: { message: agent } });
  await f.greet(member);
  assert.deepEqual(f.posted.sort(), ["22:Generated", "55:Generated"]);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].agentId, "helper");
  assert.match(f.calls[0].systemPrompt, /Say hello/);
  assert.deepEqual(f.calls[0].messages, [{ role: "user", content: '{"displayName":"Ada"}' }]);
});

test("both consumes a single round robin step or random selection per event", async () => {
  for (const selection of ["roundRobin", "random"] as const) {
    const f = setup({ delivery: "both", channel: { message: { mode: "pool", selection, items: [{ text: "A" }, { text: "B" }] } } });
    for (let i = 0; i < 4; i++) {
      await f.greet({ ...member, joinedAt: i });
      const [a, b] = f.posted.splice(0).sort();
      assert.equal(a.slice(3), b.slice(3));
      if (selection === "roundRobin") assert.equal(a, i % 2 ? "22:B" : "22:A");
    }
  }
});

test("explicit channel takes priority; separate keeps the private agent result out of the public greeting", async () => {
  for (const fail of ["22", "55", ""]) {
    const f = setup({ delivery: "separate", channel: { channelId: "22", message: { text: "Hi" } }, dm: { message: agent } });
    f.options.rooms = [{ ...room, name: "Other" }, { ...room, id: "23", name: "general" }];
    f.options.fail = fail;
    await f.greet(member);
    assert.deepEqual(f.posted.sort(), ["22:Hi", "55:Generated"].filter(x => !fail || !x.startsWith(fail)));
    assert.equal(f.warnings.length, fail ? 1 : 0);
    assert.doesNotMatch(f.warnings.join(), /private diagnostic/);
  }
});

test("public route fails closed independently of the permitted DM", async () => {
  for (const reason of ["missing", "ambiguous", "other", "voice", "write", "sender", "access", "explicit"]) {
    const f = setup({ delivery: "both" });
    if (reason === "missing") f.options.rooms = [];
    if (reason === "ambiguous") f.options.rooms.push({ ...room, name: "General", id: "23" });
    if (reason === "other") f.options.rooms = [{ ...room, guild_id: "12" }];
    if (reason === "voice") f.options.rooms = [{ ...room, type: 2 }];
    if (reason === "write") f.options.permissions = "0";
    if (reason === "sender") f.bot.access.channelAllowFrom["22"] = [];
    if (reason === "access") f.bot.access.channelIds = [];
    if (reason === "explicit") f.greeting.channel!.channelId = "23";
    await f.greet(member);
    assert.deepEqual(f.posted, ["55:Hello Ada in Forum"], reason);
    assert.equal(f.warnings.length, 1, reason);
  }
});

test("DM initiation grant, binding and live policy are enforced before and after generation", async () => {
  for (const reason of ["recipient", "mismatch", "unbound", "reload", "revoked", "rebound"]) {
    const f = setup({ delivery: "separate", dm: { message: agent } });
    if (reason === "recipient") f.bot.dm.outboundRecipients = [];
    if (reason === "mismatch") f.options.agentId = "other";
    if (reason === "unbound") f.options.matchedBy = "default";
    if (reason === "reload") f.options.afterGeneration = () => { f.greeting.enabled = false; };
    if (reason === "revoked") f.options.afterGeneration = () => { f.bot.dm.outboundRecipients = []; };
    if (reason === "rebound") f.options.afterGeneration = () => { f.options.agentId = "other"; };
    await f.greet(member);
    assert.equal(f.calls.length, ["reload", "revoked", "rebound"].includes(reason) ? 1 : 0, reason);
    assert.deepEqual(f.opened, [], reason);
    assert.deepEqual(f.posted, reason === "reload" ? [] : ["22:Hello Ada in Forum"], reason);
  }
});

test("revoking a DM during community lookup does not poison the shared public source", async () => {
  const f = setup({ delivery: "both" });
  f.options.beforeGuild = () => { f.bot.dm.outboundRecipients = []; };
  await f.greet(member);
  assert.deepEqual(f.opened, []);
  assert.deepEqual(f.posted, ["22:Hello Ada in Forum"]);
});
