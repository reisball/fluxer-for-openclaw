import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { GuildOperations, PermissionFlags as P } from "@fluxerjs/core";
import { resolveAccount } from "../src/channel.ts";
import { readCommunityInfo } from "../src/community-info.ts";
import { channel } from "../src/identity.ts";

type Request = Parameters<typeof readCommunityInfo>[0];
const origin = "https://one.invalid";
const discovery = "/.well-known/fluxer";
const guild = "/guilds/10";
const channels = guild + "/channels";
const member = (id: string) => guild + "/members/" + id;
const self = member("@me");
const viewer = member("60");
const target = "/channels/20";
const polls = 1n << 49n;
const role = (id: string, name: string, permissions = 0n) => ({
  id, name, permissions: String(permissions), tags: { bot_id: "999" }, icon: "secret",
});
const rule = (id: string, allow: bigint, deny = 0n) => ({
  id, type: id === "50" || id === "60" ? 1 : 0, allow: String(allow), deny: String(deny),
});
const room = (id: string, extra = {}) => ({
  id, type: 0, guild_id: "10", permission_overwrites: [], ...extra,
});
const hidden = (id: string, from: string) => room(id, {
  name: "hidden", topic: "hidden", permission_overwrites: [rule(from, 0n, P.ViewChannel)],
});
const denied = /unavailable or not visible/;

function fixture(t: TestContext) {
  const account = resolveAccount({ channels: { [channel]: { accounts: { one: {
    origin, token: "secret-token", enabled: true, directory: { channels: true },
  } } } } });
  const roles = [
    role("10", "@everyone", P.ViewChannel | P.ReadMessageHistory | P.SendMessages),
    { ...role("11", "team", P.AddReactions | polls), color: 23, hoist: false, position: 3,
      mentionable: true, managed: false },
    role("12", "team"),
  ];
  const responses: Record<string, any> = {
    "/users/@me": { id: "50", bot: true },
    [guild]: { id: "10", owner_id: "99", roles, disabled_operations: 0 },
    [self]: { user: { id: "50", username: "bot" }, roles: ["11", "12"] },
    [viewer]: { user: { id: "60", username: "sender" }, roles: [] },
    [member("70")]: { user: { id: "70", username: "user", email: "secret" }, roles: ["12", "11"],
      nick: "test", bio: "secret", joined_at: "secret" },
    [target]: room("20", { name: "general", topic: "visible", last_message_id: "999" }),
  };
  const calls: string[] = [];
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) => {
    const { origin, pathname, search } = new URL(url);
    const path = pathname.replace(/^\/api\/v1/, "") + search;
    calls.push(path);
    if (path === discovery) {
      return Response.json({ endpoints: { api_public: origin + "/api", gateway: origin.replace("https:", "wss:") } });
    }
    const data = responses[path] ?? 404;
    return typeof data === "number" ? new Response("secret error", { status: data }) : Response.json(data);
  });
  t.after(() => {
    for (const { arguments: [url, init] } of fetch.mock.calls) {
      const { origin: instance, pathname } = new URL(url);
      assert.ok(instance === origin || instance === "https://two.invalid");
      assert.equal(init?.method, "GET");
      assert.equal(init?.body, undefined);
      assert.equal(init?.redirect, "error");
      assert.equal(new Headers(init?.headers).get("Authorization"), pathname === discovery ? null :
        instance === origin ? "Bot secret-token" : "Bot second-token");
    }
  });
  const run = (action: Request["action"], params = {}, overrides: Partial<Request> = {}) =>
    readCommunityInfo({ action, account, botId: "50", channelId: "20", guildId: "10", senderId: "60", params, ...overrides });
  return { run, responses, roles, calls, account };
}

test("matching REST identities cannot authorize a different gateway bot", async t => {
  const { run, calls } = fixture(t);
  for (const action of ["channel-info", "permissions"] as const) {
    await assert.rejects(run(action, {}, { botId: "51" }), denied);
  }
  assert.ok(!calls.includes(guild));
});

