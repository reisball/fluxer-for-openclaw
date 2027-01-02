import test from "node:test";
import assert from "node:assert/strict";
import { channel, requestedRoom } from "../src/identity.ts";
import { normalizeTarget } from "../src/channel.ts";
import { directory, resolver, resolveNamedTarget, resolveRequestedRoom } from "../src/directory.ts";
import { nativeFixture } from "./fixtures/sdk-bindings.mjs";

function setup(t: any, discoveryStatus = 200) {
  const account = { enabled: true, origin: "https://a.example", token: "alpha",
    directory: { channels: true, dms: true }, dm: { outboundRecipients: ["45", "90", "45"] } };
  const b = { ...account, origin: "https://b.example", token: "beta", access: { communityIds: ["2"] }, dm: { outboundRecipients: ["46"] } };
  const cfg = { channels: { [channel]: { accounts: { a: account, b } } } };
  const calls: string[] = [];
  const guild = { id: "1", name: "One", permissions: "3072" };
  const data: Record<string, any> = {
    "/users/@me": { id: "90" },
    "/users/45": { id: "45", username: "alice" },
    "/users/46": { id: "46", username: "alice" },
    "/users/@me/guilds?limit=200&after=2": [],
    "/users/@me/guilds?limit=200": [guild, { ...guild, id: "2", name: "Two" }],
  };
  for (const id of ["1", "2"]) {
    data["/guilds/" + id + "/members/@me"] = { user: { id: "90" }, roles: ["11", "12"] };
    data["/guilds/" + id + "/channels"] = [
      { id: id + "0", guild_id: id, name: "general", type: 0, permission_overwrites: [] },
    ];
  }
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    const { origin, pathname, search } = new URL(url);
    const path = pathname.replace(/^\/api\/v1/, "") + search;
    calls.push(path);
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    if (path.startsWith("/.well-known/")) {
      assert.equal(new Headers(options.headers).has("authorization"), false);
      if (discoveryStatus !== 200) return new Response("sensitive", { status: discoveryStatus });
      return Response.json({ endpoints: { api_public: origin + "/api", gateway: origin.replace("https:", "wss:") } });
    }
    assert.equal(new Headers(options.headers).get("authorization"), origin === account.origin ? "Bot alpha" : "Bot beta");
    return data[path] ? Response.json(data[path]) : new Response("sensitive", { status: 403 });
  });
  const ctx = { cfg, accountId: "a" };
  return { ctx, account, calls, data, guild, first: data["/guilds/1/channels"][0],
    resolve: (input: string, accountId = "a") => resolveNamedTarget({ cfg, accountId, input }) };
}

test("default directories resolve channels and approved DMs, not unlisted users", async t => {
  const { account, calls, resolve } = setup(t);
  delete (account as any).directory;
  assert.equal((await resolve("One/#general"))?.to, "10");
  assert.equal((await resolve("@alice"))?.to, "user:45");
  account.dm.outboundRecipients = [];
  assert.equal(await resolve("@alice"), null);
  assert.ok(!calls.includes("/users/46"));
});

test("directory can be disabled per account and kind; explicit IDs bypass lookup", async t => {
  const { ctx, account, calls, resolve } = setup(t);
  account.directory = { channels: false, dms: false };
  assert.deepEqual(await directory.listPeersLive(ctx), []);
  assert.deepEqual(await directory.listGroupsLive(ctx), []);
  assert.equal(await resolve("22"), null);
  assert.equal(await resolve(channel + ":user:45"), null);
  assert.equal(await resolve("#general", "unknown"), null);
  assert.equal(await resolve("@alice"), null);
  assert.deepEqual(calls, []);
  assert.equal((await resolve("#general", "b"))?.to, "20");
  assert.ok(!calls.includes("/guilds/1/channels"));
});

test("DM usernames come only from outbound recipients; no self, display names, history or DM opens", async t => {
  const { ctx, calls, data, resolve, account } = setup(t);
  account.directory.channels = false;
  data["/users/45"].global_name = "Eve";
  assert.equal(await resolve("#general"), null);
  assert.deepEqual(await directory.listPeersLive(ctx), [{ kind: "user", name: "alice", handle: "@alice", id: "user:45" }]);
  assert.equal((await resolve("@ALICE"))?.to, "user:45");
  assert.equal(await resolve("@ali"), null);
  assert.equal(await resolve("@eve"), null);
  assert.ok(calls.every(path => path.startsWith("/.well-known/") || ["/users/@me", "/users/45"].includes(path)));
  assert.equal((await resolve("@alice", "b"))?.to, "user:46");
  account.dm.outboundRecipients.push("46");
  await assert.rejects(resolve("@alice"), /Ambiguous/);
  const batch = await resolver.resolveTargets({ ...ctx, inputs: ["alice", "45", "47"], kind: "user" });
  assert.deepEqual(batch.map(x => x.id), [undefined, "user:45", undefined]);
});

