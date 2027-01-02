// Exercise the packaged plugin, native host message tool and real ingress,
// queue and direct adapter. Every Fluxer request is handled by the local fixture.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { ignoresQueuedImplicitReply, nativeFixture } from "../test/fixtures/sdk-bindings.mjs";
import { nativeToneWav } from "../test/fixtures/voice.ts";

const [staged, stateDir] = process.argv.slice(2);
process.env.OPENCLAW_STATE_DIR = stateDir;
process.env.OPENCLAW_CONFIG_PATH = join(stateDir, "openclaw.json");
const sdkPath = join(staged, "node_modules/openclaw");
const hostModule = name => import(pathToFileURL(join(sdkPath, "dist", name)));
const sdk = name => hostModule("plugin-sdk/" + name + ".js");
const { version } = JSON.parse(await readFile(join(sdkPath, "package.json"), "utf8"));
const bind = await nativeFixture(sdkPath);
const finalRouting = !["2026.11.12", "2026.12.1", "2026.12.2"].includes(version);
// Keep testing the actual send, source options and explicit references even
// when the host routes finals without consuming implicitReply.
const routesQueuedOrigin = !ignoresQueuedImplicitReply(version);
const setActivePluginRegistry = await bind("runtime", "setActivePluginRegistry");
const createEmptyPluginRegistry = await bind("registry-empty", "createEmptyPluginRegistry");
const runMessageAction = await bind("message-action-runner", "runMessageAction");
const createOpenClawToolsAsync = await bind("openclaw-tools", "createOpenClawToolsAsync");
const mint = await bind("message-action-turn-capability", "mintMessageActionTurnCapability");
const revoke = await bind("message-action-turn-capability", "revokeMessageActionTurnCapability");
const resolveReplyToMode = await bind("reply-threading", "resolveReplyToMode");
const buildThreadingToolContext = await bind("agent-runner-utils", "buildThreadingToolContext");
const resolveRuntimePolicySessionKey = await bind("runtime-policy-session-key", "resolveRuntimePolicySessionKey");
const resolveOutboundSessionRoute = await bind("outbound-session", "resolveOutboundSessionRoute");
const resolveAgentDeliveryPlanWithSessionRoute = await bind("agent-delivery", "resolveAgentDeliveryPlanWithSessionRoute");
const { buildChannelInboundEventContext, dispatchChannelInboundTurn } = await sdk("channel-inbound");
const { resolveStableChannelMessageIngress } = await sdk("channel-ingress-runtime");
const { resolveAgentRoute } = await sdk("routing");
const { chunkText } = await sdk("reply-runtime");
const { setRuntimeConfigSnapshot, clearRuntimeConfigSnapshot } = await sdk("runtime-config-snapshot");
const { plugin, default: entry } = await import(pathToFileURL(join(staged, "dist/index.js")));

const channel = plugin.id;
const origin = "https://dm.fluxer.invalid";
const nextOrigin = "https://next.fluxer.invalid";
const gatewayFor = origin => origin.replace(/^https:/, "wss:") + "/ws";
const alpha = {
  enabled: true, origin, token: "fixture-alpha",
  dm: { policy: "allowlist", allowFrom: ["40"], behavior: { messages: { linkPreview: false } } },
  access: { channelIds: ["20"] }, // Deliberately excludes all DM targets.
  behavior: { requireMention: false, messages: { replyToMode: "all" } },
};
const solo = { ...alpha, token: "fixture-solo", agentId: "fixture" };
const beta = {
  enabled: true, origin, token: "fixture-beta",
  dm: { policy: "allowlist", allowFrom: ["40"], behavior: { messages: { replyToMode: "all" } } },
};
const cfg = {
  channels: { [channel]: { dm: { behavior: {
    messages: { replyToMode: "off" },
    reactions: { acknowledgement: { scope: "direct", emoji: "💜" }, status: { enabled: false } },
  } }, accounts: { alpha, beta } } },
  agents: { list: [{ id: "fixture", default: true, workspace: stateDir }] },
  bindings: ["alpha", "beta"].map(accountId => ({
    agentId: "fixture", match: { channel, accountId }, session: { dmScope: "per-channel-peer" },
  })),
  session: { dmScope: "main" },
  logging: { file: join(stateDir, "fixture.log") },
};
await mkdir(stateDir, { recursive: true, mode: 0o700 });
await writeFile(process.env.OPENCLAW_CONFIG_PATH, JSON.stringify(cfg));

const sockets = new Map();
const posts = [];
const lookups = [];
const opens = [];
let onInitiatedLookup;
// Fluxer's recipient list is relative to the authenticated bot.
const channelsByPeer = { "91": "24", "42": "25" };
function initiatedChannel(accountId, target) {
  const match = Object.entries(channelsByPeer).find(([, id]) => id === target);
  if (!match) return;
  return { id: target, type: 1, recipients: [{ id: accountId === "alpha" ? match[0] : "90" }] };
}
const unexpected = [];
const acknowledgements = [];
const questionReceipts = [];
const deletedQuestions = [];
let alphaBotId = "90";
let dmLookupFailure;
let dmChannel = { id: "22", type: 1, recipients: [{ id: "40" }] };
function fixtureAccount(token) {
  switch (token) {
    case alpha.token: return "alpha";
    case beta.token: return "beta";
    case solo.token: return "solo";
    default: assert.fail("Unrecognized fixture bot token");
  }
}
globalThis.WebSocket = class extends EventEmitter {
  readyState = 1;
  constructor(url) {
    super();
    assert.ok([origin, nextOrigin].some(origin => url === gatewayFor(origin) + "?v=1&encoding=json"));
    queueMicrotask(() => this.frame({ op: 10, d: { heartbeat_interval: 60_000 } }));
  }
  frame(frame) { this.emit("message", JSON.stringify(frame)); }
  send(data) {
    const frame = JSON.parse(data);
    if (frame.op === 1) return this.frame({ op: 11 });
    assert.equal(frame.op, 2);
    const accountId = fixtureAccount(frame.d.token);
    sockets.set(accountId, this);
    queueMicrotask(() => this.frame({ op: 0, t: "READY", d: {
      user: { id: accountId === "alpha" ? alphaBotId : "91", bot: true },
      session_id: "fixture-" + accountId, guilds: [],
    } }));
  }
  message(id, channelType, sender = "40", bot = false, channelId = "22", content = "Hello in DM") {
    this.frame({ op: 0, t: "MESSAGE_CREATE", s: Number(id), d: {
      id, channel_type: channelType, channel_id: channelId, author: { id: sender, bot },
      type: 0, content, mentions: [],
    } });
  }
  close() { this.readyState = 3; }
};

// Exercise native search discovery and delegation inside an admitted turn.
let searchAfterTurn;
let finishDelayedSearch;
async function checkSearch(tool, target, config, p, context) {
  const toolContext = { ...context, currentChatType: p.ChatType };
  const action = (fields = {}) => plugin.actions.handleAction({
    action: "search", channel, cfg: config, accountId: p.AccountId, agentId: "fixture",
    requesterSenderId: p.SenderId, requesterAccountId: p.AccountId, toolContext,
    params: { channelId: target, query: "needle" }, ...fields,
  });
  searchAfterTurn = action;
  let beforeResult;
  const prior = globalThis.fetch;
  let reads = 0;
  let requests = 0;
  globalThis.fetch = async (url, init) => {
    const { pathname, origin: host } = new URL(url);
    assert.equal(host, origin);
    const messages = "/api/v1/channels/" + target + "/messages";
    if (init.method === "GET" && (pathname === messages || pathname === messages + "/101")) {
      reads++;
      await beforeResult?.();
      const row = { id: "101", channel_id: target, author: { id: "40" }, content: "untrusted fixture" };
      if (pathname !== messages) return Response.json(row);
      assert.equal(new URL(url).search, "?limit=1&before=102");
      return Response.json([row]);
    }
    if (pathname === "/api/v1/search/messages") {
      const body = JSON.parse(init.body);
      assert.equal(init.method, "POST");
      assert.equal(body.context_channel_id, target);
      assert.equal(body.scope, "current");
      assert.equal(body.context_guild_id, undefined);
      assert.equal(body.content, "needle");
      requests++;
      await beforeResult?.();
      return Response.json({ page: 1, hits_per_page: 5, messages: [{ id: "101", channel_id: target, content: "needle" }] });
    }
    if (pathname === "/api/v1/users/@me") return Response.json({ id: "90", bot: true });
    if (pathname === "/api/v1/guilds/30") return Response.json({
      id: "30", owner_id: "88", roles: [{ id: "30", permissions: "68608" }],
    });
    if (pathname.startsWith("/api/v1/guilds/30/members/")) {
      return Response.json({ user: { id: pathname.endsWith("@me") ? "90" : pathname.split("/").at(-1) }, roles: [] });
    }
    if (pathname === "/api/v1/channels/20") {
      return Response.json({ id: "20", type: 0, guild_id: "30", permission_overwrites: [] });
    }
    return prior(url, init);
  };
  try {
    const params = { channelId: target, fluxerReadMode: "history", limit: 1, before: "102" };
    const read = fields => tool.execute("read-" + target + "-" + reads, { action: "read", channel, ...fields });
    const page = await read(params);
    assert.equal(page.details.nextBefore, "101");
    assert.match(page.details.messages[0].text, /EXTERNAL_UNTRUSTED_CONTENT[\s\S]*untrusted fixture/);
    const single = await read({ channelId: target, fluxerReadMode: "message", messageId: "101" });
    assert.equal(single.details.messages[0].messageId, "101");
    if (p.ChatType === "direct") {
      const poll = { channelId: target, fluxerReadMode: "poll", messageId: "101" };
      await assert.rejects(read(poll));
      await assert.rejects(action({ action: "read", params: poll }), /poll read requires/);
    }
    await assert.rejects(read({ ...params, channelId: "23" }));
    await assert.rejects(read({ ...params, accountId: "beta" }));
    assert.deepEqual((await action({ action: "read", params, dryRun: true })).details, { dryRun: true });
    assert.equal(reads, 2);
    const search = id => tool.execute("search-" + target + "-" + id, { action: "search", channel, channelId: id, query: "needle" });
    const result = await search(target);
    assert.equal(result.details.matches[0].excerpt, "needle");
    await assert.rejects(search("23"));
    await assert.rejects(tool.execute("search-wrong-account-" + target, {
      action: "search", channel, channelId: target, accountId: "beta", query: "needle",
    }));
    assert.deepEqual((await action({ dryRun: true })).details, { dryRun: true });
    for (const change of [
      { requesterSenderId: "41" }, { agentId: "other" }, { requesterAccountId: "beta" },
      { toolContext: undefined },
      ...[{ currentMessageId: "999" }, { currentMessageId: undefined }, { currentThreadTs: "10" },
        { currentMessagingTarget: channel + ":23" }].map(patch => ({ toolContext: { ...toolContext, ...patch } })),
    ]) await assert.rejects(action(change));
    assert.equal(requests, 1, "denied and dry-run probes must never issue a search");
    const revoked = structuredClone(config);
    if (p.ChatType === "direct") revoked.channels[channel].accounts.alpha.dm.policy = "disabled";
    else revoked.channels[channel].accounts.alpha.access.channelIds = ["23"];
    beforeResult = () => setRuntimeConfigSnapshot(revoked);
    try {
      await assert.rejects(action({ action: "read", params }));
      assert.equal(reads, 3);
    } finally { setRuntimeConfigSnapshot(config); }
    try {
      await assert.rejects(action(), undefined, "do not return hits after access is revoked");
      assert.equal(requests, 2, "revocation must occur after the search started");
      await assert.rejects(action());
      assert.equal(requests, 2);
    } finally { setRuntimeConfigSnapshot(config); }

    // Hold a valid response until the original human turn no longer exists.
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    beforeResult = () => { started.resolve(); return release.promise; };
    const delayed = action();
    await Promise.race([started.promise, delayed.then(() => assert.fail("search must start"))]);
    finishDelayedSearch = async () => {
      release.resolve();
      await assert.rejects(delayed);
      assert.equal(requests, 3);
    };
  } finally { globalThis.fetch = prior; }
}