test("member-info resolves role IDs within the current guild, not names or cached memberships", async t => {
  const { run, responses, calls } = fixture(t);
  const lookup = () => run("member-info", { userId: "70" });
  await assert.rejects(run("member-info", { userId: "user" }), /userId/);
  await assert.rejects(run("member-info"), /userId/);
  assert.deepEqual(calls, []);
  assert.deepEqual(await lookup(), { guildId: "10", member: {
    id: "70", username: "user", nick: "test", roles: [{ id: "12", name: "team" }, { id: "11", name: "team" }],
  } });
  responses[member("70")] = { user: { id: "70", username: "user" }, roles: [] };
  assert.deepEqual(await lookup(), { guildId: "10", member: { id: "70", username: "user", roles: [] } });
  for (const invalid of [{ roles: ["90"] }, { guild_id: "90" }, { user: { id: "91" } }]) {
    responses[member("70")] = { user: { id: "70", username: "user" }, roles: [], ...invalid };
    await assert.rejects(lookup(), denied);
  }
  responses[member("70")] = 404;
  await assert.rejects(lookup(), denied);
  assert.ok(!calls.includes("/users/70"));
});

const list = guild + "/members?limit=1000";
const lookup = { fluxerMemberName: "Herbert" };
const person = (id: string, name: string) => ({ user: { id, username: name, global_name: null }, roles: [] });

test("exact member lookup reads through the empty page, verifies the ID and never returns a roster", async t => {
  const { run, responses, account, calls } = fixture(t);
  assert.equal(account.directory.members, true);
  assert.equal(account.directory.dms, true);
  responses[list] = [person("50", "herbert2"), person("60", "sender")];
  const next = list + "&after=60";
  const last = list + "&after=70";
  responses[last] = [];
  for (const candidate of [
    person("70", "HERBERT"),
    { ...person("70", "a"), nick: "Herbert" },
    { user: { id: "70", username: "b", global_name: "Herbert" }, roles: [], nick: "herbert", bio: "secret" },
  ]) {
    responses[next] = [candidate];
    responses[member("70")] = candidate;
    assert.deepEqual(await run("member-info", lookup), { guildId: "10", channelId: "20", status: "matched", member: { id: "70" } });
    assert.deepEqual(calls.slice(-4), [list, next, last, member("70")]);
  }
  const miss = { guildId: "10", channelId: "20", status: "no-visible-match" };
  assert.deepEqual(await run("member-info", { fluxerMemberName: "Herb" }), miss);
  responses[target].permission_overwrites = [{ id: "70", type: 1, allow: "0", deny: String(P.ViewChannel) }];
  assert.deepEqual(await run("member-info", lookup), miss);
});

test("later roster data cannot contradict the caller or bot's view of either room", async t => {
  const { run, responses } = fixture(t);
  const candidate = person("70", "Herbert");
  responses[member("70")] = candidate;
  responses[list + "&after=70"] = [];
  for (const id of ["60", "50"]) {
    responses[member(id === "60" ? id : "@me")].roles = ["11"];
    responses[list] = [person(id, "lost-role"), candidate];
    for (const channelId of ["20", "21"]) {
      responses[target] = room("20");
      responses["/channels/21"] = room("21");
      responses["/channels/" + channelId] = room(channelId, {
        permission_overwrites: [rule("10", 0n, P.ViewChannel), rule("11", P.ViewChannel),
          { id: id === "60" ? "50" : "60", type: 1, allow: String(P.ViewChannel), deny: "0" },
          { id: "70", type: 1, allow: String(P.ViewChannel), deny: "0" }],
      });
      await assert.rejects(run("member-info", { ...lookup, fluxerMemberChannelId: "21" }), denied);
    }
  }
});