test("exact qualified groups; denied names neither leak nor create ambiguity", async t => {
  const { ctx, resolve, first, account, calls } = setup(t);
  account.directory.dms = false;
  assert.equal(await resolve("@alice"), null);
  assert.equal(await resolve("#gen"), null);
  await assert.rejects(resolve("#general"), /Ambiguous/);
  assert.equal((await resolve("One/#general"))?.to, "10");
  assert.equal((await resolve(channel + ":Two/#GENERAL"))?.to, "20");
  assert.equal((await directory.listGroupsLive({ ...ctx, limit: 1 })).length, 1);
  const batch = await resolver.resolveTargets({ ...ctx, kind: "group", inputs: ["general", "One/#general", "missing"] });
  assert.deepEqual(batch.map(x => x.id), [undefined, "10", undefined]);
  first.permission_overwrites = [{ type: 1, id: "90", allow: "0", deny: "2048" }];
  assert.equal((await resolve("#general"))?.to, "20");
  assert.equal(await resolve("One/#general"), null);
  Object.assign(account, { access: { channelIds: ["10"] } });
  assert.deepEqual(await directory.listGroupsLive(ctx), []);
  assert.ok(!calls.includes("/users/45"));
});

test("channel overwrite precedence, timeout, disabled operations and missing permissions", async t => {
  const { ctx, data, first, guild, account } = setup(t);
  Object.assign(account, { access: { communityIds: ["1"] } });
  const check = async (count: number) => assert.equal((await directory.listGroupsLive(ctx)).length, count);
  const overwrite = (id: string, allow: string, deny: string) => ({ id, allow, deny, type: id === "90" ? 1 : 0 });
  first.permission_overwrites = [overwrite("11", "2048", "0"), overwrite("12", "0", "2048"), overwrite("1", "0", "2048")];
  await check(1);
  first.permission_overwrites.unshift(overwrite("90", "0", "1024"));
  await check(0);
  guild.permissions = "8";
  await check(1);
  data["/guilds/1/members/@me"].communication_disabled_until = "2099-01-01T00:00:00Z";
  await check(0);
  data["/guilds/1/members/@me"].communication_disabled_until = null;
  Object.assign(guild, { disabled_operations: 16 });
  await check(0);
  Object.assign(guild, { disabled_operations: 0, permissions: undefined });
  await assert.rejects(check(0), /unavailable/);
});

test("incomplete second page or DM response never produces a unique match", async t => {
  const { data, resolve, account, calls } = setup(t);
  const page = data["/users/@me/guilds?limit=200"];
  Object.assign(account, { access: { communityIds: ["1", "201"] } });
  while (page.length < 200) page.push({ id: String(page.length + 1) });
  await assert.rejects(resolve("#general"), /unavailable/);
  assert.equal(calls.at(-1), "/users/@me/guilds?limit=200&after=200");
  data[calls.at(-1)!] = [];
  assert.equal((await resolve("#general"))?.to, "10");
  account.dm.outboundRecipients.push("47");
  await assert.rejects(resolve("@alice"), /unavailable/);
});

test("native resolver never uses partial or cached matches for sends", { skip: !process.env.OPENCLAW_SDK_ROOT }, async t => {
  const bind = await nativeFixture(process.env.OPENCLAW_SDK_ROOT);
  const resolve = await bind("target-resolver", "resolveChannelTarget");
  const { ctx, data, calls } = setup(t);
  const plugin = { id: channel, meta: { label: "Fluxer" }, directory, resolver,
    messaging: { normalizeTarget, targetResolver: { looksLikeId: (s: string) => !!normalizeTarget(s), resolveTarget: resolveNamedTarget } } };
  const run = (input: string) => resolve({ ...ctx, channel, plugin, input });
  assert.equal((await run("10")).target.to, "10");
  assert.equal((await run("user:45")).target.to, "user:45");
  assert.deepEqual(calls, []);
  const second = data["/guilds/2/channels"].pop();
  assert.equal((await run("#gen")).ok, false);
  assert.equal((await run("#general")).target.to, "10");
  data["/guilds/2/channels"].push(second);
  await assert.rejects(run("#general"), /Ambiguous/);
  assert.equal((await run("Two/#general")).target.to, "20");
  assert.equal((await run("@alice")).target.to, "user:45");
  data["/users/45"].username = "bob";
  assert.equal((await run("@alice")).ok, false);
});