globalThis.fetch = async (url, init) => {
  const { pathname, origin: destination } = new URL(url);
  if (![origin, nextOrigin].includes(destination)) {
    unexpected.push("Unexpected fixture origin");
    assert.fail("Unexpected network destination");
  }
  assert.equal(init.redirect, "error");
  const authorization = new Headers(init.headers).get("Authorization");
  const gateway = gatewayFor(destination);
  if (pathname === "/.well-known/fluxer") {
    assert.equal(authorization, null);
    return Response.json({ endpoints: { api_public: destination + "/api", gateway } });
  }
  assert.ok(authorization?.startsWith("Bot "));
  const accountId = fixtureAccount(authorization.slice(4));
  if (pathname === "/api/v1/gateway/bot") return Response.json({ url: gateway, shards: 1 });
  if (pathname === "/api/v1/users/@me") return Response.json({ id: "90" });
  if (pathname === "/api/v1/users/91") return Response.json({ id: "91", username: "receiver" });
  if (pathname === "/api/v1/users/42") return Response.json({ id: "42", username: "alice" });
  if (pathname === "/api/v1/users/@me/channels") {
    assert.equal(init.method, "POST");
    const { recipient_id } = await new Response(init.body).json();
    opens.push({ accountId, recipient_id });
    assert.equal(accountId, "alpha");
    assert.ok(Object.hasOwn(channelsByPeer, recipient_id));
    return Response.json(initiatedChannel(accountId, channelsByPeer[recipient_id]));
  }
  const deleted = /^\/api\/v1\/channels\/22\/messages\/(\d+)$/.exec(pathname);
  if (init.method === "PATCH" && accountId === "solo" && deleted) {
    const id = pathname.split("/").at(-1);
    const { content } = await new Response(init.body).json();
    questionReceipts.push([id, content]);
    return Response.json({ id, channel_id: "22" });
  }
  if (accountId === "solo" && deleted && init.method === "DELETE") {
    deletedQuestions.push(deleted[1]);
    return new Response(null, { status: 204 });
  }
  const ack = /^\/api\/v1\/channels\/(\d+)\/messages\/(\d+)\/reactions\/([^/]+)\/@me$/.exec(pathname);
  if (ack) {
    acknowledgements.push([accountId, ack[1], ack[2], init.method, decodeURIComponent(ack[3])]);
    return new Response(null, { status: 204 });
  }
  const match = /^\/api\/v1\/channels\/(20|22|23|24|25|26|27|28|70)(?:\/(messages|typing))?$/.exec(pathname);
  if (!match) {
    unexpected.push(pathname);
    assert.fail("Unexpected fixture API request");
  }
  const [, target, operation] = match;
  if (init.method === "GET" && !operation) {
    lookups.push({ accountId, target });
    if (target === "26") return Response.json({ id: target, type: 0, guild_id: "31" });
    if (target === "27") return Response.json({ id: target, type: 0, guild_id: "30", parent_id: "80" });
    if (target === "28") return Response.json({ id: target, type: 2, guild_id: "30" });
    if (target === "22" && dmLookupFailure) return dmLookupFailure(init.signal);
    if (target === "24" && onInitiatedLookup) return onInitiatedLookup();
    return Response.json(target === "22" ? dmChannel : initiatedChannel(accountId, target) ?? { id: target, type: target === "23" ? 3 : 0, guild_id: "30" });
  }
  assert.equal(init.method, "POST");
  if (operation === "typing") return new Response(null, { status: 204 });
  assert.equal(operation, "messages");
  const form = init.body instanceof FormData ? init.body : new Headers(init.headers).get("Content-Type")?.startsWith("multipart/form-data")
    ? await new Response(init.body, { headers: init.headers }).formData() : undefined;
  if (!form && accountId === "alpha" && ["24", "25"].includes(target)) {
    assert.ok(init.body instanceof ReadableStream, "initiated text uses a non-replayable request body");
  }
  const fields = form ? JSON.parse(form.get("payload_json")) : await new Response(init.body).json();
  const file = form?.get("files[0]");
  posts.push({ accountId, target, fields, bytes: file ? Buffer.from(await file.arrayBuffer()) : undefined });
  return Response.json({ id: String(1000 + posts.length), channel_id: target, poll: fields.poll });
};
globalThis.fetch.mock = {};

const fixtureFile = join(stateDir, "example.txt");
await writeFile(fixtureFile, "fixture bytes\n");
// Exercise the same native DM send and attachment checks with and without conversion.
const convert = process.argv.includes("--audio");
const voiceFile = join(stateDir, convert ? "voice-note.ogg" : "voice-note.wav");
const tone = nativeToneWav();
const voiceBytes = convert ? execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "wav", "-i", "pipe:0",
  "-c:a", "libopus", "-f", "ogg", "pipe:1"], { input: tone, timeout: 5000 }) : tone;
await writeFile(voiceFile, voiceBytes);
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