test("member lookup: ambiguity across pages, no guessing on incomplete, refused or stale data", async t => {
  const { run, responses, calls } = fixture(t);
  responses[list] = [person("70", "Herbert")];
  const last = list + "&after=70";
  responses[last] = [{ ...person("80", "other"), nick: "Herbert" }];
  assert.deepEqual(await run("member-info", lookup), { guildId: "10", channelId: "20", status: "ambiguous",
    clarification: "Ask for a unique name or user ID. Do not send." });
  assert.ok(!calls.includes(member("70")));
  for (const bad of [429, 500, {}, [{}], [person("69", "a")], responses[list],
    [{ ...person("80", "b"), guild_id: "11" }]]) {
    responses[last] = bad;
    await assert.rejects(run("member-info", lookup), denied);
  }
  responses[last] = 403;
  await assert.rejects(run("member-info", lookup), /Fluxer denied member lookup .*403/);
  responses[last] = [];
  for (const stale of [403, 404, person("70", "changed"), person("71", "Herbert")]) {
    responses[member("70")] = stale;
    await assert.rejects(run("member-info", lookup), denied);
  }
});

test("member lookup is scoped to the requester, account, visible destination and verified guild", async t => {
  const { account, run, responses, calls } = fixture(t);
  const params = { ...lookup, fluxerMemberChannelId: "21" };
  account.directory.members = false;
  await assert.rejects(run("member-info", params), /plugin.*directory.members/);
  assert.equal(calls.length, 0);
  await run("member-info", { userId: "70" });
  account.directory.members = true;
  for (const bad of [{ ...params, userId: "70" }, { fluxerMemberName: " " }, { ...params, fluxerMemberChannelId: "user:70" }]) {
    await assert.rejects(run("member-info", bad), /exact Fluxer/);
  }
  account.directory.channels = false;
  await assert.rejects(run("member-info", params), /directory.channels/);
  account.directory.channels = true;
  const path = "/channels/21";
  for (const invalid of [404, hidden("21", "50"), hidden("21", "60"), room("21", { guild_id: "11" }), room("21", { type: 1 })]) {
    responses[path] = invalid;
    await assert.rejects(run("member-info", params), denied);
  }
  responses[path] = room("21");
  account.channelAllowFrom = { "21": ["80"] };
  await assert.rejects(run("member-info", params), denied);
  assert.ok(!calls.includes(list));
  account.channelAllowFrom = {};
  responses[list] = [person("70", "Herbert")];
  responses[list + "&after=70"] = [];
  responses[member("70")] = person("70", "Herbert");
  assert.deepEqual(await run("member-info", params), { guildId: "10", channelId: "21", status: "matched", member: { id: "70" } });
  const second = { ...account, origin: "https://two.invalid", token: "second-token", accountId: "two" };
  responses[list] = [person("80", "Herbert")];
  responses[list + "&after=80"] = [];
  responses[member("80")] = person("80", "Herbert");
  assert.deepEqual(await run("member-info", params, { account: second }),
    { guildId: "10", channelId: "21", status: "matched", member: { id: "80" } });
});

test("cross-community member lookup verifies both rooms with their own roles and never falls back", async t => {
  const { run, responses, calls, account } = fixture(t);
  const remote = "/guilds/90";
  const roster = remote + "/members?limit=1000";
  const general = room("21", { guild_id: "90", name: "general" });
  responses["/channels/21"] = general;
  responses[remote] = { id: "90", owner_id: "99", roles: [role("90", "@everyone", P.ViewChannel)] };
  responses[remote + "/members/@me"] = person("50", "bot");
  responses[remote + "/members/60"] = person("60", "sender");
  const remoteMember = { ...person("80", "printer"), nick: "Herbert" };
  responses[member("70")] = person("70", "Herbert");
  responses[list] = [responses[member("70")]];
  responses[roster] = [];
  const find = () => run("member-info", { ...lookup, fluxerMemberChannelId: "21" });
  const result = { guildId: "90", channelId: "21" };
  assert.deepEqual(await find(), { ...result, status: "no-visible-match" });
  responses[roster] = [remoteMember];
  responses[roster + "&after=80"] = [];
  responses[remote + "/members/80"] = remoteMember;
  assert.deepEqual(await find(), { ...result, status: "matched", member: { id: "80" } });
  responses[roster + "&after=80"] = [person("81", "Herbert")];
  assert.equal((await find()).status, "ambiguous");
  responses[roster + "&after=80"] = [];
  responses["/channels/21"] = { ...general, permission_overwrites: [{ ...rule("80", 0n, P.ViewChannel), type: 1 }] };
  assert.deepEqual(await find(), { ...result, status: "no-visible-match" });
  responses["/channels/21"] = general;
  responses[roster] = 403;
  await assert.rejects(find(), /Fluxer denied member lookup .*403/);
  assert.ok(!calls.includes(list));
  calls.length = 0;
  for (const id of ["50", "60"]) {
    responses["/channels/21"] = { ...general, permission_overwrites: [rule(id, 0n, P.ViewChannel)] };
    await assert.rejects(find(), denied);
    responses["/channels/21"] = general;
    responses[target] = hidden("20", id);
    await assert.rejects(find(), denied);
    responses[target] = room("20");
  }
  account.guildIds = ["10"];
  await assert.rejects(find(), denied);
  account.guildIds = undefined;
  responses[remote + "/members/60"] = 404;
  await assert.rejects(find(), denied);
  assert.ok(!calls.includes(roster));
});

