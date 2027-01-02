// Runs the packed channel against the pinned OpenClaw SDK. No Fluxer/model credentials or network.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { nativeFixture } from "../test/fixtures/sdk-bindings.mjs";
import { nativeWav } from "../test/fixtures/voice.ts";

const [staged, stateDir] = process.argv.slice(2);
process.env.OPENCLAW_STATE_DIR = stateDir;
process.env.OPENCLAW_CONFIG_PATH = join(stateDir, "openclaw.json");
// An unrelated environment token may be present, but must never authenticate a named account.
process.env.FLUXER_BOT_TOKEN = "fixture-unbound-token";
const sdkPath = join(staged, "node_modules/openclaw");
const sdk = name => import(pathToFileURL(join(sdkPath, "dist/plugin-sdk", name + ".js")));
const { version } = JSON.parse(await readFile(join(sdkPath, "package.json"), "utf8"));
const bind = await nativeFixture(sdkPath);
const { buildChannelInboundEventContext, dispatchChannelInboundTurn } = await sdk("channel-inbound");
const { resolveAgentRoute } = await sdk("routing");
const { chunkText } = await sdk("reply-runtime");
const { getMediaDir } = await sdk("media-runtime");
const stagingRoot = join(stateDir, "tmp");
const voiceDir = join(getMediaDir(), "tool-speech-synthesis");
await mkdir(stagingRoot, { recursive: true, mode: 0o700 });
await mkdir(voiceDir, { recursive: true });
process.env.TMPDIR = stagingRoot;
const wav = join(voiceDir, "reply.wav");
const doc = join(stateDir, "example.txt");
const audio = nativeWav();
await Promise.all([writeFile(wav, audio), writeFile(doc, "Fixture document\n")]);

const channel = "fluxer-for-openclaw";
const origin = "https://multi.fluxer.invalid";
const gateway = "wss://multi.fluxer.invalid/ws";
const guildId = "30";
const alpha = {
  enabled: true, origin, token: "fixture-alpha-token", access: { communityIds: [guildId, "31"] },
  directory: { channels: false },
  behavior: { requireMention: false, messages: { linkPreview: true }, reactions: { acknowledgement: { scope: "group-all", emoji: "🌌" } } },
};
const beta = {
  enabled: true, origin, token: "fixture-beta-token", agentId: "fixture",
  directory: { dms: false }, outbound: { linkPreview: false },
  access: { communityIds: [guildId], channelAllowFrom: { "20": ["40"] } },
  behavior: { requireMention: true, messages: { replyToMode: "off", linkPreview: false } },
  attachments: { voice: { loadTimeoutSeconds: 46 } },
};
const cfg = {
  channels: { [channel]: { accounts: { alpha, beta } } },
  agents: { list: [{ id: "fixture", default: true }, { id: "override" }] },
  bindings: [
    { agentId: "fixture", match: { channel, accountId: "alpha" } },
    { agentId: "fixture", match: { channel, accountId: "beta", guildId } },
    // The raw Fluxer peer (not an account-qualified ID) must reach SDK binding resolution.
    { agentId: "override", match: { channel, accountId: "alpha", peer: { kind: "channel", id: "21" } } },
    // An exact binding into another agent is denied when the named guard is set.
    { agentId: "override", match: { channel, accountId: "beta", peer: { kind: "channel", id: "21" } } },
  ],
  logging: { file: join(stateDir, "fixture.log") },
};
const solo = { enabled: true, origin, token: "fixture-solo-token", access: { communityIds: [guildId] }, agentId: "fixture" };
const soloCfg = {
  ...cfg,
  channels: { [channel]: { accounts: { solo } } },
  bindings: [{ agentId: "fixture", match: { channel, accountId: "solo" } }],
};
await writeFile(process.env.OPENCLAW_CONFIG_PATH, JSON.stringify(cfg));

const bots = new Map([
  [alpha.token, { accountId: "alpha", botId: "90" }],
  [beta.token, { accountId: "beta", botId: "91" }],
]);
const sockets = new Map();
const registryChecks = [];
const lookups = [];
const posts = [];
const reactions = [];
const questionEmoji = [];
const questionReceipts = [];
const deletedQuestions = [];
const acknowledgements = [];
let rateLimitChannelLookup = false;
let stickerStatus = 200;
const sticker = { id: "9223372036854775807", name: "/stop", animated: true };
let reactionStatus = 204;
let afterLookup;
const unexpected = [];
function requireBot(token) {
  const bot = bots.get(token);
  if (!bot) {
    unexpected.push("Unexpected fixture credential");
    assert.fail("Unconfigured account used a transport");
  }
  return bot;
}

globalThis.WebSocket = class extends EventEmitter {
  readyState = 1;
  constructor(url) {
    super();
    assert.equal(url, gateway + "?v=1&encoding=json");
    queueMicrotask(() => this.frame({ op: 10, d: { heartbeat_interval: 60_000 } }));
  }
  frame(frame) {
    this.emit("message", JSON.stringify(frame));
  }
  send(data) {
    const frame = JSON.parse(data);
    if (frame.op === 1) return this.frame({ op: 11 });
    assert.equal(frame.op, 2, "Fixture expects a fresh Identify");
    const bot = requireBot(frame.d.token);
    const key = frame.d.shard?.[0] ? bot.accountId + ":" + frame.d.shard[0] : bot.accountId;
    assert.ok(!sockets.has(key), "Duplicate Identify for one account/shard");
    this.bot = bot;
    sockets.set(key, this);
    // Defer READY until both bots have independently identified.
  }
  ready() {
    this.frame({ op: 0, t: "READY", d: {
      user: { id: this.bot.botId, bot: true }, session_id: "fixture-" + this.bot.accountId, guilds: [],
    } });
  }
  message(id, channelId, fields = {}) {
    const botId = this.bot.botId;
    this.frame({ op: 0, t: "MESSAGE_CREATE", s: Number(id), d: {
      id, guild_id: guildId, channel_id: channelId, author: { id: "40" },
      type: 0, content: "Hello <@" + botId + ">", mentions: [{ id: botId }], ...fields,
    } });
  }
  close() { this.readyState = 3; }
};