// Exercise the host matcher and owner gate without calling a Gateway or model.
if (version.localeCompare("2026.12.13", "en", { numeric: true }) >= 0) {
  const { registerPluginCommand, matchPluginCommand, executePluginCommand } = await sdk("plugin-runtime");
  const config = structuredClone(cfg);
  config.channels[channel].accounts.alpha.access.channelIds.push("22");
  config.channels[channel].accounts.alpha.voiceCall = {
    enabled: true, agentId: "fixture", communityId: "11", channelId: "22", mediaOrigin: "wss://rtc.invalid",
    screenShare: { enabled: true },
  };
  setActivePluginRegistry(createEmptyPluginRegistry(), "fluxer-command-fixture");
  entry.register({ registrationMode: "full", config, registerChannel() {}, registerTool() {}, on() {},
    registerCommand(definition) { assert.equal(registerPluginCommand(channel, definition).ok, true); } });
  for (const commandBody of ["/join", "/share", "/unshare", "/leave"]) {
    assert.equal(matchPluginCommand(commandBody, { channel: "matrix" }), null);
    const match = matchPluginCommand(commandBody, { channel });
    assert.ok(match);
    const input = { ...match, config, channel, commandBody, senderId: "40", agentId: "fixture",
      accountId: "alpha", sessionKey: `agent:fixture:${channel}:channel:alpha-22`, isAuthorizedSender: true };
    const refusal = await executePluginCommand({ ...input, senderIsOwner: false });
    assert.match(refusal.text, /operator.admin/);
    const usage = await executePluginCommand({ ...input, senderIsOwner: true, args: "extra" });
    assert.match(usage.text, /Usage:/);
  }
}
const registry = createEmptyPluginRegistry();
registry.channels.push({ pluginId: channel, plugin: nativePlugin, source: join(staged, "dist/index.js") });
if (finalRouting) {
  entry.register({ registrationMode: "full", runtime: { version }, config: cfg, registerChannel() {},
    registerTool(_tool, options) {
      assert.equal(options.name, "fluxer_browser_share");
      assert.equal(options.optional, true);
    },
    on(hookName, handler) { registry.typedHooks.push({ pluginId: channel, hookName, handler }); } });
  const { initializeGlobalHookRunner } = await sdk("hook-runtime");
  initializeGlobalHookRunner(registry);
}
setActivePluginRegistry(registry, "fluxer-dm-fixture");
setRuntimeConfigSnapshot(cfg);
const controllers = [];
function start(accountId, accountConfig = cfg, check = checkDm, expectedId = "101") {
  const abort = new AbortController();
  controllers.push(abort);
  let status = { accountId };
  const evidence = new WeakMap();
  const task = plugin.gateway.startAccount({
    cfg: accountConfig, accountId, account: plugin.config.resolveAccount(accountConfig, accountId), abortSignal: abort.signal,
    getStatus: () => status, setStatus: value => { status = value; },
    channelRuntime: {
      routing: { resolveAgentRoute }, text: { chunkText },
      inbound: {
        ingress: { async resolveStable(input) {
          const result = await resolveStableChannelMessageIngress(input);
          evidence.set(result, input);
          return result;
        } },
        buildContext(facts) {
          const input = evidence.get(facts.channelIngress);
          const context = buildChannelInboundEventContext(facts);
          evidence.delete(facts.channelIngress);
          if (facts.sender.isBot) {
            assert.notEqual(input?.identity?.authentication, "verified");
          } else if (facts.sender.id === "40" && facts.messageId === expectedId) {
            try {
              assert.equal(input?.identity?.authentication, "verified", "native message author authentication");
              assert.equal(input.subject.stableId, "40");
              assert.equal(input.channelId, channel);
              assert.equal(input.accountId, accountId);
              assert.equal(input.conversation.id, facts.conversation.nativeChannelId);
              assert.deepEqual(input.contextBinding, {
                agentId: facts.route.agentId, sessionKey: facts.route.routeSessionKey, messageId: expectedId,
                nativeChannelId: facts.conversation.nativeChannelId, inboundEventKind: "user_request",
              });
            } catch (error) { failures.push(error); throw error; }
          }
          return context;
        },
        async dispatch(input) {
          try {
            assert.equal(input.ctxPayload.MessageSid, expectedId, "only the admitted event may dispatch");
            return await dispatchChannelInboundTurn({
              ...input,
              dispatchReplyFromConfig: async ({ dispatcher, replyOptions }) => {
                await check(input, replyOptions);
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
let dmContext;
async function checkNamedSendFromDm(tool) {
  const prior = globalThis.fetch;
  const notifications = [];
  globalThis.fetch = async (url, init) => {
    const { pathname, searchParams, origin: host } = new URL(url);
    assert.equal(host, origin);
    const recipient = { user: { id: "72", username: "herbert" }, roles: [] };
    switch (pathname) {
      case "/api/v1/users/@me": return Response.json({ id: "90", bot: true });
      case "/api/v1/channels/20": return Response.json({ id: "20", type: 0, guild_id: "30", permission_overwrites: [] });
      case "/api/v1/guilds/30": return Response.json({ id: "30", owner_id: "88", roles: [{ id: "30", permissions: "3072" }] });
      case "/api/v1/guilds/30/members/@me": return Response.json({ user: { id: "90" }, roles: [] });
      case "/api/v1/guilds/30/members/40": return Response.json({ user: { id: "40" }, roles: [] });
      case "/api/v1/guilds/30/members": return Response.json(searchParams.has("after") ? [] : [recipient]);
      case "/api/v1/guilds/30/members/72": return Response.json(recipient);
      case "/api/v1/channels/20/messages":
        assert.equal(init.method, "POST");
        notifications.push(await new Request(url, { ...init, signal: undefined }).json());
        return Response.json({ id: "8103", channel_id: "20" });
      default: return prior(url, init);
    }
  };
  try {
    assert.ok(tool.parameters.properties.fluxerMemberName);
    await tool.execute("named-from-dm", { action: "send", channel, target: "20",
      message: "Ready", fluxerMemberName: "Herbert" });
    assert.equal(notifications.length, 1);
    assert.match(notifications[0].content, /^<@72> .*Ready$/);
    assert.deepEqual(notifications[0].allowed_mentions, { parse: [], users: ["72"], replied_user: false });
  } finally { globalThis.fetch = prior; }
}

async function checkDm(input, options) {
  dmContext = input.ctxPayload;
  assert.equal(options?.queuedOriginReply, undefined, "DM off has no queued target");
  const p = input.ctxPayload;
  assert.equal(p.ChatType, "direct");
  assert.equal(p.NativeChannelId, "22");
  assert.equal(p.AccountId, "alpha");
  assert.equal(p.SenderId, "40");
  assert.equal(p.SessionKey, "agent:fixture:" + channel + ":alpha:direct:40");
  // Mirror the host's reply route: omitting the fallback would default the tool
  // to off even if the DM override never reached the inbound context.
  const ReplyToMode = p.ReplyToMode ?? resolveReplyToMode(cfg, channel, p.AccountId, p.ChatType);
  const toolContext = { ...buildThreadingToolContext({ config: cfg, sessionCtx: { ...p, ReplyToMode } }), currentChatType: p.ChatType };
  assert.equal(toolContext.currentMessageId, p.MessageSid);
  assert.equal(toolContext.currentChannelProvider, channel);
  const runId = "fixture-dm-run";
  const sessionId = "session-fixture-dm";
  const source = { agentId: "fixture", sessionId, sessionKey: p.SessionKey, runId,
    requesterAccountId: p.AccountId, requesterSenderId: p.SenderId, toolContext };
  const token = mint(source);
  const send = { action: "send", channel, target: channel + ":22" };
  const message = (await createOpenClawToolsAsync({
    config: cfg, disablePluginTools: true, workspaceDir: stateDir, runId, sessionId,
    agentSessionKey: p.SessionKey, runSessionKey: p.SessionKey, requesterAgentIdOverride: "fixture",
    agentChannel: channel, agentAccountId: p.AccountId, agentTo: p.OriginatingTo,
    replyToMode: toolContext.replyToMode,
    currentChannelId: toolContext.currentChannelId, currentMessageId: toolContext.currentMessageId,
    currentChatType: p.ChatType, requesterSenderId: p.SenderId, messageActionTurnCapability: token,
  })).find(tool => tool.name === "message");
  assert.ok(message, "native message tool is available");
  function nativeSend(params = {}, options = {}) {
    return runMessageAction({ cfg, ...source, actionOrigin: "message-tool", action: "send",
      params: { ...send, message: "Must not send", ...params }, defaultAccountId: "alpha", ...options,
    });
  }
  outsideTurn = nativeSend;

  try {
    await checkSearch(message, "22", cfg, p, toolContext);
    let count = posts.length;
    const nativeText = await message.execute("fixture-message-dm-text", { ...send, message: "Tool DM reply", replyTo: "101" });
    assert.deepEqual(postsSince(count), [["alpha", "22", "Tool DM reply", "101"]]);
    assert.equal(posts.at(-1).fields.flags & 4, 4, "tool reply inherits DM preview suppression");
    assert.ok(!JSON.stringify(nativeText).includes("fluxerCurrentDmReply"), "never expose the capability key to the model");
    assert.ok(!JSON.stringify(nativeText).includes(replay.payload.channelData.fluxerCurrentDmReply),
      "never expose the capability value to the model");
    await checkNamedSendFromDm(message);
    const routeInput = {
      cfg, channel, plugin: nativePlugin, accountId: "alpha", agentId: "fixture",
      target: send.target, currentSessionKey: p.SessionKey,
    };
    const binding = resolveAgentRoute({ ...routeInput, peer: { kind: "direct", id: "40" } });
    assert.equal(binding.dmScope, "per-channel-peer");
    assert.notEqual(binding.sessionKey, p.SessionKey, "fixture binding differs from the admitted account-scoped route");
    const dmRoute = await resolveOutboundSessionRoute(routeInput);
    assert.equal(dmRoute.chatType, "direct");
    assert.equal(dmRoute.sessionKey, p.SessionKey);
    assert.equal(dmRoute.baseSessionKey, p.SessionKey);
    for (const sessionRouteMode of ["plugin-only", "allow-fallback"]) {
      const plan = await resolveAgentDeliveryPlanWithSessionRoute({
        cfg, agentId: "fixture", requestedChannel: channel, explicitTo: send.target, accountId: "alpha",
        currentSessionKey: p.SessionKey, preparedPlugin: nativePlugin, wantsDelivery: true, sessionRouteMode,
      });
      assert.equal(plan.targetResolutionError, undefined);
      assert.equal(plan.resolvedSessionKey, p.SessionKey);
      assert.equal(plan.resolvedAccountId, "alpha");
    }
    assert.equal(observed[0].requesterAccountId, "alpha");
    assert.equal(observed[0].requesterSenderId, "40");
    assert.equal(observed[0].agentId, "fixture");
    assert.equal(observed[0].sessionKey, p.SessionKey);
    for (const contextChange of [
      { agentId: "another-fixture" }, { agentId: undefined },
      { sessionKey: "agent:fixture:main" }, { sessionKey: undefined },
    ]) {
      await assert.rejects(plugin.actions.prepareSendPayload({
        ctx: { ...observed[0], ...contextChange }, to: send.target, payload: { text: "Fixture" },
      }), { retryable: false }, "DM proof minting requires the admitted agent and session");
    }

    count = posts.length;
    const implicit = await message.execute("fixture-message-dm-implicit-target", { action: "send", message: "Implicit current DM" });
    assert.deepEqual(postsSince(count), [["alpha", "22", "Implicit current DM", undefined]]);

    count = posts.length;
    if (implicit.details?.sourceReplyRoute != null) assert.equal(implicit.details.sourceReplyRoute, "current-source");
    assert.equal(toolContext.replyToMode, "off");
    await message.execute("fixture-message-dm-implicit-voice", { action: "send", media: voiceFile, asVoice: true });
    assert.deepEqual(postsSince(count), [["alpha", "22", undefined, undefined]]);
    assert.equal(posts.at(-1).fields.flags, 8192);

    count = posts.length;
    const emoji = "<a:party:123456789012345678>";
    const prefix = "x".repeat(3896);
    await message.execute("fixture-message-dm-emoji", { ...send, message: prefix + emoji });
    assert.deepEqual(postsSince(count).map(p => p[2]), [prefix, emoji]);
    count = posts.length;
    const table = ["Key | Value", "--- | ---", ...Array(205).fill("item | example")].join("\n");
    assert.ok(table.length > 3000 && table.length <= 3900);
    await message.execute("fixture-message-dm-table", { ...send, message: table });
    assert.deepEqual(postsSince(count).map(p => p[2]), [table]);

    count = posts.length;
    const longText = "abc ".repeat(1200).trimEnd();
    await message.execute("fixture-message-dm-chunks", { ...send, message: longText, replyTo: "101" });
    assert.deepEqual(postsSince(count).map(p => p[3]), ["101", undefined]);
    assert.deepEqual(postsSince(count).map(p => p[2]), chunkText(longText, 3900));

    count = posts.length;
    await message.execute("fixture-message-dm-voice", { ...send, media: voiceFile, asVoice: true, replyTo: "101" });
    assert.deepEqual(postsSince(count), [["alpha", "22", undefined, "101"]]);
    const voice = posts.at(-1);
    assert.equal(voice.fields.flags, 8192);
    assert.equal(voice.fields.attachments.length, 1);
    assert.equal(voice.fields.attachments[0].duration, 1);
    assert.ok(Buffer.from(voice.fields.attachments[0].waveform, "base64").some(point => point > 0));
    assert.equal(voice.bytes.toString("ascii", 0, 4), "RIFF");
    assert.equal(voice.bytes.toString("ascii", 8, 12), "WAVE");
    assert.equal(voice.bytes.readUInt16LE(34), 16);

    count = posts.length;
    await message.execute("fixture-message-dm-audio-file", { ...send, message: "Ordinary audio attachment", filePath: voiceFile });
    assert.deepEqual(postsSince(count), [["alpha", "22", "Ordinary audio attachment", undefined]]);
    assert.equal((posts.at(-1).fields.flags ?? 0) & 8192, 0);
    assert.deepEqual(posts.at(-1).bytes, voiceBytes);

    count = posts.length;
    await message.execute("fixture-message-dm-media", { action: "send", message: "Tool DM attachment", filePath: fixtureFile });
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
      [{}, { requesterSenderId: undefined, toolContext: { ...toolContext, currentMessageId: undefined } }],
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
    revoked.channels[channel].accounts.alpha.dm.allowFrom = ["41"];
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

    if (finalRouting && !/^(2026\.11\.|2026\.12\.[1-6](?:-|$))/.test(version)) {
      const nowMs = Date.now();
      const payload = plugin.approvalCapability.render.exec.buildPendingPayload({
        cfg, nowMs, target: { source: "session", channel, accountId: "alpha", to: "22" },
        request: { id: "12345678-2222-4444-8888-0123456789ab", createdAtMs: nowMs, expiresAtMs: nowMs + 60_000,
          request: { command: "echo " + "x".repeat(4200), host: "gateway", agentId: "fixture",
            turnSourceChannel: channel, turnSourceAccountId: "alpha", turnSourceTo: channel + ":22",
            sessionKey: p.SessionKey, allowedDecisions: ["allow-once", "deny"] } },
      });
      const offset = acknowledgements.length;
      const receipt = await plugin.outbound.sendPayload({
        cfg, accountId: "alpha", to: channel + ":22", payload: structuredClone(payload),
      });
      assert.ok(posts.length > count + 1);
      assert.equal(receipt.messageId, String(1000 + posts.length));
      assert.match(posts.at(-1).fields.content, /👍 Allow Once[\s\S]*👎 Deny/);
      await waitFor(() => acknowledgements.length >= offset + 2);
      assert.deepEqual(acknowledgements.splice(offset),
        ["👍", "👎"].map(emoji => ["alpha", "22", receipt.messageId, "PUT", emoji]));
    }
  } finally {
    revoke(token);
  }
}

async function routeFinal(cfg, sessionKey, accountId) {
  const routePreparedReply = await bind("route-reply", "routePreparedReply");
  const { createStructuredOutboundPayloadPlan } = await sdk("channel-outbound");
  const [plan] = createStructuredOutboundPayloadPlan([{ text: "Deferred final" }]);
  return routePreparedReply({ cfg, agentId: "fixture", sessionKey, replyKind: "final", plan,
    channel, to: channel + ":22", accountId, mirror: false, assertCurrent() {}, beforeDeliver: async () => {} });
}

// Mirror the generated-media batch, not a prepared reply or a live image job.
// Only hosts shipping that producer are a useful check of its private entry point.
const backgroundBatch = version.localeCompare("2026.12.18", "en", { numeric: true }) >= 0
  ? await bind("send", "sendDurableMessageBatchCore") : undefined;
async function checkCoreDelivery(config, p, mutate) {
  const count = posts.length;
  const dir = join(stateDir, "media", "tool-image-generation");
  await mkdir(dir, { recursive: true });
  const image = join(dir, "check.png");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  await writeFile(image, png);
  const target = p.NativeChannelId;
  const route = { cfg: config, accountId: p.AccountId, to: p.OriginatingTo, threadId: p.MessageThreadId };
  const ctx = { ...route, sessionKey: p.SessionKey, text: "Core text", assertDirectAdapterHandoff() {} };
  const denied = { name: "PlatformMessageNotDispatchedError", retryable: false };
  for (const change of [
    { sessionKey: undefined }, { sessionKey: "agent:fixture:main" },
    { sessionKey: p.SessionKey.replace("fixture", "other") }, { threadId: "71" },
    { sessionKey: p.SessionKey.replace(p.MessageThreadId ? "-70-" : ":40", p.MessageThreadId ? "-71-" : ":41") },
    ...(p.MessageThreadId ? [{ to: channel + ":20" }] : [{ replyToId: "101" }]),
  ]) await assert.rejects(plugin.outbound.sendText({ ...ctx, ...change }), denied);
  await assert.rejects(plugin.outbound.sendText({ ...ctx, accountId: "beta" }));
  await assert.rejects(plugin.outbound.sendText({ ...ctx, assertDirectAdapterHandoff() { throw Error("Host denied"); } }), /Host denied/);
  const revoke = (change) => async () => {
    const current = structuredClone(config);
    change(current);
    setRuntimeConfigSnapshot(current);
  };
  for (const change of [
    current => { current.bindings = []; },
    current => {
      const account = current.channels[channel].accounts.alpha;
      if (p.MessageThreadId) account.access.channelIds = ["21"];
      else account.dm.allowFrom = ["41"];
    },
  ]) {
    try {
      await assert.rejects(plugin.outbound.sendText({ ...ctx, onPlatformSendDispatch: revoke(change) }), denied);
    } finally { setRuntimeConfigSnapshot(config); }
  }
  for (const invalidate of mutate) {
    let restore;
    try {
      await assert.rejects(plugin.outbound.sendText({ ...ctx, onPlatformSendDispatch() { restore = invalidate(); } }), denied);
      assert.ok(restore);
    } finally { restore?.(); }
  }
  assert.equal(posts.length, count);
  if (backgroundBatch) {
    const send = (payload, id) => backgroundBatch({
      ...route, channel, payloads: [payload], session: { key: p.SessionKey, agentId: "fixture" },
      durability: "required", deliveryIntentId: "fixture:" + id + ":" + target, reusePendingDeliveryIntent: true,
      completionRetention: { idPrefix: "fixture:", maxAgeMs: 86400000, maxEntries: 100 },
    });
    const first = await send({ mediaUrls: [image] }, "image");
    assert.equal(first.status, "sent", first.error?.message);
    await send({ mediaUrls: [image] }, "image");
    assert.equal(posts.length, count + 1, "completed Core intent must not post again");
    const text = await send({ text: ctx.text }, "text");
    assert.equal(text.status, "sent", text.error?.message);
  } else {
    await plugin.outbound.sendMedia({ ...ctx, mediaUrl: image, text: "", mediaLocalRoots: [dir] });
    await plugin.outbound.sendText(ctx);
  }
  assert.deepEqual(posts.slice(count).map(row => [row.accountId, row.target]), [[p.AccountId, target], [p.AccountId, target]]);
  assert.deepEqual(posts[count].bytes, png);
  assert.equal(posts[count + 1].fields.content, ctx.text);
}

const alphaRun = start("alpha");
const betaRun = start("beta");
// A process completion is a new host turn, not a replay of the original DM.
// Use the native tool without an explicit destination or a new inbound sender.
async function checkResumedDm(p, subagent = false) {
  const agentId = "fixture";
  const sessionKey = p.SessionKey;
  const { getSessionEntryAsync, resolveStorePath } = await sdk("session-store-runtime");
  const { sessionId } = await getSessionEntryAsync({
    agentId, sessionKey, storePath: resolveStorePath(cfg.session.store, { agentId }),
  });
  assert.ok(sessionId);
  const runId = subagent ? "fixture-subagent-return" : "fixture-resumed-dm";
  const event = {
    AgentId: agentId, SessionKey: sessionKey, InternalTurnSource: "event",
    InputProvenance: { kind: "internal_system", sourceTool: "exec" },
    ChatType: "direct", Provider: channel, Surface: channel, OriginatingChannel: channel,
    OriginatingTo: p.OriginatingTo, AccountId: p.AccountId, MessageSid: "exec:fixture:exit",
  };
  // An inter-session completion can carry the parent delivery route without
  // a fresh inbound event, requester origin or message-action turn capability.
  const toolContext = subagent
    ? { currentChannelProvider: channel, currentChannelId: p.OriginatingTo }
    : { ...buildThreadingToolContext({ config: cfg, sessionCtx: event }), currentChatType: event.ChatType };
  assert.equal(toolContext.currentMessageId, undefined);
  const token = subagent ? undefined : mint({ agentId, sessionId, sessionKey, runId, requesterAccountId: p.AccountId, toolContext });
  const count = posts.length;
  try {
    const message = (await createOpenClawToolsAsync({
      config: cfg, disablePluginTools: true, workspaceDir: stateDir, runId, sessionId,
      agentSessionKey: sessionKey, runSessionKey: sessionKey, requesterAgentIdOverride: agentId,
      agentChannel: channel, agentAccountId: p.AccountId, agentTo: p.OriginatingTo,
      currentChannelId: toolContext.currentChannelId,
      ...(!subagent ? { currentChatType: event.ChatType, messageActionTurnCapability: token } : {}),
    })).find(tool => tool.name === "message");
    const text = subagent ? "Subagent result" : "Resumed DM";
    await message.execute(runId + "-send", { action: "send", message: text, final: true });
    assert.deepEqual(postsSince(count), [["alpha", "22", text, undefined]]);
  } finally { if (token) revoke(token); }

  const source = observed.at(-1);
  assert.equal(source.requesterSenderId, undefined);
  assert.equal(source.sessionId, sessionId);
  assert.equal(source.accountId, p.AccountId);
  assert.equal(source.sessionKey, sessionKey);
  const denial = { name: "PlatformMessageNotDispatchedError", retryable: false };
  const prepare = (fields, replyToId) => plugin.actions.prepareSendPayload({
    ctx: { ...source, ...fields }, to: p.OriginatingTo, payload: { text: "Resumed" }, replyToId,
  });
  for (const fields of [
    { toolContext: undefined }, { toolContext: { ...toolContext, currentChannelId: "23" } },
    { toolContext: { ...toolContext, currentChannelProvider: "other" } },
    { toolContext: { ...toolContext, currentMessagingTarget: channel + ":23" } },
    { toolContext: { ...toolContext, currentChatType: "channel" } },
    { toolContext: { ...toolContext, currentMessageId: "101" } },
    { requesterAccountId: "beta" }, { requesterSenderId: "41" }, { agentId: "other" },
    { sessionId: undefined }, { sessionId: "another-session" },
    { sessionKey: "agent:fixture:main" }, { sessionKey: sessionKey.replace(/:40$/, ":41") },
  ]) await assert.rejects(prepare(fields), denial);
  await assert.rejects(prepare({}, "101"), denial);
  const linked = structuredClone(cfg);
  linked.session.identityLinks = { "40": [channel + ":41"] };
  await assert.rejects(prepare({ cfg: linked }), denial);
  const payload = await prepare({});
  const revoked = structuredClone(cfg);
  revoked.channels[channel].accounts.alpha.dm.policy = "disabled";
  setRuntimeConfigSnapshot(revoked);
  try {
    await assert.rejects(plugin.outbound.sendPayload({ cfg, accountId: "alpha", to: p.OriginatingTo, payload }), denial);
  } finally { setRuntimeConfigSnapshot(cfg); }
  assert.equal(posts.length, count + 1);
}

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
  assert.deepEqual(acknowledgements, [["alpha", "22", "101", "PUT", "💜"]],
    "Only the admitted DM gets the receiving bot's static acknowledgement");
  assert.equal(posts.at(-1).fields.content, "Automatic DM reply");
  assert.equal(posts.at(-1).fields.message_reference, undefined, "DM off overrides bot all");
  assert.equal(posts.at(-1).fields.flags & 4, 4, "automatic DM reply uses the same preview setting");
  if (finalRouting) {
    const { deliverAgentCommandResult } = await hostModule("delivery.runtime.js");
    const key = observed[0].sessionKey;
    const to = channel + ":22";
    const count = posts.length;
    const final = (key, account) => routeFinal(cfg, key, account);
    for (const [source, account] of [[undefined, "alpha"], ["agent:fixture:main", "alpha"], [key.replace(/:40$/, ":41"), "alpha"], [key, "beta"]]) {
      assert.equal((await final(source, account)).delivered, false);
    }
    // Even an exact destination transcript is not source authority at the adapter.
    await assert.rejects(plugin.outbound.sendText({ cfg, accountId: "alpha", to, sessionKey: key,
      text: "No producer" }), { retryable: false });
    const linked = structuredClone(cfg);
    linked.session.identityLinks = { "40": [channel + ":41"] };
    setRuntimeConfigSnapshot(linked);
    try { assert.equal((await final(key, "alpha")).delivered, false); }
    finally { setRuntimeConfigSnapshot(cfg); }
    assert.equal(posts.length, count);
    const result = await final(key, "alpha");
    assert.equal(result.delivered, true, result.error);
    await deliverAgentCommandResult({ cfg, deps: {}, runtime: { log() {}, error() {} },
      opts: { channel, replyChannel: channel, deliver: true, deliveryTargetMode: "explicit", replyTo: to,
        accountId: "alpha", sessionKey: key }, outboundSession: { agentId: "fixture", key },
      result: { meta: {} }, payloads: [{ text: "Explicit final" }], preparedPlugin: nativePlugin });
    assert.deepEqual(postsSince(count), [["alpha", "22", "Deferred final", undefined],
      ["alpha", "22", "Explicit final", undefined]]);
  }
  await checkResumedDm(dmContext);
  await checkResumedDm(dmContext, true);
  await checkCoreDelivery(cfg, dmContext, [() => {
    const saved = dmChannel;
    dmChannel = { ...saved, recipients: [{ id: "41" }] };
    return () => { dmChannel = saved; };
  }]);
  let count = posts.length;
  await assert.rejects(searchAfterTurn(), /requires an authorized current conversation/);
  await finishDelayedSearch();
  await outsideTurn({ message: "Same-session follow-up" });
  assert.deepEqual(postsSince(count), [["alpha", "22", "Same-session follow-up", undefined]]);
  count = posts.length;
  const source = observed[0];
  const denial = { name: "PlatformMessageNotDispatchedError", retryable: false };
  for (const fields of [
    { toolContext: { ...source.toolContext, currentChatType: "channel" } },
    { toolContext: { ...source.toolContext, currentChatType: undefined } },
    { requesterAccountId: undefined },
    { toolContext: { ...source.toolContext, currentChannelProvider: "another" } },
    { toolContext: { ...source.toolContext, currentChannelId: "23" } },
    { toolContext: undefined }, { requesterAccountId: "beta" }, { requesterSenderId: "41" },
    { sessionKey: "agent:fixture:main" }, { agentId: "other" },
  ]) await assert.rejects(plugin.actions.prepareSendPayload({
    ctx: { ...source, ...fields }, to: channel + ":22", payload: { text: "Fixture" },
  }), denial);
  const later = { cfg, accountId: "alpha", to: channel + ":22", text: "Later proactive DM" };
  const laterRoute = await plugin.messaging.resolveOutboundSessionRoute({ ...later, agentId: "fixture", target: later.to });
  assert.equal(laterRoute?.sessionKey, "agent:fixture:" + channel + ":alpha:direct:40");
  await runMessageAction({ cfg, action: "send", defaultAccountId: "alpha",
    params: { channel, target: later.to, message: later.text } });
  assert.deepEqual(postsSince(count), [["alpha", "22", "Later proactive DM", undefined]]);
  count = posts.length;
  const prepared = await plugin.actions.prepareSendPayload({ ctx: source, to: later.to, payload: { text: later.text } });
  assert.ok(prepared);
  for (const changed of [ { bindings: [], agents: { list: [{ id: "fixture" }, { id: "other" }] } },
    { channels: { [channel]: { accounts: { alpha: { ...alpha, agentId: "other" } } } } } ]) {
    const current = { ...cfg, ...changed };
    assert.equal(await plugin.messaging.resolveOutboundSessionRoute({ ...later, cfg: current, agentId: "fixture", target: later.to }), null);
    setRuntimeConfigSnapshot(current);
    try { await assert.rejects(plugin.outbound.sendPayload({ ...later, payload: prepared }), denial); }
    finally { setRuntimeConfigSnapshot(cfg); }
  }
  for (const dmPolicy of ["allowlist", "pairing", "disabled"]) {
    const revoked = structuredClone(cfg);
    revoked.channels[channel].accounts.alpha.dm = { policy: dmPolicy, allowFrom: dmPolicy === "allowlist" ? ["41"] : [] };
    try {
      await assert.rejects(plugin.outbound.sendPayload({ ...later, payload: prepared, onPlatformSendDispatch() { setRuntimeConfigSnapshot(revoked); } }), denial);
    } finally { setRuntimeConfigSnapshot(cfg); }
  }
  for (const [status, seconds] of [[429, "2"], [502, undefined]]) {
    const before = posts.length;
    try {
      await assert.rejects(plugin.outbound.sendPayload({ ...later, payload: prepared, onPlatformSendDispatch() {
        dmLookupFailure = () => new Response(null, { status, headers: seconds ? { "Retry-After": seconds } : {} });
      } }), { status, retryable: true, retryAfterMs: seconds ? 2000 : undefined });
    } finally { dmLookupFailure = undefined; }
    assert.equal(posts.length, before, "failed participant lookup must not POST a message");
  }
  for (const failure of ["network", "deadline", "caller"]) {
    const caller = new AbortController();
    const before = posts.length;
    try {
      await assert.rejects(plugin.outbound.sendPayload({ ...later, payload: prepared, signal: caller.signal,
        onPlatformSendDispatch() {
          dmLookupFailure = async signal => {
            if (failure === "network") throw new TypeError("fixture connection lost");
            if (failure === "caller") caller.abort(new Error("private cancellation reason"));
            await new Promise((_, reject) => {
              signal.throwIfAborted();
              signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            });
          };
        } }), { name: "PlatformMessageNotDispatchedError", retryable: failure !== "caller" });
    } finally { dmLookupFailure = undefined; }
    assert.equal(posts.length, before, failure + " during participant lookup must not POST a message");
  }
  // Retrying the same prepared payload after a transient fault must recheck policy.
  const revoked = structuredClone(cfg);
  revoked.channels[channel].accounts.alpha.dm.policy = "disabled";
  setRuntimeConfigSnapshot(revoked);
  try { await assert.rejects(plugin.outbound.sendPayload({ ...later, payload: prepared }), denial); }
  finally { setRuntimeConfigSnapshot(cfg); }
  const exact = dmChannel;
  try {
    await assert.rejects(plugin.outbound.sendPayload({ ...later, payload: prepared, onPlatformSendDispatch() {
      dmChannel = { ...exact, recipients: [{ id: "41" }] };
    } }), denial);
  } finally { dmChannel = exact; }
  await assert.rejects(plugin.outbound.sendPayload({ cfg, accountId: "alpha", to: channel + ":22",
    payload: { text: "Forged", channelData: { fluxerCurrentDmReply: "fake" } } }));
  for (const target of ["22", "23"]) await assert.rejects(plugin.outbound.sendText({
    cfg, accountId: "beta", to: channel + ":" + target, text: "Unsolicited",
  }));
  // The reserved DM marker is never a community-send fallback. Exercise
  // malformed / unknown markers without allowing a transport lookup or write.
  const allowedCommunity = { cfg, accountId: "alpha", to: channel + ":20" };
  const lookupCount = lookups.length;
  for (const marker of [undefined, null, 0, "unknown"]) {
    await assert.rejects(plugin.outbound.sendPayload({
      ...allowedCommunity, payload: { text: "Fixture", channelData: { fluxerCurrentDmReply: marker } },
    }), /requires an authorized reply/);
  }
  assert.equal(lookups.length, lookupCount);
  assert.deepEqual(postsSince(count), []);
  const queued = { ...replay, payload: JSON.parse(JSON.stringify(replay.payload)) };
  alphaRun.abort.abort();
  await alphaRun.task;
  await assert.rejects(plugin.outbound.sendPayload(queued), /requires an authorized reply/);

  const equivalent = structuredClone(cfg);
  equivalent.channels[channel].accounts.alpha.origin = "https://DM.fluxer.invalid:443/";
  setRuntimeConfigSnapshot(equivalent);
  const restarted = start("alpha", equivalent);
  await waitFor(() => restarted.connected());
  await runMessageAction({ cfg: equivalent, action: "send", defaultAccountId: "alpha",
    params: { channel, target: later.to, message: later.text } });
  assert.deepEqual(postsSince(count), [["alpha", "22", later.text, undefined]]);
  count = posts.length;
  restarted.abort.abort();
  await restarted.task;
  setRuntimeConfigSnapshot(cfg);
  alphaBotId = "92";
  const replaced = start("alpha");
  await waitFor(() => replaced.connected());
  await assert.rejects(plugin.outbound.sendText(later));
  replaced.abort.abort();
  await replaced.task;
  alphaBotId = "90";

  // The queued marker remains DM-only after the same account reconnects to
  // a different origin, even when that config permits the numeric target.
  const nextCfg = structuredClone(cfg);
  nextCfg.channels[channel].accounts.alpha.origin = nextOrigin;
  nextCfg.channels[channel].accounts.alpha.access.channelIds.push("22");
  setRuntimeConfigSnapshot(nextCfg);
  const nextRun = start("alpha", nextCfg);
  await waitFor(() => nextRun.connected());
  await assert.rejects(plugin.outbound.sendPayload({ ...queued, cfg: nextCfg }), /requires an authorized reply/);
  await assert.rejects(plugin.outbound.sendText({ ...later, cfg: nextCfg }));
  assert.deepEqual(postsSince(count), []);
  assert.ok(lookups.some(p => p.accountId === "alpha" && p.target === "22"));
  assert.deepEqual(unexpected, []);
} finally {
  for (const abort of controllers) abort.abort();
  await Promise.allSettled([alphaRun.task, betaRun.task]);
  clearRuntimeConfigSnapshot();
  setActivePluginRegistry(createEmptyPluginRegistry(), "fluxer-dm-reset");
}
// Build the policy key independently, just as the hosted runner does before
// minting its native message capability. Never key the fixture from a guessed alias.
for (const { session, binding, base, expected } of [
  { session: {}, base: "agent:fixture:main", expected: `agent:fixture:${channel}:solo:direct:40` },
  {
    session: { mainKey: "personal", dmScope: "per-peer", identityLinks: { linked: [`${channel}:40`] } },
    binding: { dmScope: "main" }, base: "agent:fixture:personal",
    expected: `agent:fixture:${channel}:solo:direct:linked`,
  },
  {
    session: { dmScope: "main" }, binding: { dmScope: "per-channel-peer" },
    base: `agent:fixture:${channel}:direct:40`, expected: `agent:fixture:${channel}:solo:direct:40`,
  },
  {
    session: { dmScope: "per-peer" }, base: "agent:fixture:direct:40", expected: `agent:fixture:${channel}:solo:direct:40`,
  },
]) {
  const soloCfg = {
    ...cfg, channels: { [channel]: { accounts: { solo } } }, session,
    bindings: [{ agentId: "fixture", match: { channel, accountId: "solo" }, ...(binding && { session: binding }) }],
  };
  done = false;
  setActivePluginRegistry(registry, "fluxer-solo-dm-fixture");
  setRuntimeConfigSnapshot(soloCfg);
  let inboundKey, queuedOptions;
  const run = start("solo", soloCfg, async ({ ctxPayload: p, route }, options) => {
    queuedOptions = options;
    const nativeRoute = resolveAgentRoute({
      cfg: soloCfg, channel, accountId: "solo", peer: { kind: "direct", id: "40" },
    });
    assert.equal(nativeRoute.sessionKey, base);
    // A native main alias also resolves independently to the named peer.
    // Other binding scopes return an unqualified key, so the host must
    // receive the account-isolated session selected by the plugin.
    const hostKey = sessionKey => resolveRuntimePolicySessionKey({ cfg: soloCfg, ctx: p, sessionKey, agentId: "fixture" });
    if (nativeRoute.sessionKey === nativeRoute.mainSessionKey) assert.equal(hostKey(base), expected);
    const policyKey = hostKey(p.SessionKey);
    assert.equal(policyKey, expected);
    assert.equal(p.SessionKey, policyKey, "admitted DM context and native capability must share a session");
    assert.equal(route.sessionKey, policyKey);
    inboundKey = p.SessionKey;
    const runId = "fixture-solo-dm-run", sessionId = "session-fixture-solo-dm";
    const toolContext = { ...buildThreadingToolContext({ config: soloCfg, sessionCtx: p }), currentChatType: p.ChatType };
    const capability = mint({
      agentId: "fixture", sessionId, sessionKey: policyKey, runId,
      requesterAccountId: p.AccountId, requesterSenderId: p.SenderId, toolContext,
    });
    try {
      const message = (await createOpenClawToolsAsync({
        config: soloCfg, disablePluginTools: true, workspaceDir: stateDir, runId, sessionId,
        agentSessionKey: policyKey, runSessionKey: p.SessionKey, requesterAgentIdOverride: "fixture",
        agentChannel: channel, agentAccountId: p.AccountId, agentTo: p.OriginatingTo,
        currentChannelId: toolContext.currentChannelId, currentMessageId: toolContext.currentMessageId,
        currentChatType: p.ChatType, requesterSenderId: p.SenderId, messageActionTurnCapability: capability,
      })).find(tool => tool.name === "message");
      const count = posts.length;
      await message.execute("fixture-solo-dm-text", {
        action: "send", channel, target: channel + ":22", message: "Solo tool DM reply", replyTo: "101",
      });
      assert.deepEqual(postsSince(count), [["solo", "22", "Solo tool DM reply", "101"]]);
      const outbound = await resolveOutboundSessionRoute({
        cfg: soloCfg, channel, plugin: nativePlugin, accountId: "solo", agentId: "fixture",
        target: channel + ":22", currentSessionKey: p.SessionKey,
      });
      assert.equal(outbound.sessionKey, policyKey);
    } finally { revoke(capability); }
  });
  try {
    await waitFor(run.connected);
    sockets.get("solo").message("101", 1);
    await waitFor(() => done);
    assert.equal(posts.at(-1).fields.content, "Automatic DM reply");
    if (finalRouting && binding?.dmScope === "per-channel-peer") {
      // A separate exec-completion turn: no active turn, message tool or quoted anchor.
      const count = posts.length;
      const final = key => routeFinal(soloCfg, key, "solo");
      for (const source of [undefined, base, "agent:fixture:main", inboundKey.replace(/:40$/, ":41")]) {
        assert.equal((await final(source)).delivered, false);
      }
      const replaced = structuredClone(soloCfg);
      replaced.channels[channel].accounts = { beta };
      setRuntimeConfigSnapshot(replaced);
      try { assert.equal((await final(inboundKey)).delivered, false); }
      finally { setRuntimeConfigSnapshot(soloCfg); }
      assert.equal(posts.length, count);
      const result = await final(inboundKey);
      assert.equal(result.delivered, true, result.error);
      assert.deepEqual(postsSince(count), [["solo", "22", "Deferred final", undefined]]);
      if (routesQueuedOrigin) {
        // After the turn has ended, Core supplies the implicit reference
        // separately from the producer payload (including for split text).
        const routeReply = await bind("route-reply", "routeReply");
        const queued = (payload, implicitReply, sessionKey = inboundKey) => routeReply({
          cfg: soloCfg, agentId: "fixture", sessionKey, replyKind: "final", channel,
          to: channel + ":22", accountId: "solo", mirror: false, payload, implicitReply,
        });
        const origin = queuedOptions.queuedOriginReply;
        assert.equal(origin.replyToId, "101");
        const prepare = payload => queuedOptions.prepareQueuedOriginReply?.(payload) ?? payload;
        const split = "x".repeat(3900) + "z";
        const mark = await bind("reply-payload", "setReplyPayloadMetadata");
        const prepared = prepare(mark({ text: split, replyToId: "101" }, { replyToIdExplicit: false }));
        assert.equal(prepared.replyToId, undefined, "leave the implicit target to Core");
        await assert.rejects(plugin.outbound.sendPayload({
          cfg: soloCfg, accountId: "solo", to: channel + ":22", payload: prepared, replyToId: "101",
          replyToIdSource: "implicit",
        }), /authorized reply/);
        const delivered = await queued(prepared, origin);
        assert.equal(delivered.delivered, true, delivered.error);
        assert.deepEqual(postsSince(count + 1), [
          ["solo", "22", split.slice(0, -1), "101"], ["solo", "22", "z", "101"],
        ]);
        const before = posts.length;
        assert.equal((await queued(prepared, origin)).delivered, false, "source proof is single-use");
        const explicit = mark({ text: "Explicit", replyToId: "101" }, { replyToIdExplicit: true });
        assert.equal(prepare(explicit), explicit);
        assert.equal((await queued(explicit, origin)).delivered, false);
        assert.equal((await queued(prepare({ text: "Wrong ID" }), { ...origin, replyToId: "102" })).delivered, false);
        assert.equal((await queued(prepare({ text: "Wrong session" }), origin, "agent:fixture:main")).delivered, false);
        assert.equal((await queued({ text: "No queue source" }, origin)).delivered, false);
        assert.equal(posts.length, before);

        // A follow-up outlives the inbound dispatcher. Use the actual SDK
        // origin route, hook, renderer and adapter, not a pre-authorized DM.
        const finish = queuedOptions.queuedDeliveryCorrelations.map(c => c.begin());
        try {
          const runId = "queued-dm-question";
          await queuedOptions.onPreparedAgentRunStart({ runId });
          const prompt = { text: "Which option?", presentationTextMode: "fallback",
            channelData: { askUser: { questionId: "ask_" + "a".repeat(32) } } };
          const send = patch => routeReply({
            cfg: soloCfg, agentId: "fixture", accountId: "solo", channel, to: channel + ":22",
            replyKind: "tool", sessionKey: inboundKey, requesterSenderId: "40", runId,
            payload: prompt, mirror: false, ...patch,
          });
          const before = posts.length;
          for (const patch of [{ runId: "unrelated" }, { runId: undefined }, { requesterSenderId: "41" },
            { sessionKey: "agent:fixture:main" }]) assert.equal((await send(patch)).delivered, false);
          const sent = await send({});
          assert.ok(sent.delivered, sent.error);
          assert.deepEqual(postsSince(before), [["solo", "22", prompt.text, undefined]]);

          // Exercise the real prompt, route renderer and adapter. The Gateway
          // and Fluxer are local fixtures, including the accepted-answer receipt.
          const createAskUserTool = await bind("ask-user-tool", "createAskUserTool");
          const requested = await bind("question-channel-runtime", "handleQuestionChannelRequested");
          const resolved = await bind("question-channel-runtime", "handleQuestionChannelResolved");
          const { questionGatewayRuntime: questions } = await sdk("question-gateway-runtime");
          const { resolveOption } = questions;
          try {
            for (const scenario of ["tap", "text", "tap-reloaded", "text-reloaded"]) {
              // An unrelated reload before prompt delivery must not leave the
              // question pinned to the configuration from inbound admission.
              if (scenario === "tap-reloaded") setRuntimeConfigSnapshot({ ...soloCfg, logging: { level: "warn" } });
              const tap = scenario.startsWith("tap");
              const answers = [];
              const waiting = Promise.withResolvers();
              questions.resolveOption = async params => {
                answers.push([params.questionId, params.caller, params.optionValue, await params.authorize()]);
                return { status: "answered" };
              };
              const tool = createAskUserTool({ sessionKey: inboundKey, agentId: "fixture", runId,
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
                  const start = posts.length;
                  const sent = await send({ payload });
                  assert.ok(sent.delivered, sent.error);
                  assert.equal(posts.length, start + 1);
                  assert.match(posts.at(-1).fields.content, /Tap 1️⃣ 2️⃣ below or type your answer here/);
                  const id = payload.channelData.askUser.questionId;
                  const reactions = () => acknowledgements.filter(row => row[2] === sent.messageId && row[3] === "PUT");
                  await waitFor(() => reactions().length >= 2);
                  assert.deepEqual(reactions().map(row => row[4]), ["1️⃣", "2️⃣"]);
                  const socket = sockets.get("solo");
                  if (tap) {
                    const seq = scenario === "tap" ? 200 : 210;
                    for (const [index, user] of ["41", "40"].entries()) socket.frame({ op: 0, t: "MESSAGE_REACTION_ADD", s: seq + index,
                      d: { message_id: sent.messageId, channel_id: "22", user_id: user, emoji: { name: user === "40" ? "2️⃣" : "1️⃣" } } });
                  } else {
                    socket.message(scenario === "text" ? "801" : "802", 1, "40", false, "22", "Something else");
                  }
                  await waitFor(() => deletedQuestions.includes(sent.messageId));
                  assert.deepEqual(questionReceipts.filter(([id]) => id === sent.messageId), [[sent.messageId, "✅ Answer received."]]);
                  assert.deepEqual(answers, [[id, { channelId: channel, accountId: "solo", senderId: "40" },
                    tap ? "Second" : "Something else", true]]);
                  const receipt = { id, status: "answered", answers: { answers: { choice: [answers[0][2]] } } };
                  resolved(receipt);
                  waiting.resolve(receipt);
                } },
              });
              await tool.execute("dm-question-" + scenario, { questions: [{ id: "choice", header: "Next step",
                question: "Which option?", options: [{ label: "First" }, { label: "Second" }] }] });
            }
          } finally {
            questions.resolveOption = resolveOption;
          }
        } finally {
          for (const settle of finish) settle?.({ completed: true, visibleReplySent: true });
          setRuntimeConfigSnapshot(soloCfg);
        }
      }
    } else if (finalRouting && session.dmScope === "per-peer") {
      assert.equal((await routeFinal(soloCfg, base, "solo")).delivered, false);
      // An account-qualified peer is exact unless it names a shared identity alias.
      const count = posts.length;
      const result = await routeFinal(soloCfg, inboundKey, "solo");
      assert.equal(result.delivered, !session.identityLinks, result.error);
      assert.deepEqual(postsSince(count), session.identityLinks ? [] : [["solo", "22", "Deferred final", undefined]]);
    }
    assert.deepEqual(unexpected, []);
  } finally {
    run.abort.abort();
    await run.task;
    clearRuntimeConfigSnapshot();
    setActivePluginRegistry(createEmptyPluginRegistry(), "fluxer-dm-reset");
  }
}
// A bot can reply in an admitted turn, but cannot establish a later send.
const botCfg = structuredClone(cfg);
botCfg.channels[channel].accounts.beta.access = { bots: { allowFrom: ["40"] } };
setRuntimeConfigSnapshot(botCfg);
setActivePluginRegistry(registry, "fluxer-bot-dm-fixture");
done = false;
const botTarget = { cfg: botCfg, accountId: "beta", to: channel + ":22" };
let botProof;
const botRun = start("beta", botCfg, async ({ ctxPayload: p }, options) => {
  assert.deepEqual(options.queuedOriginReply, { source: "implicit", replyToId: "101", mode: "all" });
  assert.equal(p.CommandInterpretationSuppressed, true);
  assert.equal(p.ReplyToMode, "all", "account DM override wins over shared off");
  const toolContext = { ...buildThreadingToolContext({ config: botCfg, sessionCtx: p }), currentChatType: p.ChatType };
  await assert.rejects(plugin.actions.handleAction({ action: "search", channel, cfg: botCfg, accountId: "beta",
    agentId: "fixture", requesterAccountId: "beta", requesterSenderId: p.SenderId, toolContext,
    params: { channelId: "22", query: "needle" } }), /requires an authorized current conversation/);
  botProof = await plugin.actions.prepareSendPayload({ ctx: { cfg: botCfg, channel, accountId: "beta",
    agentId: "fixture", requesterAccountId: "beta", requesterSenderId: p.SenderId, sessionKey: p.SessionKey,
    toolContext }, to: botTarget.to, payload: { text: "Scoped bot reply" } });
  assert.ok(botProof);
  const revoked = structuredClone(botCfg);
  revoked.channels[channel].accounts.beta.access.bots.allowFrom = [];
  setRuntimeConfigSnapshot(revoked);
  try { await assert.rejects(plugin.outbound.sendPayload({ ...botTarget, payload: botProof }), { retryable: false }); }
  finally { setRuntimeConfigSnapshot(botCfg); }
  await plugin.outbound.sendPayload({ ...botTarget, payload: botProof });
});
try {
  await waitFor(botRun.connected);
  const count = posts.length;
  sockets.get("beta").message("101", 1, "40", true);
  await waitFor(() => done);
  assert.deepEqual(postsSince(count), [["beta", "22", "Scoped bot reply", undefined],
    ["beta", "22", "Automatic DM reply", "101"]]);
  await assert.rejects(plugin.outbound.sendPayload({ ...botTarget, payload: botProof }), { retryable: false });
  assert.equal(await plugin.actions.prepareSendPayload({ ctx: { cfg: botCfg, channel, accountId: "beta" },
    to: botTarget.to, payload: { text: "Not established" } }), undefined);
} finally {
  botRun.abort.abort();
  await botRun.task;
  clearRuntimeConfigSnapshot();
  setActivePluginRegistry(createEmptyPluginRegistry(), "fluxer-dm-reset");
}
// Two recipient IDs must survive native host target resolution as user targets,
// not become channel IDs. The receiving bot uses ordinary inbound DM admission.
const initiationCfg = structuredClone(cfg);
Object.assign(initiationCfg.channels[channel].accounts.alpha, {
  directory: { dms: true }, dm: { outboundRecipients: ["91", "42"], policy: "open", allowFrom: ["*"],
    behavior: { messages: { linkPreview: false } } },
});
initiationCfg.channels[channel].accounts.beta.dm.allowFrom = ["90"];
initiationCfg.channels[channel].accounts.beta.access = { bots: { allowFrom: ["90"] } };
setRuntimeConfigSnapshot(initiationCfg);
setActivePluginRegistry(registry, "fluxer-initiate-dm-fixture");
done = false;
const firstMessageId = String(1001 + posts.length);
const sender = start("alpha", initiationCfg);
const receiver = start("beta", initiationCfg, async ({ ctxPayload: p }) => {
  assert.equal(p.ChatType, "direct");
  assert.equal(p.AccountId, "beta");
  assert.equal(p.SenderId, "90");
  assert.equal(p.NativeChannelId, "24");
  assert.equal(p.SessionKey, `agent:fixture:${channel}:beta:direct:90`);
  assert.equal(p.CommandInterpretationSuppressed, true);
}, firstMessageId);
try {
  await waitFor(() => sender.connected() && receiver.connected());
  const send = (target, message, accountId = "alpha") => runMessageAction({
    cfg: initiationCfg, action: "send", defaultAccountId: accountId, params: { channel, target, message },
  });
  const count = posts.length;
  for (const [target, account] of [["@ali", "alpha"], ["@alice", "beta"], ["user:41", "alpha"], ["user:91", "beta"], ["user:*", "alpha"]]) {
    await assert.rejects(send(target, "Denied", account));
  }
  assert.deepEqual(opens, [], "inbound open access and another account's permission cannot open a DM");
  assert.deepEqual(postsSince(count), []);
  for (const id of ["91", "42"]) {
    const route = await resolveOutboundSessionRoute({ cfg: initiationCfg, plugin: nativePlugin, channel,
      accountId: "alpha", agentId: "fixture", target: "user:" + id });
    assert.equal(route.chatType, "direct");
    assert.equal(route.sessionKey, `agent:fixture:${channel}:alpha:direct:${id}`);
  }
  const first = await send("user:91", "Hello from alpha");
  assert.equal(first.sendResult.result.messageId, firstMessageId);
  assert.equal(first.sendResult.result.chatId, "24");
  assert.equal(posts.at(-1).fields.flags & 4, 4, "new user-targeted DMs inherit DM previews");
  const second = await send("user:42", "Different recipient");
  assert.equal(second.sendResult.result.chatId, "25");
  const nativeMessage = (await createOpenClawToolsAsync({
    config: initiationCfg, workspaceDir: stateDir, disablePluginTools: true, agentAccountId: "alpha",
  })).find(tool => tool.name === "message");
  assert.ok(nativeMessage);
  await nativeMessage.execute("fixture-initiate-dm", {
    action: "send", channel, target: "user:91", accountId: "alpha", message: "Same conversation",
  });
  await nativeMessage.execute("fixture-named-dm", {
    action: "send", channel, target: "@alice", accountId: "alpha", message: "By username",
  });
  assert.deepEqual(postsSince(count), [
    ["alpha", "24", "Hello from alpha", undefined], ["alpha", "25", "Different recipient", undefined],
    ["alpha", "24", "Same conversation", undefined], ["alpha", "25", "By username", undefined],
  ]);
  assert.deepEqual([...new Set(opens.map(p => p.recipient_id))], ["91", "42"]);
  // Neither a changed provider participant nor a revocation during the
  // final provider GET may redirect or release an already prepared post.
  const testSend = { cfg: initiationCfg, accountId: "alpha", to: "user:91", text: "Must not send" };
  const n = opens.length;
  await assert.rejects(plugin.outbound.sendText({ ...testSend, assertDirectAdapterHandoff() { throw Error("Host denied"); } }));
  assert.equal(opens.length, n);
  for (const response of [
    () => new Response("sensitive", { status: 403 }),
    () => new Response(null, { status: 404 }),
    () => Response.json({ id: "24", type: 1, recipients: [{ id: "42" }] }),
  ]) {
    onInitiatedLookup = response;
    const before = opens.length;
    await assert.rejects(plugin.outbound.sendText(testSend), {
      name: "PlatformMessageNotDispatchedError", retryable: false,
      message: "Fluxer DM participant could not be verified.",
    });
    assert.equal(opens.length, before + 1);
    assert.equal(posts.length, count + 4);
  }
  onInitiatedLookup = () => {
    const changed = structuredClone(initiationCfg);
    changed.channels[channel].accounts.alpha.dm.outboundRecipients = [];
    setRuntimeConfigSnapshot(changed);
    return Response.json(initiatedChannel("alpha", "24"));
  };
  await assert.rejects(plugin.outbound.sendText(testSend), { retryable: false });
  onInitiatedLookup = undefined;
  setRuntimeConfigSnapshot(initiationCfg);
  assert.equal(posts.length, count + 4);
  const firstPost = posts[count];
  sockets.get("beta").message(firstMessageId, 1, "90", true, firstPost.target, firstPost.fields.content);
  await waitFor(() => done);
  assert.deepEqual(postsSince(count + 4), [["beta", "24", "Automatic DM reply", firstMessageId]]);
  assert.equal(posts.at(-1).fields.flags & 4, 4, "automatic DM replies suppress link previews by default");
  assert.deepEqual(unexpected, []);
} finally {
  sender.abort.abort();
  receiver.abort.abort();
  await Promise.allSettled([sender.task, receiver.task]);
  clearRuntimeConfigSnapshot();
  setActivePluginRegistry(createEmptyPluginRegistry(), "fluxer-dm-reset");
}
console.log("OpenClaw " + version + " native DM initiation, receiver first reply, scoped transcript routing, and queue/adapter authorization smoke passed (mock Fluxer)");

// Use the real inbound context and native message tool, including Core's fallback
// when the plugin omits ReplyToMode. Only the Fluxer network is simulated.
for (const [index, [base, override]] of [
  ["off"], ["all", "off"], ["off", "first"], ["off", "all"], ["first"], [undefined],
].entries()) {
  const config = structuredClone(cfg);
  const account = config.channels[channel].accounts.alpha;
  account.behavior.messages = base ? { replyToMode: base } : {};
  if (override) account.communities = { "30": { channels: {
    "20": { behavior: { messages: { replyToMode: override } } },
  } } };
  if (index === 0) {
    config.channels[channel].accounts.beta.behavior = { requireMention: false, messages: { linkPreview: true } };
    account.access.channelIds.push("26", "27", "28");
    account.communities = { "30": {
      behavior: { messages: { linkPreview: false } },
      categories: { "80": { behavior: { messages: { linkPreview: true } } } },
      channelTypes: { voice: { behavior: { messages: { linkPreview: true } } } },
    } };
  }
  if (index === 1) {
    account.communities["30"].behavior = { messages: { linkPreview: false } };
    account.communities["30"].channels["20"].behavior.messages.linkPreview = true;
  }
  setActivePluginRegistry(registry, "fluxer-community-fixture");
  setRuntimeConfigSnapshot(config);
  done = false;
  const id = String(301 + index);
  let communityKey;
  const expected = override ?? base;
  const run = start("alpha", config, async ({ ctxPayload: p }, options) => {
    communityKey = p.SessionKey;
    assert.equal(p.ChatType, "channel");
    // Use the source-owned target that reached Core, not a prefilled payload.
    assert.deepEqual(options?.queuedOriginReply, expected === "off" ? undefined :
      { source: "implicit", replyToId: id, mode: expected ?? "all" });
    if (finalRouting) {
      const routeReply = await bind("route-reply", "routeReply");
      const count = posts.length;
      const routed = await routeReply({
        cfg: config, channel, accountId: p.AccountId, agentId: "fixture", sessionKey: p.SessionKey,
        to: channel + ":20", currentMessageId: id, replyKind: "final", mirror: false,
        payload: { text: "Queued answer" }, implicitReply: options?.queuedOriginReply,
      });
      assert.equal(routed.delivered, true, routed.error);
      const reference = routesQueuedOrigin && expected !== "off" ? id : undefined;
      assert.deepEqual(postsSince(count), [["alpha", "20", "Queued answer", reference]]);
    }
    // A continuation can lack the turn's resolved scope. Core's account
    // resolver gets a chat type but no guild/channel metadata.
    assert.equal(resolveReplyToMode(config, channel, p.AccountId, "channel"), base ?? "all");
    assert.equal(resolveReplyToMode(config, channel, p.AccountId, "direct"), "off");
    const eventId = "b5052375-705e-4e31-b18a-922f0d555211";
    const transport = (replyToId, replyToIsExplicit) =>
      plugin.threading.resolveReplyTransport({ cfg: config, accountId: p.AccountId, replyToId, replyToIsExplicit });
    assert.deepEqual(transport(eventId, false), { replyToId: null });
    assert.equal(transport(eventId, true), null);
    assert.equal(transport(id, false), null);
    assert.equal(transport(id, true), null);
    if (finalRouting && base === "first") {
      const routeReply = await bind("route-reply", "routeReply");
      for (const [currentMessageId, deferred] of [[eventId, false], [eventId, true], [id, false], [id, true]]) {
        const count = posts.length;
        const routed = await routeReply({
          cfg: config, channel, accountId: p.AccountId, agentId: "fixture", sessionKey: p.SessionKey,
          to: channel + ":20", currentMessageId, replyKind: "final", mirror: false,
          payload: { text: "Routed", ...(!deferred && { replyToId: currentMessageId }) },
          ...(deferred && { implicitReply: { mode: "all", replyToId: currentMessageId } }),
        });
        assert.equal(routed.delivered, true, routed.error);
        const reference = currentMessageId === id && (!deferred || routesQueuedOrigin) ? id : undefined;
        assert.deepEqual(postsSince(count), [["alpha", "20", "Routed", reference]]);
      }
    }
    for (const anchor of [id, eventId, eventId + ":readmission-1", undefined]) {
      // A fresh internal event lacks the original inbound override.
      const turnMode = anchor === id ? p.ReplyToMode : undefined;
      const ReplyToMode = turnMode ?? resolveReplyToMode(config, channel, p.AccountId, p.ChatType);
      const sessionCtx = { ...p, ReplyToMode, MessageSid: anchor, MessageSidFull: anchor,
        ...(anchor !== id && { InternalTurnSource: "event", InputProvenance: { kind: "internal_system", sourceTool: "plugin" } }),
      };
      const context = buildThreadingToolContext({ config, sessionCtx, hasRepliedRef: { value: false } });
      assert.equal(context.currentMessageId, anchor === id ? id : undefined);
      assert.equal(context.currentChannelId, p.OriginatingTo);
      assert.equal(context.replyToMode, ReplyToMode);
      const runId = "community-" + id + "-" + anchor;
      const sessionId = "session-" + runId;
      // Internal session events have no inbound message-action capability.
      const token = anchor === id ? mint({ agentId: "fixture", sessionId, sessionKey: p.SessionKey, runId,
        requesterAccountId: p.AccountId, requesterSenderId: p.SenderId,
        toolContext: { ...context, currentChatType: p.ChatType } }) : undefined;
      try {
        const tool = (await createOpenClawToolsAsync({
          config, disablePluginTools: true, workspaceDir: stateDir, runId, sessionId,
          agentSessionKey: p.SessionKey, runSessionKey: p.SessionKey, requesterAgentIdOverride: "fixture",
          agentChannel: channel, agentAccountId: p.AccountId, agentTo: p.OriginatingTo,
          currentChannelId: context.currentChannelId, currentMessageId: context.currentMessageId,
          replyToMode: context.replyToMode, hasRepliedRef: context.hasRepliedRef,
          currentChatType: p.ChatType, requesterSenderId: p.SenderId, messageActionTurnCapability: token,
        })).find(tool => tool.name === "message");
        if (anchor === id && index === 0) await checkSearch(tool, "20", config, p, context);
        const send = (message, replyTo) => tool.execute(runId + message, {
          action: "send", message, ...(replyTo && { replyTo }),
        });
        const count = posts.length;
        await send("Implicit");
        assert.equal(posts.at(-1).fields.flags & 4, index === 1 ? 0 : 4, "tool sends inherit community and channel previews");
        assert.deepEqual(postsSince(count), [["alpha", "20", "Implicit", anchor === id && expected !== "off" ? id : undefined]]);
        assert.equal(p.ReplyToMode, expected);
        if (anchor === id && (expected === "first" || expected === "all")) {
          await send("Second");
          assert.deepEqual(postsSince(count + 1), [["alpha", "20", "Second", expected === "first" ? undefined : id]]);
        }
        if (expected === "off" && (anchor === id || anchor === eventId)) {
          await send("Explicit", "123");
          assert.deepEqual(postsSince(count + 1), [["alpha", "20", "Explicit", "123"]]);
          await assert.rejects(send("Invalid", "invalid-id"), /Invalid Fluxer reply ID/);
          assert.equal(posts.length, count + 2);
        }
      } finally { if (token) revoke(token); }
    }
  }, id);
  const other = index === 0 ? start("beta", config, async () => {}, "399") : undefined;
  try {
    await waitFor(() => run.connected() && (!other || other.connected()));
    sockets.get("alpha").frame({ op: 0, t: "MESSAGE_CREATE", s: Number(id), d: {
      id, guild_id: "30", channel_id: "20", channel_type: 0, type: 0,
      author: { id: "40" }, content: "Hello in channel", mentions: [],
    } });
    await waitFor(() => done);
    assert.equal(posts.at(-1).fields.flags & 4, index === 1 ? 0 : 4, "automatic reply follows the same scope");
    if (index === 0) {
      const text = "Visit https://example.org/";
      const post = async (accountId, target, expectedFlag, cfg = config) => {
        await plugin.outbound.sendText({ cfg, accountId, to: channel + ":" + target, text, sessionKey: communityKey });
        const last = posts.at(-1);
        assert.deepEqual([last.accountId, last.target, last.fields.content, last.fields.flags & 4],
          [accountId, target, text, expectedFlag]);
      };
      await post("alpha", "20", 4);
      await post("alpha", "26", 4); // Same session, different community, default off.
      const optIn = structuredClone(config);
      optIn.channels[channel].accounts.alpha.outbound = { linkPreview: true };
      await post("alpha", "26", 0, optIn);
      await post("alpha", "20", 4, optIn);
      await post("alpha", "27", 0); // Category opt-in.
      await post("alpha", "28", 0); // Voice chat opt-in.
      await post("beta", "20", 0); // Same destination, different bot.
      const veto = structuredClone(config);
      veto.channels[channel].accounts.alpha.outbound = { linkPreview: false };
      await post("alpha", "27", 4, veto);
      await assert.rejects(post("alpha", "29", 0), /outside configured channel/);
      const fetchChannel = globalThis.fetch;
      let reads = 0;
      globalThis.fetch = (url, init) => {
        if (new URL(url).pathname === "/api/v1/channels/27" && ++reads === 2) {
          return new Response(null, { status: 503 }); // Optional metadata, not authorization.
        }
        return fetchChannel(url, init);
      };
      try { await post("alpha", "27", 4); } finally { globalThis.fetch = fetchChannel; }
      done = false;
      sockets.get("beta").frame({ op: 0, t: "MESSAGE_CREATE", s: 399, d: {
        id: "399", guild_id: "30", channel_id: "20", channel_type: 0, type: 0,
        author: { id: "40" }, content: "Hello beta", mentions: [],
      } });
      await waitFor(() => done);
      assert.equal(posts.at(-1).accountId, "beta");
      assert.equal(posts.at(-1).fields.flags & 4, 0, "another bot's automatic reply is unaffected");
    }
    if (finalRouting && index <= 2) {
      const routePreparedReply = await bind("route-reply", "routePreparedReply");
      const { createStructuredOutboundPayloadPlan } = await sdk("channel-outbound");
      const text = "Background https://example.org/";
      const hook = registry.typedHooks.find(h => h.hookName === "reply_payload_sending").handler;
      const prepare = payload => hook({ kind: "final", channel, sessionKey: communityKey, payload },
        { channelId: channel, accountId: "alpha", sessionKey: communityKey, conversationId: channel + ":20" });
      for (const payload of [{}, { text: " " }, { text, mediaUrls: ["a", "b"] }, { text, mediaUrl: "a", audioAsVoice: true }]) {
        assert.equal(await prepare(payload), undefined, "leave empty and media delivery to the host");
      }
      if (index === 2) assert.equal(await prepare({ text }), undefined, "default previews preserve native splitting");
      const [plan] = createStructuredOutboundPayloadPlan([{ text }]);
      const reply = await routePreparedReply({ cfg: config, channel, accountId: "alpha", agentId: "fixture",
        sessionKey: communityKey, replyKind: "final", plan, to: channel + ":20", mirror: false,
        assertCurrent() {}, beforeDeliver: async () => {} });
      assert.equal(reply.delivered, true, reply.error);
      assert.equal(posts.at(-1).fields.content, text);
      assert.equal(posts.at(-1).fields.flags & 4, index === 1 ? 0 : 4, "background final respects community and channel previews");
      const count = posts.length;
      const [longPlan] = createStructuredOutboundPayloadPlan([{ text: "https://example.org/" + "x".repeat(4200), replyToId: id }]);
      const split = await routePreparedReply({ cfg: config, channel, accountId: "alpha", agentId: "fixture",
        sessionKey: communityKey, replyKind: "final", plan: longPlan, to: channel + ":20", mirror: false,
        assertCurrent() {}, beforeDeliver: async () => {} });
      assert.equal(split.delivered, true, split.error);
      assert.deepEqual(postsSince(count).map(p => p[3]), [id, id], "explicit reply links survive splitting");
      assert.deepEqual(posts.slice(count).map(p => p.fields.flags & 4), index === 1 ? [0, 0] : [4, 4]);
      if (index === 0) {
        for (const replyToMode of ["first", "all"]) {
          const start = posts.length;
          const { payload } = await prepare({ text: "abcde".repeat(12) });
          await plugin.outbound.sendPayload({ cfg: config, accountId: "alpha", to: channel + ":20", payload,
            replyToId: id, replyToIdSource: "implicit", replyToMode, formatting: { textLimit: 30 } });
          assert.deepEqual(postsSince(start).map(p => p[3]), [id, replyToMode === "all" ? id : undefined]);
          assert.deepEqual(posts.slice(start).map(p => p.fields.flags & 4), [4, 4]);
        }
      }
    }
    if (index === 0) {
      await assert.rejects(searchAfterTurn(), /requires an authorized community text channel/);
      await finishDelayedSearch();
    }
    assert.deepEqual(unexpected, []);
  } finally {
    run.abort.abort();
    other?.abort.abort();
    await Promise.all([run.task, other?.task]);
    clearRuntimeConfigSnapshot();
    setActivePluginRegistry(createEmptyPluginRegistry(), "fluxer-community-reset");
  }
}
// A config snapshot can change before the gateway replaces the transport.
// Removing the outbound opt-in must not revive the startup preview default.
{
  const fresh = structuredClone(cfg);
  fresh.channels[channel].accounts.alpha.behavior.messages.linkPreview = false;
  const startup = structuredClone(fresh);
  startup.channels[channel].accounts.alpha.outbound = { linkPreview: true };
  const flags = [];
  setActivePluginRegistry(registry, "fluxer-preview-reload");
  for (const [id, direct] of [["4011", true], ["4012", false]]) {
    setRuntimeConfigSnapshot(startup);
    done = false;
    const run = start("alpha", startup, async () => {}, id);
    try {
      await waitFor(run.connected);
      setRuntimeConfigSnapshot(fresh);
      const socket = sockets.get("alpha");
      if (direct) socket.message(id, 1);
      else socket.frame({ op: 0, t: "MESSAGE_CREATE", s: Number(id), d: {
        id, guild_id: "30", channel_id: "20", channel_type: 0, type: 0,
        author: { id: "40" }, content: "Hello after reload", mentions: [],
      } });
      await waitFor(() => done);
      assert.equal(posts.at(-1).fields.content, "Automatic DM reply");
      flags.push(posts.at(-1).fields.flags & 4);
      if (!direct) {
        for (const config of [fresh, startup]) {
          setRuntimeConfigSnapshot(config);
          await plugin.outbound.sendPoll({ cfg: config, accountId: "alpha", to: "20", silent: true,
            poll: { question: "When?", options: ["Now", "Later"] }, content: "Visit https://example.org/" });
          flags.push(posts.at(-1).fields.flags);
        }
      }
    } finally {
      run.abort.abort();
      await run.task;
      clearRuntimeConfigSnapshot();
    }
  }
  setActivePluginRegistry(createEmptyPluginRegistry(), "fluxer-preview-reset");
  assert.deepEqual(flags, [4, 4, 4100, 4096], "reloaded previews: DM, community, silent poll, opted-in silent poll");
}
// A different destination on the same account must not inherit community 30.
{
  const config = structuredClone(cfg);
  const account = config.channels[channel].accounts.alpha;
  account.access.channelIds.push("26");
  account.behavior.messages = { linkPreview: true };
  account.communities = { "30": { behavior: { messages: { linkPreview: false } } } };
  setActivePluginRegistry(registry, "fluxer-community-scope");
  setRuntimeConfigSnapshot(config);
  done = false;
  const run = start("alpha", config, async () => {}, "400");
  try {
    await waitFor(run.connected);
    sockets.get("alpha").frame({ op: 0, t: "MESSAGE_CREATE", s: 400, d: {
      id: "400", guild_id: "31", channel_id: "26", channel_type: 0, type: 0,
      author: { id: "40" }, content: "Hello in another community", mentions: [],
    } });
    await waitFor(() => done);
    assert.equal(posts.at(-1).target, "26");
    assert.equal(posts.at(-1).fields.flags & 4, 0, "automatic replies in other communities are unaffected");
  } finally {
    run.abort.abort();
    await run.task;
    clearRuntimeConfigSnapshot();
    setActivePluginRegistry(createEmptyPluginRegistry(), "fluxer-community-reset");
  }
}
console.log("Native community message-tool reply modes and account fallback passed (mock Fluxer)");

// Real SDK binding, account-qualified parent key, context and reply delivery.
// The thread is not on the channel allowlist: only its verified parent is.
{
  const config = structuredClone(cfg);
  config.bindings = [{ agentId: "fixture", match: { channel, accountId: "alpha", peer: { kind: "channel", id: "20" } } }];
  config.channels[channel].accounts.alpha.access.channelIds.push("27");
  let threadContext;
  let threadPatch = {};
  let guildPatch = {};
  setActivePluginRegistry(registry, "fluxer-thread-fixture");
  setRuntimeConfigSnapshot(config);
  const prior = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const { pathname } = new URL(url);
    const rows = {
      "/api/v1/channels/70": { id: "70", guild_id: "30", type: 11, parent_id: "20",
        thread_metadata: { archived: false, locked: false, create_timestamp: "2026-10-10T12:00:00Z" } },
      "/api/v1/channels/20": { id: "20", guild_id: "30", type: 0, permission_overwrites: [] },
      "/api/v1/channels/20/messages/70": { id: "70", channel_id: "20", type: 0, content: "Topic", author: { id: "40" } },
      "/api/v1/guilds/30": { id: "30", owner_id: "88", roles: [{ id: "30", permissions: String(66560n | (1n << 38n)) }] },
      "/api/v1/guilds/30/members/@me": { user: { id: "90" }, roles: [] },
      "/api/v1/guilds/30/members/40": { user: { id: "40" }, roles: [] },
    };
    Object.assign(rows["/api/v1/channels/70"], threadPatch);
    Object.assign(rows["/api/v1/guilds/30"], guildPatch);
    if (init.method === "GET" && Object.hasOwn(rows, pathname)) return Response.json(rows[pathname]);
    return prior(url, init);
  };
  done = false;
  const count = posts.length;
  const run = start("alpha", config, async ({ ctxPayload: p }) => {
    threadContext = p;
    assert.equal(p.ParentSessionKey, "agent:fixture:fluxer-for-openclaw:channel:alpha-20");
    assert.equal(p.SessionKey, "agent:fixture:fluxer-for-openclaw:channel:alpha-70-created-" + Date.parse("2026-10-10T12:00:00Z"));
    assert.equal(p.MessageThreadId, "70");
    assert.equal(p.ThreadParentId, "20");
    assert.equal(p.ThreadStarterBody, "Topic");
  }, "501");
  try {
    await waitFor(run.connected);
    sockets.get("alpha").frame({ op: 0, t: "MESSAGE_CREATE", s: 501, d: {
      id: "501", guild_id: "30", channel_id: "70", channel_type: 11, type: 0,
      author: { id: "40" }, content: "Discuss", mentions: [],
    } });
    await waitFor(() => done);
    assert.deepEqual(postsSince(count), [["alpha", "70", "Automatic DM reply", "501"]]);
    const metadata = { archived: false, locked: false, create_timestamp: "2026-10-10T12:00:00Z" };
    await checkCoreDelivery(config, threadContext, [
      { type: 12 }, { type: 10 },
      ...[{ archived: true }, { locked: true }, { create_timestamp: "2026-10-11T12:00:00Z" }]
        .map(fields => ({ thread_metadata: { ...metadata, ...fields } })),
    ].map(patch => () => {
      threadPatch = patch;
      return () => { threadPatch = {}; };
    }));
    const ctx = { cfg: config, accountId: "alpha", to: "70", sessionKey: threadContext.SessionKey,
      assertDirectAdapterHandoff() {}, text: "Direct thread address" };
    await plugin.outbound.sendText(ctx);
    assert.deepEqual(postsSince(count + 3), [["alpha", "70", ctx.text, undefined]]);
    const denied = { name: "PlatformMessageNotDispatchedError", retryable: false };
    // Sending to the parent with thread context is never a valid fallback.
    const beforeDenied = posts.length;
    for (const to of ["20", "27"]) {
      await assert.rejects(plugin.outbound.sendText({ ...ctx, to, threadId: "70" }), denied);
    }
    await assert.rejects(plugin.outbound.sendText({ ...ctx, to: "26" }), /outside configured channel/);
    const unbound = structuredClone(config);
    unbound.bindings = [];
    unbound.agents.list = [{ id: "fixture" }, { id: "other" }];
    setRuntimeConfigSnapshot(unbound);
    try {
      await assert.rejects(plugin.outbound.sendText(ctx), denied);
    } finally { setRuntimeConfigSnapshot(config); }
    assert.equal(posts.length, beforeDenied);

    // In a message action the session can identify the caller, not the
    // destination. An explicitly addressed channel is not a thread reply.
    const source = threadContext;
    const context = buildThreadingToolContext({ config, sessionCtx: source, hasRepliedRef: { value: false } });
    const tool = (await createOpenClawToolsAsync({
      config, disablePluginTools: true, workspaceDir: stateDir, runId: "thread-cross", sessionId: "thread-session",
      agentSessionKey: source.SessionKey, runSessionKey: source.SessionKey, requesterAgentIdOverride: "fixture",
      agentChannel: channel, agentAccountId: source.AccountId, agentTo: source.OriginatingTo,
      currentChannelId: context.currentChannelId, currentMessageId: context.currentMessageId,
      currentThreadTs: context.currentThreadTs, replyToMode: context.replyToMode, hasRepliedRef: context.hasRepliedRef,
      currentChatType: source.ChatType, requesterSenderId: source.SenderId,
    })).find(tool => tool.name === "message");
    const startPosts = posts.length;
    const send = { action: "send", channel, accountId: "alpha" };
    await tool.execute("explicit-cross-channel", { ...send, target: channel + ":27", message: "Other allowed channel" });
    await tool.execute("explicit-parent", { ...send, target: channel + ":20", message: "Chosen parent", filePath: fixtureFile });
    assert.deepEqual(postsSince(startPosts), [
      ["alpha", "27", "Other allowed channel", undefined], ["alpha", "20", "Chosen parent", undefined],
    ]);
    assert.deepEqual(posts.at(-1).bytes, await readFile(fixtureFile));

    guildPatch = { message_history_cutoff: "2026-01-01T10:00:00Z" };
    await assert.rejects(plugin.outbound.sendText(ctx), denied);
    guildPatch = {};
    let dispatches = 0;
    const beforeSplit = posts.length;
    await assert.rejects(plugin.outbound.sendPayload({
      ...ctx, payload: { text: "X".repeat(4200) },
      onPlatformSendDispatch() {
        if (++dispatches === 2) guildPatch = { roles: [{ id: "30", permissions: "66560" }] };
      },
    }));
    assert.equal(dispatches, 2);
    assert.deepEqual(posts.slice(beforeSplit).map(row => row.target), ["70"]);
    assert.deepEqual(unexpected, []);
  } finally {
    run.abort.abort();
    await run.task;
    globalThis.fetch = prior;
    clearRuntimeConfigSnapshot();
    setActivePluginRegistry(createEmptyPluginRegistry(), "fluxer-thread-reset");
  }
  console.log("Native thread binding, parent fork inputs and thread-only delivery passed (mock Fluxer)");
}