test("short pages do not hide ambiguous community channel names", async t => {
  const { data, resolve } = setup(t);
  const path = "/users/@me/guilds?limit=200";
  const second = data[path].pop();
  data[path + "&after=1"] = [second];
  await assert.rejects(resolve("#general"), /Ambiguous/);
});

test("host cross-context display never reads the live directory or exposes names", { skip: !process.env.OPENCLAW_SDK_ROOT }, async t => {
  const bind = await nativeFixture(process.env.OPENCLAW_SDK_ROOT);
  const display = await bind("target-resolver", "lookupDirectoryDisplay");
  const activate = await bind("runtime", "setActivePluginRegistry");
  const registry = (await bind("registry-empty", "createEmptyPluginRegistry"))();
  const { ctx, calls, data } = setup(t);
  delete data["/users/@me/guilds?limit=200"];
  const plugin = { id: channel, meta: { label: "Fluxer" }, directory, messaging: { normalizeTarget } };
  registry.channels.push({ pluginId: channel, plugin, source: "fixture" });
  activate(registry, "fluxer-directory");
  try {
    for (const targetId of ["10", "user:45"]) {
      assert.equal(await display({ ...ctx, channel, targetId }), undefined);
    }
    assert.deepEqual(calls, []);
  } finally {
    activate((await bind("registry-empty", "createEmptyPluginRegistry"))(), "fluxer-empty");
  }
});

test("configured directory restrictions are distinct from a miss and require no HTTP lookup", async t => {
  const { ctx, account, calls } = setup(t);
  account.directory = { channels: false, dms: false };
  for (const [kind, input, option] of [["user", "@alice", "directory.dms"], ["group", "#general", "directory.channels"]] as const) {
    const [item] = await resolver.resolveTargets({ ...ctx, kind, inputs: [input] });
    assert.equal(item.resolved, false);
    assert.ok(item.note?.includes(option));
    assert.match(item.note!, /plugin.*disabled/i);
  }
  assert.deepEqual(calls, []);
});

test("registered resolver explains disabled lookup and keeps hidden and absent targets indistinguishable",
  { skip: !process.env.OPENCLAW_SDK_ROOT }, async t => {
    const { plugin } = await import("../src/index.ts");
    const bind = await nativeFixture(process.env.OPENCLAW_SDK_ROOT);
    const resolve = await bind("target-resolver", "resolveChannelTarget");
    const { ctx, account, calls, first, data } = setup(t);
    const run = (input: string) => resolve({ ...ctx, channel, plugin, input });
    account.directory = { channels: false, dms: false };
    await assert.rejects(run("#general"), /plugin.*disabled.*directory\.channels/i);
    await assert.rejects(run("@alice"), /plugin.*disabled.*directory\.dms/i);
    assert.equal((await run("10")).target.to, "10");
    assert.deepEqual(calls, []);
    account.directory = { channels: true, dms: true };
    first.permission_overwrites = [{ type: 1, id: "90", allow: "0", deny: "2048" }];
    const miss = async (input: string) => {
      const [item] = await resolver.resolveTargets({ ...ctx, inputs: [input], kind: "group" });
      assert.match(item.note!, /no match.*writable/i);
      await assert.rejects(run(input), { message: item.note });
      return item.note;
    };
    const absent = await miss("One/#absent");
    assert.equal(await miss("One/#general"), absent);
    Object.assign(account, { access: { channelIds: ["10"] } });
    assert.equal(await miss("Two/#general"), absent);
    assert.doesNotMatch(absent!, /One|Two|general|absent|10|20|alpha|beta/);
    await assert.rejects(run("@unknown"), /no match.*approved DM/i);
    delete data["/guilds/1/channels"];
    await assert.rejects(run("#general"), /Fluxer denied.*directory.*403/i);
    assert.ok(calls.every(path => !path.endsWith("/messages")));
  });