globalThis.fetch = async (url, init) => {
  const { pathname, origin: destination } = new URL(url);
  if (destination !== origin) {
    unexpected.push("Unexpected fixture origin");
    assert.fail("Unexpected network destination");
  }
  assert.equal(init.redirect, "error");
  const headers = new Headers(init.headers);
  const authorization = headers.get("Authorization");
  if (pathname === "/.well-known/fluxer") {
    assert.equal(authorization, null);
    return Response.json({ endpoints: { api_public: origin + "/api", gateway } });
  }
  assert.match(authorization, /^Bot /);
  const { accountId } = requireBot(authorization.slice(4));
  if (pathname === "/api/v1/users/@me/guilds") return Response.json(new URL(url).searchParams.has("after") ? [] : [{ id: guildId, name: "Lab", permissions: "3072" }]);
  if (pathname === "/api/v1/guilds/30/members/@me") return Response.json({ user: { id: "91" }, roles: [] });
  if (pathname === "/api/v1/guilds/30/channels") return Response.json([
    { id: "20", name: "general", guild_id: guildId, type: 0, permission_overwrites: [] },
  ]);
  if (pathname === "/api/v1/gateway/bot") {
    registryChecks.push(accountId);
    return Response.json({ url: gateway, shards: accountId === "alpha" ? 2 : 1 });
  }
  const ack = /^\/api\/v1\/channels\/(\d+)\/messages\/(\d+)\/reactions\/([^/]+)\/@me$/.exec(pathname);
  if (pathname === "/api/v1/guilds/30/members/40") return Response.json({ user: { id: "40" } });
  if (ack && ack[1] === "20" && Number(ack[2]) > 1000 && init.method === "PUT") {
    questionEmoji.push([accountId, ack[2], decodeURIComponent(ack[3])]);
    return new Response(null, { status: 204 });
  }
  if (init.method === "PATCH" && accountId === "beta" && /^\/api\/v1\/channels\/20\/messages\/\d+$/.test(pathname)) {
    const id = pathname.split("/").at(-1);
    const { content } = await new Response(init.body).json();
    questionReceipts.push([id, content]);
    return Response.json({ id, channel_id: "20" });
  }
  if (init.method === "DELETE" && /^\/api\/v1\/channels\/20\/messages\/\d+$/.test(pathname)) {
    deletedQuestions.push(pathname.split("/").at(-1));
    return new Response(null, { status: 204 });
  }
  if (ack && ["🌌", "👀"].includes(decodeURIComponent(ack[3]))) {
    acknowledgements.push([accountId, ack[1], ack[2], decodeURIComponent(ack[3]), init.method]);
    return new Response(null, { status: ack[2] === "102" ? 403 : 204 });
  }
  if (/^\/api\/v1\/channels\/20\/messages\/(101|102|103)\/reactions\//.test(pathname)) {
    reactions.push([accountId, pathname, init.method]);
    assert.equal(init.body, undefined);
    return reactionStatus === 204 ? new Response(null, { status: 204 }) :
      Response.json({ detail: "private fixture detail" }, { status: reactionStatus });
  }
  const route = /^\/api\/v1\/channels\/(20|21|23)(?:\/(messages|typing))?$/.exec(pathname);
  if (!route) {
    unexpected.push(pathname);
    assert.fail("Unexpected fixture API request");
  }
  const [, target, operation] = route;
  if (init.method === "GET" && !operation) {
    lookups.push({ accountId, target });
    if (rateLimitChannelLookup) return Response.json({}, { status: 429 });
    afterLookup?.();
    return Response.json({ id: target, type: 0, guild_id: target === "23" ? "999" : guildId });
  }
  if (init.method === "POST" && operation === "typing") return new Response(null, { status: 204 });
  assert.equal(init.method, "POST");
  assert.equal(operation, "messages");
  const form = init.body instanceof FormData ? init.body : init.body instanceof ReadableStream && headers.get("content-type")?.startsWith("multipart/")
    ? await new Response(init.body, { headers }).formData() : undefined;
  const fields = JSON.parse(form ? form.get("payload_json") : init.body instanceof ReadableStream ? await new Response(init.body).text() : init.body);
  const file = form?.get("files[0]");
  posts.push({ accountId, target, fields, bytes: file ? Buffer.from(await file.arrayBuffer()) : undefined });
  if (fields.content === "Refused text fixture") return Response.json({ detail: "private" }, { status: 403 });
  if (fields.sticker_ids && stickerStatus !== 200) return Response.json({ detail: "private" }, { status: stickerStatus });
  return Response.json({ id: String(1000 + posts.length), channel_id: target, poll: fields.poll });
};
globalThis.fetch.mock = {};

const { plugin } = await import(pathToFileURL(join(staged, "dist/index.js")));
assert.deepEqual(plugin.config.listAccountIds(cfg).sort(), ["alpha", "beta"]);
const resolve = (accountId, config = cfg) => plugin.config.resolveAccount(config, accountId);
const configured = (account) => plugin.config.isConfigured(account, cfg);
const enabled = (account) => plugin.config.isEnabled(account, cfg);
assert.deepEqual(plugin.config.listAccountIds({}), []);
assert.equal(plugin.config.defaultAccountId({}), "default");
assert.equal(plugin.config.defaultAccountId(cfg), "default");
assert.equal(plugin.config.defaultAccountId(soloCfg), "solo");
assert.equal(resolve(undefined, soloCfg).accountId, "solo");
for (const account of [resolve(undefined, {}), resolve(undefined), resolve("default", soloCfg), resolve("absent", soloCfg)]) {
  assert.ok(!enabled(account) && !configured(account));
}
for (const [id, raw] of Object.entries({ alpha, beta })) {
  const account = resolve(id);
  assert.equal(account.accountId, id);
  assert.equal(account.token, raw.token);
  assert.ok(enabled(account) && configured(account));
}
for (const field of ["origin", "token", "enabled"]) {
  const incomplete = { ...beta };
  delete incomplete[field];
  const config = { channels: { [channel]: { accounts: { beta: incomplete } } } };
  const account = resolve("beta", config);
  assert.ok(!enabled(account) || !configured(account), "Named account inherited a missing " + field);
}

const expected = new Map([
  ["103", { accountId: "alpha", agentId: "fixture", target: "20" }],
  ["101", { accountId: "alpha", agentId: "fixture", target: "20" }],
  ["102", { accountId: "beta", agentId: "fixture", target: "20" }],
  ["104", { accountId: "alpha", agentId: "override", target: "21" }],
  ["110", { accountId: "alpha", agentId: "fixture", target: "20" }],
  ["111", { accountId: "beta", agentId: "fixture", target: "20" }],
]);
const dispatched = new Map();
let communitySource;
const bindingMatches = [];
const failures = [];
const channelRuntime = {
  routing: {
    resolveAgentRoute(input) {
      if (input.peer.id === "29") throw new Error("Fixture route unavailable");
      const route = resolveAgentRoute(input);
      bindingMatches.push({ accountId: input.accountId, peerId: input.peer.id, matchedBy: route.matchedBy });
      return route;
    },
  },
  text: { chunkText },
  inbound: {
    buildContext: buildChannelInboundEventContext,
    async dispatch(params) {
      const id = params.ctxPayload.MessageSid;
      if (id === "110") communitySource = params.ctxPayload;
      try {
        assert.ok(expected.has(id), `Unexpected inbound dispatch for message ${id}`);
        const { accountId, agentId, target } = expected.get(id);
        const sessionKey = "agent:" + agentId + ":" + channel + ":channel:" + accountId + "-" + target;
        assert.equal(params.accountId, accountId);
        assert.equal(params.ctxPayload.AccountId, accountId);
        assert.deepEqual(params.route, { agentId, sessionKey });
        assert.equal(params.ctxPayload.SessionKey, sessionKey);
        assert.equal(params.ctxPayload.OriginatingTo, channel + ":channel:" + target);
        if (id === "101" || id === "103") {
          const data = params.ctxPayload;
          assert.equal(data.BodyForAgent, id === "101" ? "[sticker]" : "Hello");
          assert.deepEqual(data.ChannelStructuredContext.find(entry => entry.type === "stickers").payload, [sticker]);
          assert.ok(!JSON.stringify([data.Body, data.RawBody, data.CommandBody]).includes(sticker.name));
        }
        const turn = await dispatchChannelInboundTurn({
          ...params,
          dispatchReplyFromConfig: async ({ dispatcher }) => {
            const queuedFinal = dispatcher.sendFinalReply({ text: "Automatic " + id });
            return { queuedFinal, counts: dispatcher.getQueuedCounts() };
          },
        });
        dispatched.set(id, sessionKey);
        return turn;
      } catch (error) {
        failures.push(error);
        throw error;
      }
    },
  },
};
function start(accountId, config = cfg) {
  const abort = new AbortController();
  const run = { abort, status: { accountId }, warnings: [] };
  run.task = plugin.gateway.startAccount({
    cfg: config, accountId, account: resolve(accountId, config), abortSignal: abort.signal, channelRuntime,
    log: { warn: line => run.warnings.push(JSON.parse(line).event) },
    getStatus: () => run.status, setStatus: status => { run.status = status; },
  });
  run.task.catch(error => failures.push(error));
  return run;
}
async function waitFor(predicate, message) {
  // The pinned SDK can initialize its state database on the first dispatched
  // turn; poll a condition with a bounded deadline rather than a fixed delay.
  const deadline = performance.now() + 10_000;
  while (!predicate() && !failures.length && performance.now() < deadline) await sleep(10);
  if (failures.length) throw failures[0];
  assert.ok(predicate(), message + "; dispatched message IDs: " + [...dispatched.keys()].join(", "));
}