test("the same name in two communities resolves independently on the same account", async t => {
  const { run, responses } = fixture(t);
  for (const [guildId, channelId, id] of [["10", "20", "71"], ["11", "21", "72"], ["10", "20", "71"]]) {
    const path = "/guilds/" + guildId;
    responses[path] = { id: guildId, owner_id: "99", roles: [role(guildId, "@everyone", P.ViewChannel)] };
    responses[path + "/members/@me"] = person("50", "bot");
    responses[path + "/members/60"] = person("60", "sender");
    responses["/channels/" + channelId] = room(channelId, { guild_id: guildId });
    responses[path + "/members?limit=1000"] = [person(id, "Herbert")];
    responses[path + "/members?limit=1000&after=" + id] = [];
    responses[path + "/members/" + id] = person(id, "Herbert");
    assert.deepEqual(await run("member-info", lookup, { guildId, channelId }),
      { guildId, channelId, status: "matched", member: { id } });
  }
});

test("role-info preserves duplicate names, safely projects roles, and uses the scoped roles route if omitted", async t => {
  const { run, responses, roles, calls } = fixture(t);
  await assert.rejects(run("role-info", { roleId: "team" }), /roleId/);
  assert.deepEqual(calls, []);
  const team = { id: "11", name: "team", color: 23, position: 3, hoist: false, mentionable: true, managed: false };
  assert.deepEqual(await run("role-info", { roleId: "11" }), { guildId: "10", role: team });
  delete responses[guild].roles;
  responses[guild + "/roles"] = roles;
  assert.deepEqual(await run("role-info"), { guildId: "10", roles: [
    { id: "10", name: "@everyone" }, team, { id: "12", name: "team" },
  ] });
  await assert.rejects(run("role-info", { roleId: "90" }), denied);
  responses[guild + "/roles"] = [...roles, roles[1]];
  await assert.rejects(run("role-info"), denied);
});

test("channel-info never discloses a hidden, filtered, missing or mismatched parent", async t => {
  const { run, responses, account, calls } = fixture(t);
  const expected = { guildId: "10", channel: { id: "20", type: 0, name: "general", topic: "visible" } };
  responses[target].parent_id = "30";
  const category = room("30", { type: 4, name: "category", topic: "hidden" });
  responses["/channels/30"] = category;
  assert.deepEqual(await run("channel-info"), { guildId: "10", channel: {
    ...expected.channel, parent: { id: "30", name: "category" },
  } });
  for (const parent of [403, 404, { ...category, id: "31" }, { ...category, guild_id: "99" },
    { ...category, type: 0 }, { ...category, permission_overwrites: undefined },
    { ...hidden("30", "60"), type: 4 }, { ...hidden("30", "50"), type: 4 }]) {
    responses["/channels/30"] = parent;
    assert.deepEqual(await run("channel-info"), expected);
  }
  calls.length = 0;
  account.channelIds = ["20"];
  responses["/channels/30"] = category;
  assert.deepEqual(await run("channel-info"), expected);
  assert.ok(!calls.includes("/channels/30"));
});