for (const status of [401, 403]) {
  test("public discovery HTTP " + status + " does not establish a directory or credential refusal", async t => {
    const { calls, resolve } = setup(t, status);
    await assert.rejects(resolve("@alice"), (error: Error) => {
      assert.match(error.message, /directory unavailable.*instance discovery/i);
      assert.doesNotMatch(error.message, /authentication|token|denied|sensitive|alice|alpha|example/i);
      return true;
    });
    assert.deepEqual(calls, ["/.well-known/fluxer"]);
  });
}

test("a directory refusal is not a no-match, and a malformed response is not a refusal", async t => {
  const { data, resolve } = setup(t);
  delete data["/users/45"];
  await assert.rejects(resolve("@alice"), (error: Error) => {
    assert.match(error.message, /Fluxer denied.*directory.*403/i);
    assert.doesNotMatch(error.message, /sensitive|alice|45|alpha|example/);
    return true;
  });
  data["/users/45"] = { id: "46", username: "secret" };
  await assert.rejects(resolve("@alice"), (error: Error) => {
    assert.match(error.message, /directory unavailable/);
    assert.doesNotMatch(error.message, /403|denied|secret|46/);
    return true;
  });
});

test("no DM recipients and local ID restrictions name the plugin gate without probing Fluxer",
  { skip: !process.env.OPENCLAW_SDK_ROOT }, async t => {
    const { plugin } = await import("../src/index.ts");
    const { account, ctx, calls } = setup(t);
    account.dm.outboundRecipients = [];
    Object.assign(account, { access: { channelIds: ["10"] } });
    await assert.rejects(plugin.messaging.targetResolver.resolveTarget({ ...ctx, input: "@alice" }), /plugin.*dm\.outboundRecipients/);
    await assert.rejects(plugin.outbound.sendText({ ...ctx, to: "user:45", text: "private" }), {
      name: "PlatformMessageNotDispatchedError", retryable: false, message: /plugin.*dm\.outboundRecipients/,
    });
    await assert.rejects(plugin.outbound.sendText({ ...ctx, to: "20", text: "private" }), /plugin.*access\.channelIds/);
    assert.deepEqual(calls, []);
  });

test("only explicit room handles constrain a turn; never choose between two destinations", () => {
  assert.equal(requestedRoom("Tell Herbert in Workshop/#project: Print ready."), "workshop/#project");
  assert.equal(requestedRoom("Schreib ihm in „Workshop/#project“."), "workshop/#project");
  assert.equal(requestedRoom("In Workshop / #project, please."), "workshop/#project");
  assert.equal(requestedRoom('Is Herbert in "The Workshop/#project"?'), "the workshop/#project");
  assert.equal(requestedRoom("Workshop/#project and WORKSHOP/#Project."), "workshop/#project");
  assert.equal(requestedRoom("Lab/#project or Workshop/#project?"), false);
  assert.equal(requestedRoom("Just #project; see https://example.org/#project"), undefined);
  assert.equal(requestedRoom("Tell Herbert here"), undefined);
});

test("literal multi-word room handles never select the shorter community", () => {
  const guilds = ["Old Workshop", "Workshop"];
  assert.equal(requestedRoom("Tell Herbert in Old Workshop/#project", guilds), "old workshop/#project");
  assert.equal(requestedRoom('Tell Herbert in "Old Workshop"/#project', guilds), "old workshop/#project");
  assert.equal(requestedRoom("Sag es „Old Workshop“/#project.", guilds), "old workshop/#project");
  assert.equal(requestedRoom("Old Workshop/#project or Workshop/#project", guilds), false);
  assert.equal(requestedRoom("Tell Herbert in Workshop/#project", guilds), "workshop/#project");
});

test("pin the full community even if only its suffix has a writable channel", async t => {
  const { ctx, guild, data, first, account } = setup(t);
  guild.name = "Old Workshop";
  data["/users/@me/guilds?limit=200"][1].name = "Workshop";
  const request = "Tell Herbert in Old Workshop/#general.";
  assert.equal(await resolveRequestedRoom(ctx, request), "10");
  assert.equal(await resolveRequestedRoom(ctx, 'In "Old Workshop"/#general'), "10");
  assert.equal(await resolveRequestedRoom(ctx, "In Workshop/#general"), "20");
  first.name = "other";
  assert.equal(await resolveRequestedRoom(ctx, request), undefined);
  Object.assign(account, { access: { communityIds: ["2"] } });
  assert.equal(await resolveRequestedRoom(ctx, request), undefined);
  account.directory.channels = false;
  await assert.rejects(resolveRequestedRoom(ctx, request), /directory.channels/);
});