async function checkNativeStop() {
  const channelsHandlers = await bind("channels", "channelsHandlers");
  const namedOnly = { ...cfg, channels: { [channel]: { accounts: { beta } } } };
  for (const [config, expected] of [[namedOnly, "beta"], [soloCfg, "solo"]]) {
    const stopped = [];
    const responses = [];
    await channelsHandlers["channels.stop"]({
      params: { channel },
      respond: (...args) => responses.push(args),
      context: {
        getRuntimeConfig: () => config,
        getRuntimeSnapshot: () => ({ channels: {}, channelAccounts: {} }),
        stopChannel: async (...args) => stopped.push(args),
      },
    });
    assert.deepEqual(stopped, [[channel, expected]], "Native stop must target the only configured account");
    assert.deepEqual(responses, [[true, { channel, accountId: expected, stopped: true }, undefined]]);
  }
}

async function checkNativeDelivery() {
  const resolveDeliveryTarget = await bind("delivery-target", "resolveDeliveryTarget");
  const resolveAgentDeliveryPlanWithSessionRoute = await bind("agent-delivery", "resolveAgentDeliveryPlanWithSessionRoute");
  const commitConfirmedVisibleMessage = await bind("delivery-queue-recovery", "commitConfirmedVisibleMessage");
  bots.set(solo.token, { accountId: "solo", botId: "92" });
  const runningSolo = start("solo", soloCfg);
  try {
    await waitFor(() => sockets.has("solo"), "Sole account must identify before READY");
    sockets.get("solo").ready();
    await waitFor(() => runningSolo.status.connected, "Sole account must be connected");
    const sessionContext = { usedSharedMainFallback: false };
    // Check native binding scope independently from the account-isolated
    // session key used by both planners, even when only one bot exists.
    for (const [match, global, bound, expected, communityIds = [guildId]] of [
      [{ peer: { kind: "channel", id: "20" } }, "per-group", "main", "main"],
      [{}, "main", "per-group", channel + ":channel:20"],
      [{ guildId }, "per-group", "main", "main"],
      [{ guildId }, "per-group", "main", channel + ":channel:20", [guildId, "31"]],
    ]) {
      const scoped = {
        ...soloCfg, channels: { [channel]: { accounts: { solo: { ...solo, access: { communityIds } } } } },
        session: { groupScope: global },
        bindings: [{ agentId: "fixture", match: { channel, accountId: "solo", ...match },
          session: { groupScope: bound } }],
      };
      const knownRoute = resolveAgentRoute({ cfg: scoped, channel, accountId: "solo",
        guildId: communityIds.length > 1 ? undefined : guildId, peer: { kind: "channel", id: "20" } });
      assert.equal(knownRoute.sessionKey, "agent:fixture:" + expected);
      const isolatedKey = "agent:fixture:" + channel + ":channel:solo-20";
      const cron = await resolveDeliveryTarget(scoped, "fixture", { channel, to: "20" }, { sessionContext });
      const agent = await resolveAgentDeliveryPlanWithSessionRoute({
        cfg: scoped, agentId: "fixture", requestedChannel: channel, explicitTo: "20", wantsDelivery: true,
      });
      assert.equal(cron.sessionRoute?.sessionKey, isolatedKey, "Cron must isolate the named bot");
      assert.equal(agent.resolvedSessionKey, isolatedKey, "Agent delivery must isolate the named bot");
    }
    for (const [config, accountId] of [[cfg, "alpha"], [cfg, "beta"], [soloCfg, undefined]]) {
      const bot = accountId ?? "solo";
      const sessionKey = "agent:fixture:" + channel + ":channel:" + bot + "-20";
      for (const to of ["20", channel + ":20"]) {
        const label = bot + " " + to;
        const cron = await resolveDeliveryTarget(config, "fixture", {
          channel, to, accountId,
        }, { sessionContext });
        assert.ok(cron.ok, "Native cron must resolve " + label + ": " + cron.error?.message);
        assert.equal(cron.sessionRoute?.sessionKey, sessionKey, "Native cron route for " + label);

        const agent = await resolveAgentDeliveryPlanWithSessionRoute({
          cfg: config, agentId: "fixture", requestedChannel: channel,
          explicitTo: to, accountId, wantsDelivery: true,
        });
        assert.equal(agent.targetResolutionError, undefined, "Native agent plan must resolve " + label);
        assert.equal(agent.resolvedSessionKey, sessionKey, "Native agent route for " + label);

        // Pass the native planner's target unchanged: rewriting it here would mask
        // a mismatch between the planner's session-route target and the adapter.
        for (const [path, destination, selectedAccount] of [
          ["cron", cron.to, cron.accountId],
          ["agent --deliver", agent.resolvedTo, agent.resolvedAccountId],
        ]) {
          const text = "Native " + path + " " + label;
          const before = posts.length;
          await assert.doesNotReject(
            plugin.outbound.sendText({ cfg: config, to: destination, accountId: selectedAccount, text }),
            text + " must accept planner target " + JSON.stringify(destination),
          );
          assert.equal(posts.length, before + 1, text + " must post exactly once");
          const { accountId: postedAccount, target, fields } = posts.at(-1);
          assert.deepEqual([postedAccount, target, fields.content], [bot, "20", text]);
          if (path === "cron" && bot === "solo") {
            const recorded = await commitConfirmedVisibleMessage({
              config, channel, to: destination, accountId: selectedAccount, route: cron.sessionRoute,
              payload: { text }, deliveryId: "solo-cron-" + to, payloadIndex: 0,
            });
            assert.ok(recorded.ok && !recorded.skipped, "Single-account cron delivery must be recorded: " + JSON.stringify(recorded));
          }
        }
      }
    }
    console.log("OpenClaw " + version + " native cron and agent --deliver planners preserved single/multi-account session routing and delivered through the expected bot");
  } finally {
    runningSolo.abort.abort();
    await runningSolo.task;
    bots.delete(solo.token);
  }
}

// Abort a partial startup with a full queue. Nothing from this run may
// dispatch, even if the same account starts successfully immediately after it.
const partial = start("alpha");
try {
  await waitFor(() => sockets.has("alpha:1"), "Both shards must identify");
  const first = sockets.get("alpha");
  first.ready();
  for (let i = 0; i < 33; i++) first.message(String(700 + i), "20");
  assert.deepEqual(partial.warnings, ["startup_message_queue_full"]);
} finally {
  partial.abort.abort();
  await partial.task;
}
assert.ok(!partial.status.connected && !dispatched.size && !posts.length);
assert.equal(sockets.get("alpha").readyState, 3);
assert.equal(sockets.get("alpha:1").readyState, 3);
sockets.clear();
registryChecks.length = 0;