test("channel-list filters each channel and category independently and preserves duplicate names", async t => {
  const { run, responses, account } = fixture(t);
  responses[channels] = [
    room("20", { name: "same", parent_id: "30" }),
    room("21", { name: "same", parent_id: "31", topic: "visible",
      permission_overwrites: [rule("50", 0n, P.SendMessages)] }),
    room("22", { type: 2 }), room("30", { type: 4, name: "category" }),
    { ...hidden("31", "60"), type: 4 }, hidden("32", "60"), hidden("33", "50"),
    room("34", { guild_id: "999" }), room("35", { type: 12 }), room("36", { type: 1 }),
    room("37", { permission_overwrites: undefined }), room("38", { topic: "filtered" }),
    room("39", { name: "filtered" }),
  ];
  account.channelIds = responses[channels].map((row: any) => row.id).filter((id: string) => id !== "38");
  account.channelAllowFrom = { "39": ["999"] };
  assert.deepEqual(await run("channel-list"), { guildId: "10", channels: [
    { id: "20", type: 0, name: "same", parent: { id: "30", name: "category" } },
    { id: "21", type: 0, name: "same", topic: "visible" },
    { id: "22", type: 2 }, { id: "30", type: 4, name: "category" },
  ] });
  responses[channels] = [room("20"), hidden("20", "60")];
  await assert.rejects(run("channel-list"), denied);
  responses[channels] = [room("21")];
  await assert.rejects(run("channel-list"), denied);
  account.directory.channels = false;
  await assert.rejects(run("channel-list"), /directory.channels/);
});

test("every lookup requires current visibility, matching membership and the account filters", async t => {
  const { run, responses, calls, account } = fixture(t);
  for (const action of ["member-info", "role-info", "channel-info", "channel-list", "permissions"] as const) {
    for (const invalid of [hidden("20", "60"), hidden("20", "50"), room("20", { guild_id: "99" }),
      room("20", { type: 1 }), room("20", { type: 12 }), room("21")]) {
      responses[target] = invalid;
      responses[channels] = [invalid];
      await assert.rejects(run(action, { userId: "70" }), denied);
    }
  }
  assert.ok(!calls.includes(member("70")));
  responses[target] = room("20");
  for (const [path, invalid] of [
    [self, { user: { id: "51" }, roles: [] }], [self, { ...responses[self], guild_id: "99" }],
    [guild, { ...responses[guild], roles: [...responses[guild].roles, { ...role("22", "hidden"), guild_id: "99" }] }],
    [self, 403], [viewer, 404], [viewer, { guild_id: "90",
      user: { id: "60" }, roles: [] }], [viewer, { user: { id: "61" }, roles: [] }],
    [guild, { ...responses[guild], id: "99" }], ["/users/@me", { id: "50", bot: false }],
  ] as const) {
    const original = responses[path];
    responses[path] = invalid;
    await assert.rejects(run("role-info"), denied);
    await assert.rejects(run("permissions"), denied);
    responses[path] = original;
  }
  calls.length = 0;
  for (const config of [{ enabled: false }, { guildIds: [] }, { channelIds: [] }, { channelAllowFrom: { "20": [] } }]) {
    await assert.rejects(run("permissions", {}, { account: { ...account, ...config } }), denied);
  }
  await assert.rejects(run("member-info", { userId: "70" }, { senderId: "" }), denied);
  await assert.rejects(run("role-info", {}, { signal: AbortSignal.abort(new Error("secret")) }), denied);
  assert.deepEqual(calls, []);
});

