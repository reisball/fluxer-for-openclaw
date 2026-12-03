// Exercise the packaged plugin, native host message tool and real ingress,
// queue and direct adapter. Every Fluxer request is handled by the local fixture.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const [staged, stateDir] = process.argv.slice(2);
process.env.OPENCLAW_STATE_DIR = stateDir;
process.env.OPENCLAW_CONFIG_PATH = join(stateDir, "openclaw.json");
const sdkPath = join(staged, "node_modules/openclaw");
const hostModule = name => import(pathToFileURL(join(sdkPath, "dist", name)));
const sdk = name => hostModule("plugin-sdk/" + name + ".js");
const { version } = JSON.parse(await readFile(join(sdkPath, "package.json"), "utf8"));
const native = {
  "2026.11.12": {
    registry: "runtime-Bt3Mq61b.mjs", empty: "registry-empty-DczuQDzf.mjs",
    runner: "message-action-runner-CvbfJ67B.mjs", tools: "openclaw-tools-CWxeo_zi.mjs",
    turn: "message-action-turn-capability-BVGooYl8.mjs", mint: "r", revoke: "l",
    route: "agent-runner-utils-BZQEQOYI.mjs",
  },
  "2026.12.1": {
    registry: "runtime-Bp-aPyRe.mjs", empty: "registry-empty-BemZ6KCg.mjs",
    runner: "message-action-runner-BGitXzOe.mjs", tools: "openclaw-tools-D9no2XGP.mjs",
    turn: "message-action-turn-capability-Dw-84tos.mjs", mint: "i", revoke: "u",
    route: "agent-runner-utils-Bul36HgK.mjs",
  },
}[version];
assert.ok(native, "Update native smoke bindings for " + version);
// Only this test fixture imports private exact-version native host entry points.
const { C: setActivePluginRegistry } = await hostModule(native.registry);
const { t: createEmptyPluginRegistry } = await hostModule(native.empty);
const { n: runMessageAction } = await hostModule(native.runner);
const { t: createOpenClawTools } = await hostModule(native.tools);
const { [native.mint]: mint, [native.revoke]: revoke } = await hostModule(native.turn);
const { a: buildThreadingToolContext } = await hostModule(native.route);
const { buildChannelInboundEventContext, dispatchChannelInboundTurn } = await sdk("channel-inbound");
const { resolveStableChannelMessageIngress } = await sdk("channel-ingress-runtime");
const { resolveAgentRoute } = await sdk("routing");
const { chunkText } = await sdk("reply-runtime");
const { setRuntimeConfigSnapshot, clearRuntimeConfigSnapshot } = await sdk("runtime-config-snapshot");
const { plugin } = await import(pathToFileURL(join(staged, "dist/index.js")));

const channel = plugin.id;
const origin = "https://dm.fluxer.invalid";
const gateway = "wss://dm.fluxer.invalid/ws";
const alpha = { enabled: true, origin, token: "fixture-alpha", dmPolicy: "allowlist", allowFrom: ["40"],
  // Deliberately excludes all DM targets.
  channels: { "20": {} }, replyToMode: "off",
};
const beta = { enabled: true, origin, token: "fixture-beta", dmPolicy: "allowlist", allowFrom: ["40"] };
const cfg = {
  channels: { [channel]: { accounts: { alpha, beta } } },
  agents: { list: [{ id: "fixture", default: true, workspace: stateDir }] },
  bindings: ["alpha", "beta"].map(accountId => ({ agentId: "fixture", match: { channel, accountId } })),
  session: { dmScope: "main" },
  logging: { file: join(stateDir, "fixture.log") },
};
await mkdir(stateDir, { recursive: true, mode: 0o700 });
await writeFile(process.env.OPENCLAW_CONFIG_PATH, JSON.stringify(cfg));