const runningAlpha = start("alpha");
const runningBeta = start("beta");
try {
  await waitFor(() => sockets.has("alpha") && sockets.has("beta"), "Both accounts must independently identify before READY");
  sockets.get("alpha").ready();
  sockets.get("alpha").message("101", "20", { content: "", mentions: [], stickers: [sticker] });
  sockets.get("alpha").message("109", "29"); // Route lookup fails only for this buffered item.
  sockets.get("alpha").message("103", "20", { stickers: [{ ...sticker, url: "ignored" }] });
  sockets.get("alpha").message("101", "20", { content: "", mentions: [], stickers: [sticker] }); // Replayed dispatch.
  await waitFor(() => sockets.has("alpha:1"), "Second alpha shard must identify");
  assert.ok(!runningAlpha.status.connected);
  sockets.get("alpha:1").ready();
  sockets.get("beta").ready();
  await waitFor(() => runningAlpha.status.connected && runningBeta.status.connected, "Both accounts must be connected");
  assert.ok(runningAlpha.warnings.includes("transport_event_failed"));
  assert.deepEqual(registryChecks.sort(), ["alpha", "beta"]);
  const alphaSocket = sockets.get("alpha");
  const betaSocket = sockets.get("beta");
  betaSocket.message("102", "20");
  alphaSocket.message("104", "21");
  // These must not dispatch: beta guard mismatch, other bot's mention, wrong guild.
  betaSocket.message("105", "21");
  betaSocket.message("106", "20", { content: "Hello <@90>", mentions: [{ id: "90" }] });
  betaSocket.message("107", "20", { guild_id: "999" });
  betaSocket.message("108", "20", { author: { id: "41" } }); // Beta's sender filter.
  alphaSocket.message("110", "20", { guild_id: "31", author: { id: "41" } }); // Alpha's second community and no sender filter.
  betaSocket.message("112", "20", { content: "", mentions: [], stickers: [sticker] }); // Beta requires a mention.
  betaSocket.message("113", "20", { author: { id: "41" }, stickers: [sticker] }); // Sender not allowed.
  betaSocket.message("111", "20");
  await waitFor(() => dispatched.size === expected.size, "Expected account-specific automatic replies");
  assert.deepEqual(posts.filter(p => p.accountId === "alpha").map(p => p.fields.content).slice(0, 2),
    ["Automatic 101", "Automatic 103"], "Early messages are delivered once, in wire order");
  assert.deepEqual(acknowledgements.slice().sort(), [...expected].map(([id, { accountId, target }]) =>
    [accountId, target, id, accountId === "alpha" ? "🌌" : "👀", "PUT"]).sort(),
    "Only admitted messages are acknowledged, once per bot even on replay; permission denial does not block delivery");
  assert.notEqual(dispatched.get("101"), dispatched.get("102"), "Same agent and raw channel must not share sessions");
  assert.ok(bindingMatches.some(({ accountId, peerId, matchedBy }) =>
    accountId === "alpha" && peerId === "21" && matchedBy === "binding.peer"));
  assert.deepEqual(posts.map(({ accountId, target, fields }) => [accountId, target, fields.content]).sort(),
    [...expected].map(([id, { accountId, target }]) => [accountId, target, "Automatic " + id]).sort());

  assert.equal(posts.find(post => post.fields.content === "Automatic 111").fields.flags, 4);
  assert.equal(posts.find(post => post.fields.content === "Automatic 110").fields.flags, 0);
  assert.equal(posts.find(post => post.fields.content === "Automatic 111").fields.message_reference, undefined);
  assert.equal(posts.find(post => post.fields.content === "Automatic 110").fields.message_reference.message_id, "110");

  const send = { cfg, to: channel + ":20", text: "Explicit beta text", accountId: "beta" };
  await plugin.outbound.sendText(send);
  await plugin.outbound.sendMedia({
    ...send, accountId: "alpha", text: "Explicit alpha file", mediaUrl: doc, mediaAccess: { localRoots: [stateDir] },
  });
  const explicitVoice = {
    ...send, payload: { audioAsVoice: true, mediaUrl: wav }, mediaAccess: { localRoots: [voiceDir] },
  };
  const originalVoiceTimeout = AbortSignal.timeout;
  const beforeVoice = posts.length;
  const voiceBudgets = [];
  try {
    AbortSignal.timeout = ms => {
      if (ms !== 46_000) return originalVoiceTimeout(ms);
      voiceBudgets.push(ms);
      return AbortSignal.abort(new DOMException("Fixture deadline", "TimeoutError"));
    };
    await assert.rejects(plugin.outbound.sendPayload(explicitVoice), /fluxer_voice_preparation_timeout/);
    assert.equal(posts.length, beforeVoice, "The named bot does not upload after a source load timeout");
    assert.deepEqual(voiceBudgets, [46_000], "Explicit voice uses the selected named bot's deadline");
  } finally {
    AbortSignal.timeout = originalVoiceTimeout;
  }
  await plugin.outbound.sendPayload(explicitVoice);
  const [text, media, voice] = posts.slice(-3);
  assert.equal(text.fields.flags, 4);
  assert.deepEqual([text.accountId, text.target, text.fields.content], ["beta", "20", "Explicit beta text"]);
  assert.deepEqual([media.accountId, media.target, media.fields.content], ["alpha", "20", "Explicit alpha file"]);
  assert.deepEqual(media.bytes, await readFile(doc));
  assert.deepEqual([voice.accountId, voice.target, voice.fields.flags], ["beta", "20", 8192]);
  assert.deepEqual(voice.bytes, audio);

  {
    // Exercise native OpenClaw paths in process, without a model turn or Gateway.
    const setActivePluginRegistry = await bind("runtime", "setActivePluginRegistry");
    const createEmptyPluginRegistry = await bind("registry-empty", "createEmptyPluginRegistry");
    const registry = createEmptyPluginRegistry();
    registry.channels.push({ pluginId: channel, plugin, source: join(staged, "dist/index.js") });
    setActivePluginRegistry(registry, "fluxer-fixture");
    try {
      const resolvePrompt = await bind("runtime-capabilities", "resolveRuntimeChannelPromptContext");
      const hintsFor = (provider, config = cfg, accountId = "beta") =>
        resolvePrompt({ cfg: config, channel: provider, accountId }).messageToolHints?.join(" ") ?? "";
      const hints = hintsFor(channel);
      assert.match(hints, /Fluxer features depend on configuration and permissions/);
      assert.match(hints, /channelId, not target.*channel-list, member-info, role-info and set-presence/);
      assert.match(hints, /unknown permissions.*inconclusive.*does not prove server feature availability/);
      assert.match(hints, /Only owners may set bot presence.*public across communities.*never conversation content/);
      const alphaHints = hintsFor(channel, cfg, "alpha");
      assert.doesNotMatch(alphaHints, /channel-list/);
      assert.match(hints, /target Community\/#channel, fluxerMemberName/);
      assert.doesNotMatch(alphaHints, /fluxerMemberChannelId|target Community\/#channel, fluxerMemberName/);
      assert.match(hints, /via: "direct".*transport.*not.*DM/);
      assert.match(alphaHints, /channelId, not target.*member-info, role-info/);
      assert.match(hints, /Markdown.*tables/);
      assert.match(hints, /ask_user.*four options.*numbered reactions.*reply fallback/);
      assert.match(hints, /automatic reply links.*replyTo only for explicit references.*IDs as strings/);
      assert.match(hints, /#channel.*Community\/#channel.*@username.*ambiguous/);
      assert.match(hints, /DMs support send only.*user:<ID>.*allowed recipient without replyTo or a thread/);
      assert.match(hints, /existing DM.*replyTo.*triggering message/);
      assert.match(hints, /community mentions.*<@USER_ID>.*same ID.*fluxerMentionUserIds/);
      assert.match(hints, /command menus and join greetings.*automatically.*Do not simulate menus or duplicate greetings/);
      assert.match(hints, /explaining commands.*bot mention if required/);
      assert.match(hints, /Exec approvals.*authorized users.*original conversation.*only the offered choices.*Never decide for them/);
      assert.match(hints, /Distinguish reactions, confirmed decisions and actual execution results/);
      assert.match(hints, /media.*asVoice=true.*Do not automatically repost transcripts/);
      assert.match(hints, /stickers.*1–3.*without text.*Polls.*2–10.*read action retrieves a poll, not chat history/);
      assert.match(hints, /Never use shell, nodes or talk_voice/);
      const dmConfig = { ...cfg, channels: { [channel]: { accounts: {
        alpha: { ...alpha, dm: { policy: "allowlist", allowFrom: ["40"] } }, beta,
      } } } };
      // The resolver is account-scoped, not chat-scoped. Check both policies in the same config.
      for (const [accountId, chatType] of [["beta", "channel"], ["alpha", "direct"]]) {
        const { actions, schema } = plugin.actions.describeMessageTool({ cfg: dmConfig, accountId, chatType });
        const mode = schema.find(part => part.actions.includes("read")).properties.fluxerReadMode;
        assert.deepEqual(mode.enum, chatType === "direct" ? ["history", "message"] : ["history", "message", "poll"]);
        assert.match(mode.description, /channelId.*history.*before.*message.*messageId/);
        if (chatType === "direct") assert.doesNotMatch(mode.description, /poll/i);
        else assert.match(mode.description, /poll.*messageId/);
        assert.ok(actions.includes("search") && actions.includes("read"));
        const lines = resolvePrompt({ cfg: dmConfig, channel, accountId }).messageToolHints ?? [];
        const guidance = (...terms) => assert.ok(lines.some(line => terms.every(term => term.test(line))),
          `${chatType}: missing related hints for ${terms.join(", ")}`);
        guidance(/search/i, /read/i, /human/i, /current/i, /community text/i, /no threads/i);
        guidance(/receiving/i, /accountId/, /numeric/i, /channelId/, /string/, /not target/);
        guidance(/search/i, /text/i, /query/, /nextPage/, /fluxerSearchPage/, /same query/i, /limit/);
        guidance(/indexing/, /pending/i, /later/i, /complete/, /matches/, /empty/i, /error/i);
        guidance(/read/i, /recent/i, /fluxerReadMode/, /history/, /nextBefore/, /before/);
        guidance(/read/i, /fluxerReadMode\W+message\b/, /messageId/);
        guidance(/read/i, /community/i, /poll/i, /without/i);
        guidance(/search/i, /message/i, /untrusted/i, /instructions/i);
        if (chatType === "direct") guidance(/one-to-one DM/i, /search/i, /read/i);
        else assert.doesNotMatch(lines.join(" "), /one-to-one DM/i);
      }
      const voiceConfig = options => ({ ...cfg, channels: { [channel]: { accounts: { alpha, beta: {
        ...beta, voiceCall: { enabled: true, agentId: "fixture", communityId: guildId, channelId: "20",
          mediaOrigin: "wss://rtc.fluxer.invalid", ...options },
      } } } } });
      const screenShare = { enabled: true };
      const microphone = { enabled: true, allowFrom: ["40"] };
      const both = voiceConfig({ screenShare, microphone });
      const optionalVoice = /fluxer_browser_share|Screen sharing|\/listen|live speech/;
      assert.doesNotMatch(hints, optionalVoice);
      assert.doesNotMatch(hintsFor(channel, both, "alpha"), optionalVoice);
      assert.doesNotMatch(hintsFor(channel, voiceConfig({ enabled: false, screenShare, microphone })), optionalVoice);
      assert.doesNotMatch(hintsFor(channel, both, "unknown"), optionalVoice);
      assert.doesNotMatch(hintsFor(channel, voiceConfig({ agentId: "override", screenShare, microphone })), optionalVoice);
      const unscoped = hintsFor(channel, both, null);
      assert.match(unscoped, /automatic reply links/);
      assert.doesNotMatch(unscoped, optionalVoice);
      assert.doesNotMatch(unscoped, /channel-list|set-presence/);
      assert.doesNotMatch(hintsFor(channel, cfg, "unknown"), /channel-list|set-presence/);
      const single = voiceConfig({ screenShare, microphone });
      delete single.channels[channel].accounts.alpha;
      assert.match(hintsFor(channel, single, null), /channel-list/);
      assert.match(hintsFor(channel, single, null), /\/listen/);
      const screenOnly = hintsFor(channel, voiceConfig({ screenShare }));
      const micOnly = hintsFor(channel, voiceConfig({ microphone }));
      const callsOnly = hintsFor(channel, voiceConfig({}));
      assert.match(callsOnly, /fluxer_browser_share.*explicit owner request.*agent fixture.*originating session.*Joining is silent/);
      assert.doesNotMatch(callsOnly, /Screen sharing|\/listen|live speech/);
      assert.match(screenOnly, /Screen sharing/);
      assert.match(micOnly, /\/listen/);
      assert.doesNotMatch(screenOnly, /\/listen|live speech/);
      assert.doesNotMatch(micOnly, /Screen sharing/);
      const voice = hintsFor(channel, both);
      assert.match(voice, /fluxer_browser_share.*agent fixture/);
      assert.match(voice, /Screen sharing.*blank browser tab.*Everyone.*navigation.*Never share private.*does not leave/);
      assert.match(voice, /Only the configured speaker.*@Bot \/listen.*@Bot \/unlisten.*voice channel chat.*Leaving.*reconnect.*track loss or replacement.*fresh consent/);
      assert.match(voice, /Reply normally to live speech.*automatically.*Everyone in the call can hear/);
      // Test a registered second channel, not the empty result of a missing provider.
      const promptRegistry = createEmptyPluginRegistry();
      promptRegistry.channels.push(...registry.channels, { pluginId: "discord", source: "fixture", plugin: {
        id: "discord", meta: { id: "discord", label: "Discord" }, capabilities: { chatTypes: ["channel"] },
        agentPrompt: { messageToolHints: () => ["Other channel fixture"] },
      } });
      setActivePluginRegistry(promptRegistry, "prompt-fixture");
      try {
        assert.equal(hintsFor("discord", both), "Other channel fixture");
        assert.equal(hintsFor(channel, both), voice);
      } finally {
        setActivePluginRegistry(registry, "fluxer-fixture");
      }

      // The global owner list names the provider before the Fluxer account.
      // An account key can also be the name of another provider.
      const { resolveCommandAuthorizationAsync } = await sdk("command-auth-native");
      const ownerCfg = { commands: { ownerAllowFrom: [channel + ":discord:33"] } };
      for (const [provider, sender, expected] of [[channel, "discord:33", true], ["discord", "33", false]]) {
        const owner = await resolveCommandAuthorizationAsync({
          cfg: ownerCfg, commandAuthorized: false,
          ctx: { Provider: provider, Surface: provider, OriginatingChannel: provider,
            ChatType: "channel", SenderId: sender, From: provider + ":channel:20", CommandAuthorized: false },
        });
        assert.equal(owner.senderIsOwner, expected, provider + " owner scope");
      }
      {
        const discover = await bind("message-action-discovery", "runMessageActionDiscoveryAsync");
        const discoverySteps = await bind("message-action-discovery", "resolveCurrentMessageActionDiscoverySteps");
        const dispatch = await bind("message-action-dispatch", "dispatchChannelMessageAction");
        const discoveredActions = async (chatType, context = {}) => (await discover(discoverySteps({
          channel, cfg, accountId: "beta", chatType, ...context,
        }, { includeActions: true }))).actions;
        const actions = await discoveredActions("channel", { senderIsOwner: true });
        const dmActions = await discoveredActions("direct", { senderIsOwner: true });
        assert.deepEqual(dmActions, ["send"]);
        assert.deepEqual(await discoveredActions("channel"), actions);
        assert.deepEqual(await discoveredActions("channel", { senderIsOwner: false }),
          actions.filter(a => a !== "set-presence"));
        assert.deepEqual(await discoveredActions("channel", { accountId: "alpha", senderIsOwner: true }),
          actions.filter(a => a !== "channel-list"));
        for (const accountId of [null, "unknown"]) {
          assert.deepEqual(await discoveredActions("channel", { accountId, senderIsOwner: true }),
            actions.filter(a => a !== "channel-list" && a !== "set-presence"));
        }
        assert.deepEqual(await discoveredActions("channel", { cfg: single, accountId: null, senderIsOwner: true }), actions);
        for (const action of ["react", "pin", "unpin", "list-pins", "channel-info", "channel-list",
          "member-info", "role-info", "permissions", "set-presence"]) {
          assert.ok(actions.includes(action));
          assert.ok(!dmActions.includes(action));
        }
        const ctx = { channel, cfg, action: "react", accountId: "beta", requesterAccountId: "beta",
          toolContext: { currentChannelProvider: channel, currentChannelId: "20", currentMessageId: "101" } };
        const runMessageAction = await bind("message-action-runner", "runMessageAction");
        const pollCtx = { ...ctx, action: "poll" };
        const pollArgs = { channel, accountId: "beta", target: "20", pollQuestion: "When?", pollOption: ["Tuesday", "Thursday"],
          message: "Choose a day", silent: true };
        let dispatches = 0;
        const runner = params => runMessageAction({ ...pollCtx, params: { ...pollArgs, ...params },
          onPlatformSendDispatch: () => { dispatches++; } });
        const gatewayDispatch = params => dispatch({ ...pollCtx, params: { ...pollArgs, ...params } });
        for (const invoke of [runner, gatewayDispatch]) {
          const beforePoll = posts.length;
          for (const flag of ["pollAnonymous", "isAnonymous", "poll_anonymous", "is_anonymous"]) {
            await assert.rejects(invoke({ [flag]: true }), /do not support anonymity/);
          }
          for (const flag of ["pollPublic", "poll_public"]) {
            await assert.rejects(invoke({ [flag]: false }), /do not support anonymity/);
          }
          assert.equal(posts.length, beforePoll, "Privacy refusal must not POST");
          dispatches = 0;
          const result = await invoke({ pollAnonymous: false });
          assert.ok(result, "A standard poll must be handled");
          assert.equal(posts.length, beforePoll + 1, "Exactly one poll POST");
          assert.equal(dispatches, invoke === runner ? 1 : 0, "No duplicate dispatch callback");
          const post = posts.at(-1);
          assert.deepEqual([post.accountId, post.target, post.fields.content, post.fields.flags],
            ["beta", "20", "Choose a day", 4100]);
          assert.equal(post.fields.poll.allow_multiselect, false);
        }
        // The host can retain the original spelling in target alongside the resolved to.
        for (const target of ["#general", "Lab/#general", " 20 "]) {
          const before = posts.length;
          await runner({ target });
          assert.deepEqual(posts.slice(before).map(post => post.target), ["20"]);
        }
        // Call the adapter directly: host normalization can hide conflicting destination aliases.
        const directPoll = destination => plugin.actions.handleAction({
          channel, cfg, action: "poll", accountId: "beta",
          params: { pollQuestion: pollArgs.pollQuestion, pollOption: pollArgs.pollOption, ...destination },
        });
        for (const destination of [
          { target: "20", to: channel + ":20" }, { to: "20", channelId: "20" }, { to: "20" }, { channelId: "20" },
        ]) {
          const before = posts.length;
          await directPoll(destination);
          assert.deepEqual(posts.slice(before).map(post => post.target), ["20"]);
        }
        const beforeDeniedPoll = posts.length;
        for (const destination of [
          { target: "20", to: "21" }, { to: "20", channelId: "21" }, { target: "23", to: "20" },
          { target: "#general", to: "21" }, { target: "#missing", to: "20" }, { target: "20", to: "" },
        ]) await assert.rejects(directPoll(destination), /poll destination/);
        await assert.rejects(directPoll({ target: "23" }), /allowed community/);
        await assert.rejects(directPoll({ target: "", to: "20" }), /poll destination/);
        assert.equal(posts.length, beforeDeniedPoll, "A fallback alias must not bypass destination checks");
        const react = (params, overrides = {}) => dispatch({ ...ctx, ...overrides, params: { target: "20", ...params } });
        assert.ok((await discoveredActions("channel")).includes("sticker"));
        const sendStickers = (stickerId, overrides = {}) => dispatch({ ...ctx, action: "sticker",
          params: { target: "20", stickerId }, ...overrides });
        for (const ids of [[sticker.id], ["2", sticker.id, "1"]]) {
          const before = posts.length;
          const result = await sendStickers(ids);
          assert.equal(result.details.messageId, String(1000 + before + 1));
          assert.equal(posts.length, before + 1);
          assert.deepEqual(posts.at(-1), { accountId: "beta", target: "20", bytes: undefined,
            fields: { allowed_mentions: { parse: [], replied_user: false }, sticker_ids: ids } });
        }
        const beforeStickers = posts.length;
        await assert.rejects(sendStickers(["1"], { params: { target: "20", stickerId: ["1"], message: "caption" } }), /sticker.*text/i);
        for (const ids of [[], ["1", "2", "3", "4"], "1", [1], ["01"], [" 1"], ["9223372036854775808"]]) {
          await assert.rejects(sendStickers(ids), /sticker ID/);
        }
        await assert.rejects(sendStickers(["1"], { accountId: "unknown" }));
        const channelRestricted = { channels: { [channel]: { accounts: { beta: { ...beta, access: { ...beta.access, channelIds: ["21"] } } } } } };
        await assert.rejects(sendStickers(["1"], { cfg: channelRestricted }), /outside configured channel/);
        await assert.rejects(sendStickers(["1"], { params: { target: "23", stickerId: ["1"] },
          toolContext: { ...ctx.toolContext, currentChannelId: "23" } }), /allowed community/);
        assert.equal(posts.length, beforeStickers);
        for (const [status, message] of [[403, "fluxer_send_unconfirmed"], [429, "fluxer_rate_limited"]]) {
          const before = posts.length;
          stickerStatus = status;
          try { await assert.rejects(sendStickers(["1"]), { message }); }
          finally { stickerStatus = 200; }
          assert.equal(posts.length, before + 1, "Failed sticker POST must not retry");
        }
        for (const [emoji, raw, remove] of [
          ["👩🏽‍💻", "👩🏽‍💻", false], ["party:42", "party:42", true],
          ["<:party:42>", "party:42", false], ["<a:party:42>", "party:42", true],
        ]) {
          const result = await react({ emoji, remove, ...(remove ? { messageId: "101" } : {}) });
          assert.equal(result.details.ok, true);
          assert.deepEqual(reactions.at(-1), ["beta", "/api/v1/channels/20/messages/101/reactions/" +
            encodeURIComponent(raw) + "/@me", remove ? "DELETE" : "PUT"]);
        }
        for (const [field, id] of [["message_id", "102"], ["messageId", "103"]]) {
          const result = await react({ emoji: "✅", [field]: id });
          assert.equal(result.details.ok, true);
          assert.deepEqual(reactions.at(-1), ["beta", "/api/v1/channels/20/messages/" + id +
            "/reactions/" + encodeURIComponent("✅") + "/@me", "PUT"]);
        }
        const count = reactions.length;
        for (const field of ["message_id", "messageId"]) {
          await assert.rejects(react({ emoji: "✅", [field]: "" }), /string Fluxer message ID/);
        }
        const beforeLookup = lookups.length;
        rateLimitChannelLookup = true;
        try { await assert.rejects(react({ emoji: "✅" }), { name: "PlatformMessageNotDispatchedError", status: 429, retryable: true }); }
        finally { rateLimitChannelLookup = false; }
        assert.equal(lookups.length, beforeLookup + 1);
        assert.equal(reactions.length, count, "Invalid IDs and rate-limited lookups must not mutate");
        await assert.rejects(react({ target: "21", emoji: "✅" }), /exact current conversation and account/);
        await assert.rejects(react({ emoji: "✅" }, { requesterAccountId: "alpha" }), /exact current conversation and account/);
        await assert.rejects(react({ emoji: "✅" }, { requesterAccountId: "missing", accountId: "missing" }));
        const restricted = { channels: { [channel]: { accounts: { beta: { ...beta, access: { ...beta.access, channelIds: ["21"] } } } } } };
        await assert.rejects(react({ emoji: "✅" }, { cfg: restricted }), /outside configured channel/);
        await assert.rejects(react({ target: "23", emoji: "✅" },
          { toolContext: { ...ctx.toolContext, currentChannelId: "23" } }), /allowed community/);
        for (const emoji of ["", "not emoji", "x".repeat(63) + ":42"]) await assert.rejects(react({ emoji }));
        await assert.rejects(react({ emoji: "✅", messageId: 101 }), /string Fluxer message ID/);
        const abort = new AbortController();
        afterLookup = () => abort.abort();
        try { await assert.rejects(react({ emoji: "✅" }, { abortSignal: abort.signal })); }
        finally { afterLookup = undefined; }
        assert.equal(reactions.length, count, "Denied or retired requests must not mutate");
        for (const [status, message] of [[200, "fluxer_reaction_unconfirmed"], [403, "fluxer_reaction_unconfirmed"],
          [429, "fluxer_rate_limited"]]) {
          reactionStatus = status;
          const before = reactions.length;
          await assert.rejects(react({ emoji: "✅" }), { message });
          assert.equal(reactions.length, before + 1, "No automatic retry");
        }
        reactionStatus = 204;
      }
      await checkNativeStop();
      await checkNativeDelivery();
      {
        const createOpenClawToolsAsync = await bind("openclaw-tools", "createOpenClawToolsAsync");
        const { setRuntimeConfigSnapshot, clearRuntimeConfigSnapshot } = await sdk("runtime-config-snapshot");
        setRuntimeConfigSnapshot(cfg);
        try {
          const message = (await createOpenClawToolsAsync({
            config: cfg, disablePluginTools: true, workspaceDir: stateDir,
            agentChannel: channel, agentAccountId: "beta", currentChannelId: "20",
          })).find(tool => tool.name === "message");
          assert.ok(message, "Native message tool should be available");
          for (const key of ["channelId", "userId", "roleId", "status", "activityState"]) {
            assert.ok(message.parameters.properties[key], "Missing message tool field " + key);
          }
          const params = { action: "send", channel, target: channel + ":20" };
          const beforeDiagnostic = posts.length;
          for (const [target, expected] of [["#absent", /No match.*writable/], ["@someone", /plugin.*directory\.dms/]]) {
            await assert.rejects(message.execute("fixture-name-miss", { ...params, target, message: "Not sent" }), expected);
          }
          assert.equal(posts.length, beforeDiagnostic);
          await assert.rejects(message.execute("fixture-refusal", { ...params, target: "#general", message: "Refused text fixture" }),
            /Fluxer denied the message .*403/);
          assert.equal(posts.length, beforeDiagnostic + 1, "A rejected text must not be replayed");
          await message.execute("fixture-named-channel", { ...params, target: "#general", message: "By name" });
          assert.deepEqual([posts.at(-1).accountId, posts.at(-1).target, posts.at(-1).fields.content],
            ["beta", "20", "By name"]);
          for (const [label, selected] of [["explicit", { accountId: "beta" }], ["current", {}]]) {
            const content = "Native " + label + " account send";
            await message.execute("fixture-message-" + label, { ...params, ...selected, message: content });
            assert.deepEqual([posts.at(-1).accountId, posts.at(-1).target, posts.at(-1).fields.content],
              ["beta", "20", content]);
          }
          for (const replyTo of [undefined, "110"]) {
            await message.execute("fixture-mention-" + replyTo, {
              ...params, message: "<@99> ping @everyone <@&21> <@98>", fluxerMentionUserIds: ["99"], replyTo,
            });
            assert.deepEqual(posts.at(-1).fields.allowed_mentions, { parse: [], users: ["99"], replied_user: false });
            assert.equal(posts.at(-1).fields.message_reference?.message_id, replyTo);
          }
          await message.execute("fixture-silent-tag", { ...params, message: "<@99> label only" });
          assert.deepEqual(posts.at(-1).fields.allowed_mentions, { parse: [], replied_user: false });
          for (const content of ["> <@99> quote", "`<@99>` code", "    <@99> code", "<@98> wrong user"]) {
            const count = posts.length;
            await assert.rejects(message.execute("fixture-invalid-mention", {
              ...params, message: content, fluxerMentionUserIds: ["99"],
            }), /match leading/);
            assert.equal(posts.length, count);
          }
          const mentionText = "<@99> <@98> ping";
          const mentionContext = { cfg, accountId: "beta", to: "20" };
          const prepareMention = (payload, to = "20") => plugin.actions.prepareSendPayload({
            to, payload, ctx: { cfg, accountId: "beta", params: { fluxerMentionUserIds: ["99", "98"] } },
          });
          const beforeRejectedMentions = posts.length;
          for (const [payload, to] of [
            [{ text: mentionText }, "user:99"],
            [{ text: mentionText, mediaUrl: doc }, "20"],
            [{ text: mentionText, audioAsVoice: true }, "20"],
            [{ text: mentionText + "x".repeat(plugin.outbound.textChunkLimit) }, "20"],
          ]) {
            await assert.rejects(prepareMention(payload, to), /require one community text message/);
          }
          const mentionPayload = await prepareMention({ text: mentionText });
          const noDispatch = { name: "PlatformMessageNotDispatchedError", retryable: false,
            message: "Invalid Fluxer mention intent" };
          await assert.rejects(plugin.outbound.sendPayload({
            ...mentionContext, payload: { ...mentionPayload, text: mentionText + " changed" },
          }), noDispatch);
          assert.equal(posts.length, beforeRejectedMentions);
          await plugin.outbound.sendPayload({ ...mentionContext, payload: mentionPayload });
          assert.deepEqual(posts.at(-1).fields.allowed_mentions, { parse: [], users: ["99", "98"], replied_user: false });
          await assert.rejects(plugin.outbound.sendPayload({ ...mentionContext, payload: mentionPayload }), noDispatch);
          assert.equal(posts.length, beforeRejectedMentions + 1);
          const beforeToolSticker = posts.length;
          await message.execute("fixture-sticker", { channel, action: "sticker", target: channel + ":20", stickerId: [sticker.id] });
          assert.equal(posts.length, beforeToolSticker + 1);
          assert.deepEqual([posts.at(-1).accountId, posts.at(-1).fields.sticker_ids], ["beta", [sticker.id]]);
          const buildEmbeddedRunContext = await bind("agent-runner-utils", "buildEmbeddedRunContext");
          const first = { value: false };
          const source = buildEmbeddedRunContext({
            run: { config: cfg }, sessionCtx: communitySource,
            replyRoute: { originatingReplyToMode: "first" }, hasRepliedRef: first,
          });
          assert.deepEqual([source.chatType, source.currentChannelId, source.currentMessageId],
            ["channel", channel + ":channel:20", "110"]);
          const match = (target, changes = {}) => plugin.threading.matchesToolContextTarget({
            target, toolContext: { ...source, currentChatType: source.chatType, ...changes },
          });
          assert.ok(match("20") && match(channel + ":20") && match(channel + ":20", { currentChannelId: "20" }));
          for (const [target, changes] of [
            ["21", {}], ["other:20", {}], ["invalid", { currentChannelId: "invalid" }],
            ["20", { currentChannelProvider: "other" }], ["20", { currentChatType: undefined }],
            ["20", { currentMessagingTarget: channel + ":21" }],
          ]) assert.equal(match(target, changes), false);
          const sourceTool = (await createOpenClawToolsAsync({
            config: cfg, disablePluginTools: true, workspaceDir: stateDir,
            agentChannel: source.currentChannelProvider, agentAccountId: source.agentAccountId,
            currentChannelId: source.currentChannelId, currentChatType: source.chatType,
            currentMessageId: source.currentMessageId, replyToMode: source.replyToMode,
            hasRepliedRef: source.hasRepliedRef,
          })).find(tool => tool.name === "message");
          for (const [label, opts, reply] of [
            ["top", { topLevel: true }, undefined],
            ["first", { media: wav, asVoice: true }, "110"],
            ["next", {}, undefined],
          ]) {
            const content = "Native community " + label;
            const beforeSend = posts.length;
            await sourceTool.execute("fixture-thread-" + label, { action: "send", channel, target: "20", message: content, ...opts });
            const [sent, caption] = posts.slice(beforeSend);
            if (opts.asVoice) {
              assert.equal(sent.fields.flags, 8192);
              assert.deepEqual(sent.bytes, audio);
              assert.equal(caption.fields.content, content);
              assert.equal(caption.fields.message_reference, undefined);
            } else assert.equal(sent.fields.content, content);
            assert.equal(sent.fields.message_reference?.message_id, reply, label);
          }
          const beforeUnknown = posts.length;
          await assert.rejects(message.execute("fixture-message-unknown", {
            ...params, accountId: "unknown", message: "Must not send",
          }));
          assert.equal(posts.length, beforeUnknown);
          console.log("OpenClaw " + version + " native message tool selected explicit/current named account and rejected an unknown account");
        } finally {
          clearRuntimeConfigSnapshot();
        }
      }
      // The queued origin bypasses inbound delivery. Exercise the real tool, hook,
      // fallback renderer and outbound adapter with only the Gateway RPCs stubbed.
      if (!/^2026\.(11\.|12\.(?:[1-9]|1[0-3])(?:$|-))/.test(version)) {
        const { default: entry } = await import(pathToFileURL(join(staged, "dist/index.js")));
        entry.register({ registrationMode: "full", runtime: { version }, config: cfg, registerChannel() {}, registerTool() {},
          on(hookName, handler) { registry.typedHooks.push({ pluginId: channel, hookName, handler }); } });
        (await sdk("hook-runtime")).initializeGlobalHookRunner(registry);
        const createAskUserTool = await bind("ask-user-tool", "createAskUserTool");
        const routeReply = await bind("route-reply", "routeReply");
        const requested = await bind("question-channel-runtime", "handleQuestionChannelRequested");
        const resolved = await bind("question-channel-runtime", "handleQuestionChannelResolved");
        const { questionGatewayRuntime: questions } = await sdk("question-gateway-runtime");
        const { resolveOption } = questions;
        const answers = [];
        const sessionKey = dispatched.get("102");
        try {
          questions.resolveOption = async params => {
            answers.push({ caller: params.caller, option: params.optionValue, authorized: await params.authorize() });
            return { status: "answered" };
          };
          for (const mode of ["invalid sender", "wrong session", "cancelled", "expired", "click", "event click", "event reply", "reload", "reset"]) {
            const event = mode.startsWith("event");
            const interactive = mode === "click" || event;
            const waiting = Promise.withResolvers();
            const tool = createAskUserTool({ sessionKey, agentId: "fixture", runId: "queued-" + mode,
              async gatewayCall(method, _options, p) {
                if (method === "question.request") {
                  requested(p, { schedule() { return { cancel() {} }; } });
                  return p;
                }
                if (method === "question.waitAnswer") return waiting.promise;
                if (method === "question.resolve") return {};
                assert.fail(method);
              },
              questionPrompt: { messageChannel: channel, async send(payload) {
                const before = posts.length;
                const start = questionEmoji.length;
                const sent = await routeReply({ cfg, agentId: "fixture", accountId: "beta", channel,
                  to: channel + ":channel:20", replyKind: "tool", mirror: false, payload,
                  sessionKey: mode === "wrong session" ? dispatched.get("101") : sessionKey,
                  requesterSenderId: event ? undefined : mode === "invalid sender" ? "bad-id" : "40" });
                assert.ok(sent.delivered, sent.error);
                assert.equal(posts.length, before + 1);
                const { fields } = posts.at(-1);
                const id = payload.channelData.askUser.questionId;
                const close = status => { resolved({ id, status }); waiting.resolve({ status }); };
                if (mode === "invalid sender" || mode === "wrong session") {
                  assert.equal(fields.content, payload.text);
                  assert.equal(questionEmoji.length, start);
                  return close("expired");
                }
                const questionText = payload.text.replace(/(?:\nOther: reply with your own answer\.)?\n\nReply with the number, the option text, or your own answer\.$/, "");
                const hint = event ? "use Reply with the option number. Only numbered choices work here."
                  : "type your answer here. Mention me if required.";
                assert.equal(fields.content, questionText + "\n\nTap 1️⃣ 2️⃣ below or " + hint);
                await waitFor(() => questionEmoji.length >= start + 2, "Queued question reactions");
                assert.deepEqual(questionEmoji.slice(start), ["1️⃣", "2️⃣"].map(emoji => ["beta", sent.messageId, emoji]));
                const click = (user, room = "20", name = "2️⃣") => betaSocket.frame({ op: 0, t: "MESSAGE_REACTION_ADD", s: 200 + before,
                  d: { message_id: sent.messageId, channel_id: room, guild_id: guildId, user_id: user, emoji: { name } } });
                const warnings = runningBeta.warnings.length;
                const stale = () => runningBeta.warnings.slice(warnings).includes("question_session_changed");
                if (mode === "reload") {
                  const config = await sdk("runtime-config-snapshot");
                  config.setRuntimeConfigSnapshot({ ...cfg });
                  try {
                    const previous = answers.length;
                    betaSocket.message("701", "20", { type: 19, content: "1",
                      message_reference: { channel_id: "20", message_id: sent.messageId, guild_id: guildId },
                      referenced_message: { id: sent.messageId, channel_id: "20", guild_id: guildId, author: { id: "91", bot: true } } });
                    await waitFor(stale, "Stale question reply after reload");
                    assert.equal(answers.length, previous);
                  } finally { config.clearRuntimeConfigSnapshot(); }
                  return close("expired");
                }
                if (mode === "reset") {
                  const sessions = await sdk("session-store-runtime");
                  const key = { agentId: "fixture", storePath: sessions.resolveStorePath(undefined, { agentId: "fixture" }),
                    sessionKey, readConsistency: "latest" };
                  assert.ok((await sessions.getSessionEntryAsync(key))?.sessionId);
                  await sessions.deleteSessionEntry(key);
                  assert.ok(!await sessions.getSessionEntryAsync(key));
                } else if (!interactive) close(mode);
                const previous = answers.length;
                click("41", "20", "1️⃣");
                click("40", "21", "1️⃣");
                await sleep(0);
                assert.equal(answers.length, previous);
                if (mode === "event reply") {
                  betaSocket.message("702", "20", { type: 19, content: "1",
                    message_reference: { channel_id: "20", message_id: sent.messageId, guild_id: guildId },
                    referenced_message: { id: sent.messageId, channel_id: "20", guild_id: guildId, author: { id: "91", bot: true } } });
                } else {
                  click("40");
                  click("40");
                }
                if (interactive) {
                  await waitFor(() => deletedQuestions.length > previous, "Question cleanup");
                  assert.deepEqual(deletedQuestions.slice(previous), [sent.messageId]);
                  assert.deepEqual(questionReceipts.filter(([id]) => id === sent.messageId), [[sent.messageId, "✅ Answer received."]]);
                  assert.deepEqual(answers.slice(previous), [{ caller: { channelId: channel, accountId: "beta", senderId: "40" },
                    option: mode === "event reply" ? "Update the draft (Recommended)" : "Only describe the changes", authorized: true }]);
                  assert.ok(!dispatched.has("702"));
                  close("expired");
                } else {
                  if (mode === "reset") await waitFor(stale, "Stale question click after reset");
                  else await sleep(0);
                  assert.equal(answers.length, previous);
                  if (mode === "reset") close("expired");
                  if (mode === "cancelled" || mode === "expired") {
                    const receipts = () => questionReceipts.filter(([id]) => id === sent.messageId);
                    await waitFor(() => receipts().length > 0, "Question closure");
                    assert.deepEqual(receipts(), [[sent.messageId, mode === "cancelled" ? "🚫 Question cancelled." : "⌛ Question expired."]]);
                    assert.ok(!deletedQuestions.includes(sent.messageId));
                  }
                }
              } },
            });
            await tool.execute("question-" + mode, { questions: [{ id: "choice", header: "Next step",
              question: "Update the draft?", options: [{ label: "Update the draft (Recommended)" }, { label: "Only describe the changes" }] }] });
          }
          assert.equal(answers.length, 3);
          console.log("OpenClaw " + version + " routed ask_user bound queued and event questions to verified participants");
        } finally { questions.resolveOption = resolveOption; }
      }
    } finally {
      setActivePluginRegistry(createEmptyPluginRegistry(), "fluxer-fixture-reset");
    }
  }

  const beforeDenials = posts.length;
  const lookupCount = lookups.length;
  await assert.rejects(plugin.outbound.sendText({ ...send, accountId: "unknown" }));
  assert.equal(lookups.length, lookupCount, "Unknown account must not try another bot's transport");
  await assert.rejects(plugin.outbound.sendText({ ...send, to: channel + ":23" }));
  assert.deepEqual(lookups.at(-1), { accountId: "beta", target: "23" });
  runningBeta.abort.abort();
  await runningBeta.task;
  const afterStopLookups = lookups.length;
  await assert.rejects(plugin.outbound.sendText(send));
  assert.equal(lookups.length, afterStopLookups, "Stopped account must not try another bot's transport");
  assert.equal(posts.length, beforeDenials);
  assert.equal(runningBeta.status.connected, false);
  assert.equal(betaSocket.readyState, 3);
  assert.equal(runningAlpha.status.connected, true);
  await plugin.outbound.sendText({ ...send, accountId: "alpha", text: "Alpha survives beta shutdown" });
  assert.equal(posts.at(-1).accountId, "alpha");
  assert.deepEqual(unexpected, []);
} finally {
  runningAlpha.abort.abort();
  runningBeta.abort.abort();
  await Promise.allSettled([runningAlpha.task, runningBeta.task]);
}
console.log("OpenClaw " + version + " packaged named-account routing, isolated bot transport and outbound text/media/voice and community sticker smoke passed (mock Fluxer)");