test("permissions use effective role and member overrides; server controls and plugin scope stay separate", async t => {
  const { run, responses } = fixture(t);
  const permissions = { viewChannel: "allowed", sendMessages: "allowed", readMessageHistory: "allowed",
    addReactions: "allowed", createPolls: "allowed" };
  responses[guild].disabled_operations = GuildOperations.SendMessage | GuildOperations.Reactions;
  const expected = { guildId: "10", channelId: "20", permissions, communicationTimeout: false,
    plugin: { targetAccess: "allowed" },
    server: { sendMessagesDisabled: true, reactionsDisabled: true, pollAvailability: "unknown" } };
  assert.deepEqual(await run("permissions"), expected);
  const overwrites = [rule("11", P.SendMessages), rule("12", 0n, P.SendMessages), rule("10", 0n, P.SendMessages)];
  responses[target].permission_overwrites = [rule("50", 0n, polls | P.ReadMessageHistory), ...overwrites];
  assert.deepEqual(await run("permissions"), { ...expected,
    permissions: { ...permissions, createPolls: "denied", addReactions: "denied", readMessageHistory: "denied" } });
  responses[target].permission_overwrites = [rule("50", 0n, P.SendMessages), ...overwrites];
  assert.deepEqual(await run("permissions"), { ...expected,
    permissions: { ...permissions, sendMessages: "denied", createPolls: "denied" } });
  responses[guild].owner_id = "50";
  assert.deepEqual(await run("permissions"), expected);
  responses[guild].owner_id = "99";
  responses[self].communication_disabled_until = "2099-01-01T00:00:00Z";
  assert.deepEqual(await run("permissions"), { ...expected, communicationTimeout: true,
    permissions: { ...permissions, sendMessages: "denied", createPolls: "denied", addReactions: "denied" } });
});

test("permissions never present incomplete bot evidence as a denial or grant", async t => {
  const { run, responses } = fixture(t);
  responses[guild].disabled_operations = GuildOperations.SendMessage;
  responses[self].roles = ["80"];
  const expected = { guildId: "10", channelId: "20", communicationTimeout: "unknown",
    permissions: { viewChannel: "unknown", sendMessages: "unknown", readMessageHistory: "unknown",
      addReactions: "unknown", createPolls: "unknown" },
    plugin: { targetAccess: "allowed" },
    server: { sendMessagesDisabled: "unknown", reactionsDisabled: "unknown", pollAvailability: "unknown" } };
  assert.deepEqual(await run("permissions"), expected);
  await assert.rejects(run("channel-info"), denied);
  delete responses[target].permission_overwrites;
  await assert.rejects(run("permissions"), denied);
  assert.deepEqual(await run("permissions", {}, { senderId: undefined }), expected);
});

test("same numeric IDs on another account do not reuse directory or permission results", async t => {
  const { run, responses, account, calls } = fixture(t);
  responses[channels] = [room("20"), room("21", { name: "private", permission_overwrites: [
    rule("10", 0n, P.ViewChannel), rule("11", P.ViewChannel), rule("60", P.ViewChannel),
  ] })];
  assert.deepEqual(await run("channel-list"), { guildId: "10", channels: [
    { id: "20", type: 0 }, { id: "21", type: 0, name: "private" },
  ] });
  const second = { ...account, origin: "https://two.invalid", token: "second-token", accountId: "two" };
  responses[self].roles = [];
  assert.deepEqual(await run("channel-list", {}, { account: second }),
    { guildId: "10", channels: [{ id: "20", type: 0 }] });
  const result = await run("permissions", {}, { account: second });
  assert.deepEqual(result, { guildId: "10", channelId: "20", communicationTimeout: false,
    permissions: { viewChannel: "allowed", sendMessages: "allowed", readMessageHistory: "allowed",
      addReactions: "denied", createPolls: "denied" }, plugin: { targetAccess: "allowed" },
    server: { sendMessagesDisabled: false, reactionsDisabled: false, pollAvailability: "unknown" } });
  responses[viewer] = 404;
  await assert.rejects(run("channel-list", { senderId: undefined }, { account: second }), denied);
  calls.length = 0;
  assert.deepEqual(await run("channel-info", {}, { account: second, senderId: undefined }),
    { guildId: "10", channel: { id: "20", name: "general", topic: "visible", type: 0 } });
  assert.ok(!calls.includes(viewer));
});

test("history needs both visibility and history grants for both participants", async t => {
  const { run, responses } = fixture(t);
  assert.deepEqual(await run("history-access"), { allowed: true });
  await assert.rejects(run("history-access", {}, { senderId: undefined }), denied);
  for (const id of ["50", "60"]) for (const bit of [P.ViewChannel, P.ReadMessageHistory]) {
    responses[target] = room("20", { permission_overwrites: [rule(id, 0n, bit)] });
    await assert.rejects(run("history-access"), denied);
  }
  responses[target] = room("20");
  responses[viewer].roles = ["999"];
  await assert.rejects(run("history-access"), denied);
});