const sockets = new Map();
const posts = [];
const lookups = [];
const unexpected = [];
let dmChannel = { id: "22", type: 1, recipients: [{ id: "40" }] };
globalThis.WebSocket = class extends EventEmitter {
  readyState = 1;
  constructor(url) {
    super();
    assert.equal(url, gateway + "?v=1&encoding=json");
    queueMicrotask(() => this.frame({ op: 10, d: { heartbeat_interval: 60_000 } }));
  }
  frame(frame) { this.emit("message", JSON.stringify(frame)); }
  send(data) {
    const frame = JSON.parse(data);
    if (frame.op === 1) return this.frame({ op: 11 });
    assert.equal(frame.op, 2);
    assert.ok([alpha.token, beta.token].includes(frame.d.token));
    const accountId = frame.d.token === alpha.token ? "alpha" : "beta";
    sockets.set(accountId, this);
    queueMicrotask(() => this.frame({ op: 0, t: "READY", d: {
      user: { id: accountId === "alpha" ? "90" : "91", bot: true },
      session_id: "fixture-" + accountId, guilds: [],
    } }));
  }
  message(id, channelType, sender = "40") {
    this.frame({ op: 0, t: "MESSAGE_CREATE", s: Number(id), d: {
      id, channel_type: channelType, channel_id: "22", author: { id: sender },
      type: 0, content: "Hello in DM", mentions: [],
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
  const authorization = new Headers(init.headers).get("Authorization");
  if (pathname === "/.well-known/fluxer") {
    assert.equal(authorization, null);
    return Response.json({ endpoints: { api_public: origin + "/api", gateway } });
  }
  assert.ok(["Bot " + alpha.token, "Bot " + beta.token].includes(authorization));
  const accountId = authorization === "Bot " + alpha.token ? "alpha" : "beta";
  if (pathname === "/api/v1/gateway/bot") return Response.json({ url: gateway, shards: 1 });
  const match = /^\/api\/v1\/channels\/(20|22|23)(?:\/(messages|typing))?$/.exec(pathname);
  if (!match) {
    unexpected.push(pathname);
    assert.fail("Unexpected fixture API request");
  }
  const [, target, operation] = match;
  if (init.method === "GET" && !operation) {
    lookups.push({ accountId, target });
    return Response.json(target === "22" ? dmChannel : { id: target, type: target === "23" ? 3 : 0, guild_id: "30" });
  }
  assert.equal(init.method, "POST");
  if (operation === "typing") return new Response(null, { status: 204 });
  assert.equal(operation, "messages");
  const form = init.body instanceof FormData ? init.body : init.body instanceof ReadableStream
    ? await new Response(init.body, { headers: init.headers }).formData() : undefined;
  const fields = JSON.parse(form ? form.get("payload_json") : init.body);
  const file = form?.get("files[0]");
  posts.push({ accountId, target, fields, bytes: file ? Buffer.from(await file.arrayBuffer()) : undefined });
  return Response.json({ id: String(1000 + posts.length), channel_id: target });
};
globalThis.fetch.mock = {};

const fixtureFile = join(stateDir, "example.txt");
await writeFile(fixtureFile, "fixture bytes\n");
const failures = [];
let done = false;
let replay;
let outsideTurn;
const observed = [];
const nativePlugin = {
  ...plugin,
  actions: {
    ...plugin.actions,
    async prepareSendPayload(input) {
      const prepared = await plugin.actions.prepareSendPayload(input);
      if (prepared) observed.push(input.ctx);
      return prepared;
    },
  },
  outbound: {
    ...plugin.outbound,
    sendPayload(ctx) {
      if (ctx.payload?.channelData?.fluxerCurrentDmReply) replay = ctx;
      return plugin.outbound.sendPayload(ctx);
    },
  },
};

const registry = createEmptyPluginRegistry();
registry.channels.push({ pluginId: channel, plugin: nativePlugin, source: join(staged, "dist/index.js") });
setActivePluginRegistry(registry, "fluxer-dm-fixture");
setRuntimeConfigSnapshot(cfg);
const controllers = [];
function start(accountId) {
  const abort = new AbortController();
  controllers.push(abort);
  let status = { accountId };
  const task = plugin.gateway.startAccount({
    cfg, accountId, account: plugin.config.resolveAccount(cfg, accountId), abortSignal: abort.signal,
    getStatus: () => status, setStatus: value => { status = value; },
    channelRuntime: {
      routing: { resolveAgentRoute }, text: { chunkText },
      inbound: {
        ingress: { resolveStable: resolveStableChannelMessageIngress },
        buildContext: buildChannelInboundEventContext,
        async dispatch(input) {
          try {
            assert.equal(input.ctxPayload.MessageSid, "101", "only the admitted direct event may dispatch");
            return await dispatchChannelInboundTurn({
              ...input,
              dispatchReplyFromConfig: async ({ dispatcher }) => {
                await checkDm(input);
                const queuedFinal = dispatcher.sendFinalReply({ text: "Automatic DM reply" });
                return { queuedFinal, counts: dispatcher.getQueuedCounts() };
              },
            });
          } catch (error) {
            failures.push(error);
            throw error;
          } finally {
            done = true;
          }
        },
      },
    },
  });
  task.catch(error => failures.push(error));
  return { task, abort, connected: () => status.connected };
}

function postsSince(count) {
  return posts.slice(count).map(p => [p.accountId, p.target, p.fields.content, p.fields.message_reference?.message_id]);
}
async function checkDm(input) {
  const p = input.ctxPayload;
  assert.equal(p.ChatType, "direct");
  assert.equal(p.NativeChannelId, "22");
  assert.equal(p.AccountId, "alpha");
  assert.equal(p.SenderId, "40");
  assert.equal(p.SessionKey, "agent:fixture:" + channel + ":alpha:direct:40");
  const toolContext = { ...buildThreadingToolContext({ config: cfg, sessionCtx: p }), currentChatType: p.ChatType };
  assert.equal(toolContext.currentMessageId, p.MessageSid);
  assert.equal(toolContext.currentChannelProvider, channel);
  const runId = "fixture-dm-run";
  const sessionId = "session-fixture-dm";
  const source = { agentId: "fixture", sessionId, sessionKey: p.SessionKey, runId,
    requesterAccountId: p.AccountId, requesterSenderId: p.SenderId, toolContext };
  const token = mint(source);
  const send = { action: "send", channel, target: channel + ":22" };
  const message = createOpenClawTools({
    config: cfg, disablePluginTools: true, workspaceDir: stateDir, runId, sessionId,
    agentSessionKey: p.SessionKey, runSessionKey: p.SessionKey, requesterAgentIdOverride: "fixture",
    agentChannel: channel, agentAccountId: p.AccountId, agentTo: p.OriginatingTo,
    currentChannelId: toolContext.currentChannelId, currentMessageId: toolContext.currentMessageId,
    currentChatType: p.ChatType, requesterSenderId: p.SenderId, messageActionTurnCapability: token,
  }).find(tool => tool.name === "message");
  assert.ok(message, "native message tool is available");
  function nativeSend(params = {}, options = {}) {
    return runMessageAction({ cfg, ...source, actionOrigin: "message-tool", action: "send",
      params: { ...send, message: "Must not send", ...params }, defaultAccountId: "alpha", ...options,
    });
  }
  outsideTurn = nativeSend;

  try {
    let count = posts.length;
    const nativeText = await message.execute("fixture-message-dm-text", { ...send, message: "Tool DM reply", replyTo: "101" });
    assert.deepEqual(postsSince(count), [["alpha", "22", "Tool DM reply", "101"]]);
    assert.ok(!JSON.stringify(nativeText).includes("fluxerCurrentDmReply"), "never expose the capability key to the model");
    assert.ok(!JSON.stringify(nativeText).includes(replay.payload.channelData.fluxerCurrentDmReply),
      "never expose the capability value to the model");
    const dmRoute = await plugin.messaging.resolveOutboundSessionRoute({
      cfg, accountId: "alpha", agentId: "fixture", target: send.target,
    });
    assert.equal(dmRoute.chatType, "direct");
    assert.equal(dmRoute.sessionKey, p.SessionKey);
    assert.equal(observed[0].requesterAccountId, "alpha");
    assert.equal(observed[0].requesterSenderId, "40");

    count = posts.length;
    await message.execute("fixture-message-dm-implicit-target", { action: "send", message: "Implicit current DM" });
    assert.deepEqual(postsSince(count), [["alpha", "22", "Implicit current DM", undefined]]);

    count = posts.length;
    const longText = "abc ".repeat(600).trimEnd();
    await message.execute("fixture-message-dm-chunks", { ...send, message: longText, replyTo: "101" });
    assert.deepEqual(postsSince(count).map(p => p[3]), ["101", undefined]);
    assert.deepEqual(postsSince(count).map(p => p[2]), chunkText(longText, 1900));

    count = posts.length;
    await message.execute("fixture-message-dm-media", { ...send, message: "Tool DM attachment", filePath: fixtureFile });
    assert.deepEqual(postsSince(count), [["alpha", "22", "Tool DM attachment", undefined]]);
    assert.equal(posts.at(-1).bytes.toString(), "fixture bytes\n");
    assert.ok(replay, "native host used the real queued payload adapter");

    const queued = { ...replay, payload: JSON.parse(JSON.stringify(replay.payload)) };
    await assert.rejects(plugin.outbound.sendPayload({ ...queued, accountId: "beta" }));
    await assert.rejects(plugin.outbound.sendPayload({ ...queued, to: channel + ":23" }));
    await assert.rejects(plugin.outbound.sendPayload({ ...queued, replyToId: "102" }));

    count = posts.length;
    for (const [params, options] of [
      [{ target: channel + ":23" }, {}],
      [{ accountId: "beta" }, {}],
      [{ replyTo: "102" }, {}],
      [{}, { requesterSenderId: "alpha:41" }],
      [{}, { requesterAccountId: "beta" }],
      [{}, { toolContext: { ...toolContext, currentMessageId: "109" } }],
      [{}, { toolContext: { ...toolContext, currentChannelProvider: "discord" } }],
      [{}, { toolContext: { ...toolContext, currentChannelId: "23" } }],
      [{}, { toolContext: { ...toolContext, currentChatType: "channel" } }],
      [{}, { forceCoreDelivery: true }],
      [{}, { requireQueuePersistence: true }],
    ]) await assert.rejects(nativeSend(params, options));
    assert.deepEqual(postsSince(count), []);

    for (const wrong of [
      { id: "23", type: 1, recipients: [{ id: "40" }] },
      { id: "22", recipients: [{ id: "40" }] },
      { id: "22", type: 3, recipients: [{ id: "40" }] },
      { id: "22", type: 1, recipients: [{ id: "41" }] },
      { id: "22", type: 1, guild_id: "30", recipients: [{ id: "40" }] },
    ]) {
      const good = dmChannel;
      dmChannel = wrong;
      try { await assert.rejects(nativeSend()); } finally { dmChannel = good; }
    }

    // Revocation is read from the current host snapshot, including after the
    // SDK's dispatch hook and before the plugin starts writing to Fluxer.
    const revoked = structuredClone(cfg);
    revoked.channels[channel].accounts.alpha.allowFrom = ["41"];
    setRuntimeConfigSnapshot(revoked);
    try {
      await assert.rejects(plugin.outbound.sendPayload(queued));
    } finally {
      setRuntimeConfigSnapshot(cfg);
    }
    await assert.rejects(plugin.outbound.sendPayload({
      ...queued, onPlatformSendDispatch: async () => setRuntimeConfigSnapshot(revoked),
    }));
    setRuntimeConfigSnapshot(cfg);
    assert.deepEqual(postsSince(count), []);
  } finally {
    revoke(token);
  }
}

const alphaRun = start("alpha");
const betaRun = start("beta");
async function waitFor(predicate) {
  const until = performance.now() + 15_000;
  while (!predicate() && !failures.length && performance.now() < until) await sleep(10);
  if (failures.length) throw failures[0];
  assert.ok(predicate(), "DM fixture did not finish in time");
}
try {
  await waitFor(() => alphaRun.connected() && betaRun.connected());
  const socket = sockets.get("alpha");
  socket.message("97", 3);
  socket.message("98", 1, "41");
  socket.message("101", 1);
  await waitFor(() => done);
  assert.equal(posts.at(-1).fields.content, "Automatic DM reply");
  const count = posts.length;
  await assert.rejects(outsideTurn());
  await assert.rejects(plugin.outbound.sendText({ cfg, accountId: "alpha", to: channel + ":22", text: "Unsolicited" }));
  await assert.rejects(plugin.outbound.sendPayload({ cfg, accountId: "alpha", to: channel + ":22",
    payload: { text: "Forged", channelData: { fluxerCurrentDmReply: "fake" } } }));
  for (const target of ["22", "23"]) await assert.rejects(plugin.outbound.sendText({
    cfg, accountId: "beta", to: channel + ":" + target, text: "Unsolicited",
  }));
  assert.deepEqual(postsSince(count), []);
  const queued = { ...replay, payload: JSON.parse(JSON.stringify(replay.payload)) };
  alphaRun.abort.abort();
  await alphaRun.task;
  await assert.rejects(plugin.outbound.sendPayload(queued));
  assert.deepEqual(postsSince(count), []);
  assert.ok(lookups.some(p => p.accountId === "alpha" && p.target === "22"));
  assert.deepEqual(unexpected, []);
} finally {
  for (const abort of controllers) abort.abort();
  await Promise.allSettled([alphaRun.task, betaRun.task]);
  clearRuntimeConfigSnapshot();
  setActivePluginRegistry(createEmptyPluginRegistry(), "fluxer-dm-reset");
}
console.log("OpenClaw " + version + " native DM message tool, queue/adapter authorization and denial smoke passed (mock Fluxer)");
