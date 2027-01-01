import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setImmediate, setTimeout as delay } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { callSettings, createCall } from "../src/share-call.ts";
import { decodePacket, openCapture } from "../src/share-media.ts";
import { acceptsChannel, configurationError, dispatchInbound, resolveChannelAccount } from "../src/channel.ts";
import { channel } from "../src/identity.ts";

const voiceCall = { enabled: true, communityId: "11", channelId: "22", agentId: "demo", mediaOrigin: "wss://rtc.invalid" };
function voiceAccount() {
  return { enabled: true, origin: "https://fluxer.invalid", token: "fixture", access: { communityIds: ["11"] },
    voiceCall: { ...voiceCall, screenShare: { enabled: true } } };
}
const policy = { guildId: "11", channelId: "22", agentId: "demo", mediaOrigin: "wss://rtc.invalid", screenShare: true };
const targetId = "A".repeat(32);
const noop = () => {};
function fixture(t: TestContext, speech = false) {
  const events: string[] = [];
  const lifetime = new AbortController();
  const finished = Promise.withResolvers<boolean>();
  const state = { participants: ["user_44_pc"], update: noop, detached: false, endpoint: "https://rtc.invalid", valid: true, fail: noop, closeTab: noop, wait: false,
    session: "one", reject: false, hold: false, waitForFrame: Promise.withResolvers<void>() };
  const wire = new EventEmitter();
  function dispatch(type: string, data: object) {
    wire.emit("dispatch", { shardId: 0, payload: { op: 0, t: type, d: { guild_id: "11", channel_id: "22",
      user_id: "99", self_mute: true, session_id: "one", connection_id: "conn", ...data } } });
  }
  const shard = {
    get session() { return state.session; },
    send({ op, d }) {
      assert.equal(op, 4);
      assert.ok((speech || d.self_mute) && !d.self_video && d.mutation_id);
      if (state.reject) return dispatch("VOICE_STATE_ACK", { mutation_id: d.mutation_id, error_code: 1 });
      if (!d.connection_id) {
        events.push("join");
        dispatch("VOICE_SERVER_UPDATE", { endpoint: state.endpoint, token: "secret" });
      } else {
        assert.equal(d.connection_id, "conn");
        if (speech && d.channel_id) events.push([d.self_mute, d.self_stream].join(":"));
        events.push(d.channel_id === null ? "leave" : d.self_stream ? "announce" : "stop");
        dispatch("VOICE_STATE_UPDATE", d);
      }
    },
  };
  const gateway = Object.assign(wire, { getShard: () => shard, getShardCount: () => 1 });
  const bridge = {
    async capture(_signal, check, fail) {
      check();
      state.closeTab = fail;
      return { targetId, close: () => events.push("close"), take: () => Buffer.from("data") };
    },
    async media(fail) {
      state.fail = fail;
      return {
        async play(_pcm, signal) {
          signal.throwIfAborted();
          events.push("audio");
          if (state.hold) {
            state.waitForFrame.resolve();
            await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
            signal.throwIfAborted();
          }
        },
        async connect(url, token) {
          assert.equal(url, "wss://rtc.invalid/");
          assert.equal(token, "secret");
          events.push("connect");
          dispatch("VOICE_STATE_UPDATE", { self_stream: false });
        },
        watchParticipants(cb) {
          state.update = cb;
          cb(state.participants.values());
          return () => { state.detached = true; };
        },
        async disconnect() { events.push("disconnect"); },
        async publish() {
          events.push("publish");
          return {
            async frame(_jpeg, check) {
              if (state.wait) {
                state.waitForFrame.resolve();
                while (state.hold) await setImmediate();
              }
              check();
              events.push("frame");
            },
            async close() { events.push("unpublish"); },
          };
        },
      };
    },
  };
  function create(voice = {}, resolve = async (id: string) => id !== "77", settings = policy) {
    const call = createCall(gateway, "99", settings, lifetime.signal, bridge,
      () => assert.ok(state.valid), finished.resolve, 500, voice, resolve);
    t.after(async () => { state.hold = false; await call.leave(); });
    return call;
  }
  return { create, events, state, lifetime, gateway, bridge, dispatch, done: finished.promise };
}

test("join, publish, stop, restart and leave share one muted connection without destroying the chat gateway", async t => {
  const f = fixture(t);
  const call = f.create();
  assert.equal((await call.run("join", noop)).phase, "joined");
  assert.deepEqual(await call.run("start", noop), { phase: "sharing", targetId });
  await assert.rejects(call.run("start", noop));
  assert.equal((await call.run("stop", noop)).phase, "joined");
  f.state.closeTab();
  await call.run("start", noop);
  assert.equal(await call.leave(), true);
  assert.deepEqual(f.events, ["join", "connect", "publish", "announce", "frame", "close", "unpublish", "stop",
    "publish", "announce", "frame", "close", "unpublish", "leave", "disconnect"]);
  assert.equal(f.gateway.listenerCount("dispatch"), 0);
});

for (const reason of ["close", "error", "resumed", "session", "revoke", "tab", "shutdown", "rtc", "policy"]) {
  test("silent share stops on " + reason, { timeout: 3500 }, async t => {
    const f = fixture(t);
    const call = f.create();
    await call.run("start", noop);
    if (reason === "session") f.state.session = "two";
    else if (reason === "policy") f.state.valid = false;
    else if (reason === "revoke") f.dispatch("VOICE_STATE_UPDATE", { self_stream: false });
    else if (reason === "tab") f.state.closeTab();
    else if (reason === "rtc") f.state.fail();
    else if (reason === "shutdown") f.lifetime.abort();
    else f.gateway.emit(reason);
    const confirmed = await f.done;
    assert.equal(confirmed, ["revoke", "tab", "rtc", "policy"].includes(reason));
    assert.equal(f.events.includes("leave"), confirmed);
    assert.equal(f.events.filter(x => x === "frame").length, 1);
    assert.equal(f.events.at(-1), "disconnect");
  });
}

test("a frame still decoding when stopped is never captured", async t => {
  const f = fixture(t);
  const call = f.create();
  await call.run("start", noop);
  f.state.wait = f.state.hold = true;
  await f.state.waitForFrame.promise;
  await call.run("stop", noop);
  f.state.hold = false;
  await setImmediate();
  assert.equal(f.events.filter(x => x === "frame").length, 1);
});

for (const endpoint of ["wss://wrong.invalid", "ws://rtc.invalid", "wss://name:password@rtc.invalid"]) {
  test("reject a mismatched or insecure media endpoint: " + endpoint, async t => {
    const f = fixture(t);
    f.state.endpoint = endpoint;
    await assert.rejects(f.create().run("start", noop), /Voice action failed/);
    assert.deepEqual(f.events, ["join", "leave", "disconnect"]);
  });
}

test("voice refusal never starts media", async t => {
  const f = fixture(t);
  f.state.reject = true;
  await assert.rejects(f.create().run("join", noop));
  assert.deepEqual(f.events, ["disconnect"]);
});

test("aborting an in-flight publish fences its first frame and a competing action", async t => {
  const f = fixture(t);
  const call = f.create();
  const abort = new AbortController();
  f.state.wait = f.state.hold = true;
  const action = call.run("start", noop, abort.signal);
  await f.state.waitForFrame.promise;
  await assert.rejects(call.run("join", noop));
  abort.abort();
  await assert.rejects(action);
  f.state.hold = false;
  await setImmediate();
  assert.ok(!f.events.includes("frame"));
});

function packet(n: number) {
  const header = Buffer.from(JSON.stringify({ url: "about:blank" }));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(header.length);
  return Buffer.concat([size, header, Buffer.from([255, 216, n])]);
}
test("reject malformed headers and non-JPEG data", () => {
  for (const data of [Buffer.alloc(1), Buffer.alloc(10), packet(1).fill(0, packet(1).length - 3), packet(1).fill(255, 0, 4)]) {
    assert.throws(() => decodePacket(data));
  }
});
for (const mode of ["success", "navigation", "wrong tab", "wrong ticket", "early frame", "revoked"]) {
  test("managed host tab: " + mode, async () => {
    let stopped = 0, failed = 0;
    const controller = new AbortController();
    const socket: any = { close: () => { stopped++; } };
    const viewer = address => {
      assert.match(address, /^ws:\/\/127\.0\.0\.1:18789\/browser\/screencast\?token=[a-f]{48}$/);
      queueMicrotask(() => {
        if (mode === "early frame") socket.onmessage({ data: new ArrayBuffer(8) });
        socket.onmessage({ data: JSON.stringify({ type: "ready", targetId: mode === "wrong tab" ? "other" : targetId }) });
        for (const n of [1, 2]) socket.onmessage({ data: Uint8Array.from(packet(n)).buffer });
      });
      return socket;
    };
    const promise = openCapture("ws://127.0.0.1:18789", async (method, options, params, authority) => {
      assert.equal(method, "browser.request");
      assert.deepEqual(options, { timeoutMs: 14000 });
      assert.deepEqual(authority.scopes, ["operator.admin"]);
      assert.equal(authority.signal.aborted, false);
      assert.equal(params.method, "POST");
      assert.equal(params.target, "host");
      assert.equal(params.query.profile, "openclaw");
      if (params.path === "/tabs/open") {
        assert.equal(params.tabScope.sessionKey, "agent:demo:main");
        assert.deepEqual(params.body, { url: "about:blank", managedOnly: true });
        return { targetId, resolvedProfile: "openclaw" };
      }
      if (params.path === "/act") {
        assert.deepEqual(params.body, { kind: "resize", targetId, width: 1920, height: 1080 });
        return { ok: true, targetId };
      }
      assert.equal(params.path, "/screencast");
      assert.deepEqual(params.body, { targetId, maxWidth: 1920, maxHeight: 1080, quality: 90 });
      return { targetId, wsPath: mode === "wrong ticket" ? "//elsewhere" : "/browser/screencast?token=" + "a".repeat(48) };
    }, viewer, controller.signal, noop, () => { failed++; }, "agent:demo:main");
    if (mode === "success" || mode === "navigation" || mode === "revoked") {
      const capture = await promise;
      assert.deepEqual(capture.take(), Buffer.from([255, 216, 2]));
      assert.equal(capture.take(), undefined);
      if (mode === "navigation") {
        socket.onmessage({ data: Uint8Array.from(packet(3)).buffer });
        socket.onmessage({ data: JSON.stringify({ type: "meta", targetId, navigated: true }) });
        assert.equal(capture.take(), undefined);
        socket.onmessage({ data: Uint8Array.from(packet(4)).buffer });
        assert.deepEqual(capture.take(), Buffer.from([255, 216, 4]));
      }
      if (mode !== "revoked") controller.abort();
      else socket.onclose({ code: 4006 });
      assert.equal(failed, mode === "revoked" ? 1 : 0);
    } else await assert.rejects(promise);
    assert.equal(stopped, mode === "wrong ticket" ? 0 : 1);
  });
}

for (const mode of ["denied", "aborted"]) {
  test("native request: " + mode + " never opens a viewer or retries", async () => {
    const controller = new AbortController();
    const paths = [];
    let viewers = 0;
    await assert.rejects(openCapture("ws://127.0.0.1:18789", async (_method, _options, params) => {
      paths.push(params.path);
      if (mode === "denied") throw new Error("sensitive details");
      controller.abort();
      return { targetId, resolvedProfile: "openclaw" };
    }, () => { viewers++; throw new Error("unexpected viewer"); }, controller.signal, noop, noop, "agent:demo:main"),
    { message: "Browser capture unavailable" });
    await setImmediate();
    assert.deepEqual(paths, ["/tabs/open"]);
    assert.equal(viewers, 0);
  });
}

let sdk = false;
try { import.meta.resolve("openclaw/plugin-sdk/channel-actions"); sdk = true; } catch { /* optional peer */ }
test("call requires its own opt-in, agent and both access filters, independent of message senders", () => {
  const settings = (overrides: object) => callSettings(resolveChannelAccount({
    channels: { [channel]: { accounts: { demo: { ...voiceAccount(), ...overrides } } } },
  }, "demo"), "demo");
  for (const access of [{ communityIds: [] }, { channelIds: [] }, { communityIds: ["12"], channelIds: ["22"] },
    { communityIds: ["11"], channelIds: ["23"] }]) assert.equal(settings({ access }), undefined);
  for (const patch of [{ enabled: false }, { enabled: undefined }, { agentId: undefined }, { agentId: "other" }]) {
    assert.equal(settings({ voiceCall: { ...voiceAccount().voiceCall, ...patch } }), undefined);
  }
  assert.equal(settings({ agentId: "other" }), undefined);
  assert.equal(settings({ access: { communityIds: ["11"], channelIds: ["22"], channelAllowFrom: { "22": [] } } })?.screenShare, true);
  const shareOnly = settings({ access: undefined });
  assert.equal(shareOnly?.screenShare, true);
  assert.equal(shareOnly.liveSpeakerId, undefined);
  const micOnly = settings({ voiceCall: { ...voiceCall, microphone: { enabled: true, allowFrom: ["33"] } } });
  assert.equal(micOnly?.screenShare, false);
  assert.equal(micOnly.liveSpeakerId, "33");
});

test("a conflicting call destination or grant blocks only the call, never changes text access", () => {
  for (const patch of [
    { channelId: "23" }, { agentId: "other" }, { mediaOrigin: "wss://rtc.invalid:443" },
    { microphone: { enabled: true, allowFrom: ["33", "44"] } },
  ]) {
    const demo = { ...voiceAccount(), agentId: "demo", access: { communityIds: ["11"], channelIds: ["22"] },
      voiceCall: { ...voiceAccount().voiceCall, ...patch } };
    const account = resolveChannelAccount({ channels: { [channel]: { accounts: { demo } } } }, "demo");
    assert.equal(configurationError(account), undefined);
    assert.equal(acceptsChannel(account, "22"), true);
    assert.equal(acceptsChannel(account, "23"), false);
    assert.equal(callSettings(account, demo.voiceCall.agentId), undefined);
  }
});

test("voice only: join and leave are available but neither tool nor command can start video", { skip: !sdk }, async t => {
  const { registerBrowserShare, registerShareCommands } = await import("../src/share-tool.ts");
  const f = fixture(t);
  const account = { ...voiceAccount(), voiceCall, access: { channelAllowFrom: { "22": [] } } };
  const config = { channels: { [channel]: { accounts: { demo: account } } } };
  const run = { ready: true, account: resolveChannelAccount(config, "demo"), transport: {
    signal: f.lifetime.signal, botId: "99", voiceGateway: () => f.gateway,
    async resolveCommunityChannelMetadata() { return { kind: "voice" }; },
  } };
  t.after(() => f.lifetime.abort());
  let factory, share;
  registerBrowserShare({ config, registerCommand() {}, registerTool(tool) { factory = tool; } }, () => run, () => f.bridge);
  let dispatched = false;
  registerShareCommands({ config, registerCommand(def) { if (def.name === "share") share = def.handler; } },
    async () => { dispatched = true; });
  const ctx = { channel, config, accountId: "demo", agentId: "demo", sessionKey: "agent:demo:main",
    isAuthorizedSender: true, senderIsOwner: true, assertOwnerCurrent: noop, assertInvocationCurrent: noop };
  assert.match((await share(ctx)).text, /unavailable/);
  assert.equal(dispatched, false);
  const tool = factory.create(ctx);
  await assert.rejects(tool.execute("id", { action: "start" }), /disabled/);
  assert.deepEqual(f.events, []);
  assert.equal((await tool.execute("id", { action: "join" })).details.phase, "joined");
  await assert.rejects(tool.execute("id", { action: "start" }), /disabled/);
  await assert.rejects(run.share.call.run("start", noop), /disabled/);
  await tool.execute("id", { action: "leave" });
  assert.deepEqual(f.events, ["join", "connect", "leave", "disconnect"]);
});

test("voice tools advertise screen actions only for eligible accounts", { skip: !sdk }, async () => {
  const { registerBrowserShare } = await import("../src/share-tool.ts");
  const accounts = { audio: { ...voiceAccount(), voiceCall }, video: voiceAccount() };
  const config = { channels: { [channel]: { accounts } } };
  let factory;
  registerBrowserShare({ config, registerCommand() {}, registerTool(tool) { factory = tool; } }, () => undefined);
  const ctx = { senderIsOwner: true, agentId: "demo", sessionKey: "agent:demo:main", assertInvocationCurrent: noop };
  const audio = factory.create({ ...ctx, messageChannel: channel, agentAccountId: "audio" });
  assert.deepEqual(audio.parameters.properties.action.enum, ["join", "status", "leave"]);
  assert.doesNotMatch(audio.description + audio.label, /screen|share|start|stop/i);
  const video = factory.create({ ...ctx, messageChannel: channel, agentAccountId: "video" });
  assert.deepEqual(video.parameters.properties.action.enum, ["join", "start", "status", "stop", "leave"]);
  assert.match(video.description, /Never show private/);
  assert.equal(video.name, "fluxer_browser_share");
  assert.match(video.label, /voice.*screen/i);
  assert.match(video.parameters.properties.action.description, /join.*leave.*start.*stop/);
  assert.doesNotMatch(audio.parameters.properties.action.description, /screen|share|start|stop/i);
  const mixed = factory.create(ctx);
  assert.deepEqual(mixed.parameters.properties.accountId.enum, ["audio", "video"]);
  assert.deepEqual(mixed.parameters.properties.action.enum, video.parameters.properties.action.enum);
  assert.match(mixed.description, /Screen sharing accounts: video\./);
});

test("SDK tool: owner, account, agent, caller lifetime and session are all required", { skip: !sdk }, async t => {
  const { registerBrowserShare } = await import("../src/share-tool.ts");
  const f = fixture(t);
  const account = voiceAccount();
  const config = { channels: { [channel]: { accounts: { demo: account } } } };
  const run = { ready: true, account: resolveChannelAccount(config, "demo"), transport: {
    signal: f.lifetime.signal, botId: "99", voiceGateway: () => f.gateway,
    async resolveCommunityChannelMetadata() { return { kind: "voice" }; },
  } };
  const previous = process.env.OPENCLAW_GATEWAY_PORT;
  const previousUrl = process.env.OPENCLAW_GATEWAY_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.OPENCLAW_GATEWAY_PORT;
    else process.env.OPENCLAW_GATEWAY_PORT = previous;
    if (previousUrl === undefined) delete process.env.OPENCLAW_GATEWAY_URL;
    else process.env.OPENCLAW_GATEWAY_URL = previousUrl;
  });
  config.gateway = { mode: "local", port: 18789 };
  process.env.OPENCLAW_GATEWAY_PORT = "18923";
  delete process.env.OPENCLAW_GATEWAY_URL;
  let factory, viewerPort;
  registerBrowserShare({ config, registerCommand() {}, registerTool(value, options) {
    assert.equal(options.optional, true);
    assert.equal(value.contextVersion, 2);
    factory = value;
  } }, () => run, port => { viewerPort = port; return f.bridge; });
  const ctx = { senderIsOwner: true, agentId: "demo", sessionKey: "agent:demo:main", assertInvocationCurrent: noop };
  for (const override of [{ senderIsOwner: false }, { agentId: "other" }, { messageChannel: channel, agentAccountId: "other" },
    { sessionKey: "" }, { sandboxed: true }, { browser: { allowHostControl: false } }, { assertInvocationCurrent: undefined }]) {
    assert.equal(factory.create({ ...ctx, ...override }), null);
  }
  account.voiceCall = undefined;
  assert.equal(factory.create(ctx), null);
  account.voiceCall = voiceAccount().voiceCall;
  let checks = 0;
  const stale = factory.create({ ...ctx, assertInvocationCurrent() { if (++checks > 1) throw new Error("expired"); } });
  await assert.rejects(stale.execute("id", { action: "start" }), /expired/);
  assert.deepEqual(f.events, []);
  const tool = factory.create(ctx);
  t.after(() => f.lifetime.abort());
  process.env.OPENCLAW_GATEWAY_URL = "ws://127.0.0.1:19000";
  await assert.rejects(tool.execute("id", { action: "start" }), /local Gateway/);
  delete process.env.OPENCLAW_GATEWAY_URL;
  config.gateway.mode = "remote";
  await assert.rejects(tool.execute("id", { action: "start" }), /local Gateway/);
  config.gateway.mode = "local";
  assert.deepEqual(f.events, []);
  for (const url of ["file:///tmp/test", "https://user:pass@example.org", "relative", 123]) {
    await assert.rejects(tool.execute("id", { action: "start", url }), /HTTP/);
  }
  await assert.rejects(tool.execute("id", { action: "join", url: "https://example.org" }), /HTTP/);
  assert.deepEqual(f.events, []);
  const capture = t.mock.method(f.bridge, "capture");
  for (const revoke of ["screenShare", "account"]) {
    account.voiceCall = voiceAccount().voiceCall;
    const url = revoke === "screenShare" ? "https://example.org/page" : undefined;
    assert.equal((await tool.execute("id", { action: "start", url })).details.phase, "sharing");
    assert.equal(capture.mock.calls.at(-1).arguments[3], url);
    assert.equal(viewerPort, 18923);
    await assert.rejects(factory.create({ ...ctx, sessionKey: "other" }).execute("id", { action: "stop" }));
    if (revoke === "account") account.enabled = false;
    else account.voiceCall.screenShare.enabled = false;
    await delay(200);
    assert.equal(f.events.at(-1), "disconnect");
  }
});

test("owner commands use the same configured account, session and optional tool without an agent turn", { skip: !sdk }, async t => {
  const { registerBrowserShare, registerShareCommands } = await import("../src/share-tool.ts");
  const f = fixture(t);
  const account = voiceAccount();
  const config = { channels: { [channel]: { accounts: { demo: account } } } };
  const run = { ready: true, account: resolveChannelAccount(config, "demo"), transport: {
    signal: f.lifetime.signal, botId: "99", voiceGateway: () => f.gateway,
    async resolveCommunityChannelMetadata() { return { kind: "voice" }; },
  } };
  t.after(() => f.lifetime.abort());
  const routes = new Map();
  let factory;
  registerBrowserShare({ config, registerCommand() {}, registerTool(tool) { factory = tool; } }, () => run, () => f.bridge);
  const ctx = { channel, config, accountId: "demo", agentId: "demo", sessionKey: "agent:demo:fluxer:channel:22",
    isAuthorizedSender: true, senderIsOwner: true, assertOwnerCurrent: noop };
  const actions = [];
  registerShareCommands({ config, registerCommand(def) {
    assert.deepEqual(def.channels, [channel]);
    assert.deepEqual(def.requiredScopes, ["operator.admin"]);
    assert.equal(def.requireAuth, true);
    routes.set(def.name, def.handler);
  } }, async (method, _, input, authority) => {
    assert.equal(method, "tools.invoke");
    assert.equal(input.name, "fluxer_browser_share");
    assert.equal(input.agentId, ctx.agentId);
    assert.equal(input.sessionKey, ctx.sessionKey);
    assert.equal(input.args.accountId, ctx.accountId);
    assert.match(input.args.expectedDestination, /^[a-f0-9]{64}$/);
    assert.deepEqual(authority.scopes, ["operator.admin"]);
    assert.equal(authority.dispatchAuthority.kind, "source-bound");
    assert.equal(authority.dispatchAuthority.assertCurrent, ctx.assertOwnerCurrent);
    actions.push(input.args.action);
    const tool = factory.create({ ...ctx, messageChannel: channel, agentAccountId: ctx.accountId, assertInvocationCurrent: noop });
    await assert.rejects(tool.execute("id", { ...input.args, expectedDestination: "other" }), /destination changed/);
    return { ok: true, output: await tool.execute("id", input.args) };
  });
  assert.deepEqual([...routes.keys()], ["join", "share", "unshare", "leave"]);
  for (const [command, text] of [
    ["join", "🔊 Joined <#22>."],
    ["share", "🖥️ Screen sharing started in <#22>. Everyone in the call can see subsequent navigation in the new browser tab."],
    ["unshare", "🖥️ Screen sharing stopped in <#22>."],
    ["leave", "👋 Left <#22>."],
  ]) {
    assert.equal((await routes.get(command)(ctx)).text, text);
  }
  assert.deepEqual(actions, ["join", "start", "stop", "leave"]);
  assert.equal(f.events.at(-1), "disconnect");
});

test("voice commands reject unauthorized, stale, misrouted and malformed calls without falling through", { skip: !sdk }, async () => {
  const { registerShareCommands } = await import("../src/share-tool.ts");
  const config = { channels: { [channel]: { accounts: { demo: { ...voiceAccount(), agentId: "demo" } } } } };
  const ctx = { config, channel, accountId: "demo", agentId: "demo", sessionKey: "agent:demo:main",
    isAuthorizedSender: true, senderIsOwner: true, assertOwnerCurrent: noop };
  let calls = 0;
  let start;
  registerShareCommands({ config: {}, registerCommand: () => assert.fail("off by default") });
  registerShareCommands({ config, registerCommand(def) { if (def.name === "share") start = def.handler; } }, async () => {
    calls++;
    throw new Error("private ticket");
  });
  const previous = structuredClone(config);
  previous.channels[channel].accounts.demo.voiceCall.channelId = "33";
  for (const override of [{ config: previous }, { senderIsOwner: false }, { isAuthorizedSender: false }, { channel: "matrix" },
    { sessionKey: "" }, { accountId: "other" }, { agentId: "other" }, { args: "https://example.org" },
    { config: { commands: { text: false } } }, { assertOwnerCurrent: undefined },
    { assertOwnerCurrent() { throw new Error("expired"); } }]) {
    assert.match((await start({ ...ctx, ...override })).text, /unavailable|Usage/);
  }
  assert.equal(calls, 0);
  assert.equal((await start(ctx)).text, "Fluxer voice action unavailable or unconfirmed.");
  assert.equal(calls, 1);
});

test("last human stops video after ten seconds, not the call; rejoin cancels, bots do not count", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  const seen: string[] = [];
  const call = f.create({}, async id => { seen.push(id); return id !== "77"; });
  await call.run("start", noop);
  f.state.update(["user_44_pc", "user_44_phone", "user_77_bot", "user_99_self"]);
  await setImmediate();
  f.state.update(["user_44_phone", "user_77_bot"]);
  t.mock.timers.tick(10001);
  assert.equal(call.status().phase, "sharing");
  assert.deepEqual(seen, ["44", "77"]);
  f.state.update(["user_77_bot"]);
  t.mock.timers.tick(9999);
  f.state.update(["user_55_return", "user_77_bot"]);
  await setImmediate();
  t.mock.timers.tick(10001);
  assert.equal(call.status().phase, "sharing");
  f.state.update(["user_77_bot"]);
  t.mock.timers.tick(9000);
  f.state.update([]);
  t.mock.timers.tick(999);
  assert.equal(call.status().phase, "sharing");
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(call.status().phase, "joined");
  assert.deepEqual(f.events.slice(-3), ["close", "unpublish", "stop"]);
  assert.ok(!f.state.detached);
  f.state.update(["user_55_return"]);
  await setImmediate();
  assert.equal(call.status().phase, "joined");
  await call.run("start", noop);
  assert.equal(await call.leave(), true);
  assert.ok(f.state.detached);
});

for (const leaveWhenAlone of [false, true]) {
  test("linked call keeps " + (leaveWhenAlone ? "voice" : "video") + " with a listed human present", async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const f = fixture(t);
    const settings = { ...policy, liveSpeakerId: "44", linked: {
      channelId: "23", sessionKey: "text", check: noop, async verify() {},
    } };
    const call = f.create({ leaveWhenAlone }, undefined, settings);
    await call.run("join", noop);
    if (!leaveWhenAlone) await call.run("start", noop);
    await setImmediate();
    t.mock.timers.tick(15000);
    await setImmediate();
    assert.equal(call.status().phase, leaveWhenAlone ? "joined" : "sharing");
    f.state.update([]);
    assert.ok(call.signal.aborted);
    assert.ok(await f.done);
  });
}

for (const leaveWhenAlone of [false, true]) {
  test("brief human rejoin resets the full grace before " + (leaveWhenAlone ? "leaving" : "stopping"), async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const f = fixture(t);
    let lookups = 0;
    const call = f.create({ leaveWhenAlone }, async () => ++lookups === 1 ? true : new Promise<boolean>(() => {}));
    await call.run("start", noop);
    await setImmediate();
    f.state.update([]);
    t.mock.timers.tick(9900);
    f.state.update(["user_44_phone"]);
    t.mock.timers.tick(200);
    f.state.update([]);
    await setImmediate();
    assert.equal(call.status().phase, "sharing");
    t.mock.timers.tick(9999);
    assert.equal(call.status().phase, "sharing");
    t.mock.timers.tick(1);
    await setImmediate();
    if (leaveWhenAlone) assert.ok(await f.done);
    else assert.equal(call.status().phase, "joined");
  });
}

for (const mode of ["join", "start"] as const) {
  test("opt-in departure when alone after " + mode + " takes precedence over disabled stop", async t => {
    const f = fixture(t);
    const call = f.create({ leaveWhenAlone: true, stopShareWhenAlone: false, aloneTimeoutSeconds: 0 });
    await call.run(mode, noop);
    f.state.update([]);
    assert.equal(await f.done, true);
    assert.ok(f.state.detached);
    assert.deepEqual(f.events.slice(-2), ["leave", "disconnect"]);
  });
}

test("both flags disabled keep an empty share open without participant lookups", async t => {
  const f = fixture(t);
  f.state.participants = [];
  const call = f.create({ stopShareWhenAlone: false, aloneTimeoutSeconds: 0 });
  await call.run("start", noop);
  await delay(20);
  assert.equal(call.status().phase, "sharing");
  assert.equal(f.state.update, noop);
});

test("starting alone and closing the call during grace never emits a late stop", async t => {
  const f = fixture(t);
  f.state.participants = [];
  const call = f.create({ aloneTimeoutSeconds: 0 });
  await call.run("start", noop);
  await delay(20);
  assert.equal(call.status().phase, "joined");
  await call.run("start", noop);
  await call.leave();
  await delay(20);
  assert.equal(f.events.filter(x => x === "stop").length, 1);
});

test("a departed user's late lookup cannot cancel an empty-room stop", async t => {
  const f = fixture(t);
  const user = Promise.withResolvers<boolean>();
  const call = f.create({ aloneTimeoutSeconds: 0 }, () => user.promise);
  await call.run("start", noop);
  f.state.update([]);
  user.resolve(true);
  await delay(20);
  assert.equal(call.status().phase, "joined");
});

test("lookup crossing the deadline protects a returning human; unknown stops video but does not evict", async t => {
  const f = fixture(t);
  const user = Promise.withResolvers<boolean>();
  const call = f.create({ aloneTimeoutSeconds: 0, leaveWhenAlone: true }, async id => {
    if (id === "44") return user.promise;
    throw new Error("unavailable");
  });
  await call.run("start", noop);
  await delay(20);
  user.resolve(true);
  await delay(20);
  assert.equal(call.status().phase, "sharing");
  f.state.update(["user_11_other", "unsupported"]);
  await delay(20);
  assert.equal(call.status().phase, "joined");
  f.state.update([]);
  assert.ok(await f.done);
});

test("unresolved churn cannot extend the lookup grace for video indefinitely", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  const call = f.create({ leaveWhenAlone: true }, () => new Promise(() => {}));
  await call.run("start", noop);
  t.mock.timers.tick(10000);
  f.state.update(["user_88_other"]);
  t.mock.timers.tick(2999);
  assert.equal(call.status().phase, "sharing");
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(call.status().phase, "joined");
  f.state.update([]);
  t.mock.timers.tick(10000);
  assert.ok(await f.done);
});

test("SDK applies category and room overrides at the configured voice destination", { skip: !sdk }, async t => {
  const { registerBrowserShare } = await import("../src/share-tool.ts");
  const f = fixture(t);
  const account = { ...voiceAccount(),
    behavior: { voiceCall: { leaveWhenAlone: true } }, communities: { "11": {
      categories: { "66": { behavior: { voiceCall: { leaveWhenAlone: false } } } },
      channels: { "22": { behavior: { voiceCall: { aloneTimeoutSeconds: 0 } } } },
    } } };
  const config = { channels: { [channel]: { accounts: { demo: account } } } };
  const users: string[] = [];
  const run = { ready: true, account: resolveChannelAccount(config, "demo"), transport: {
    signal: f.lifetime.signal, botId: "99", voiceGateway: () => f.gateway,
    async resolveCommunityChannelMetadata() { return { kind: "voice", categoryId: "66" }; },
    async voiceHuman(guild, id) { users.push(guild + ":" + id); return true; },
  } };
  t.after(() => f.lifetime.abort());
  let factory;
  registerBrowserShare({ config, registerCommand() {}, registerTool(value) { factory = value; } },
    () => run, () => f.bridge);
  const tool = factory.create({ senderIsOwner: true, agentId: "demo", sessionKey: "agent:demo:main", assertInvocationCurrent: noop });
  await tool.execute("id", { action: "start" });
  await delay(20);
  assert.deepEqual(users, ["11:44"]);
  assert.equal((await tool.execute("id", { action: "status" })).details.phase, "sharing");
  f.state.update([]);
  await delay(20);
  assert.equal((await tool.execute("id", { action: "status" })).details.phase, "joined");
  await tool.execute("id", { action: "leave" });
});

test("leave edits one reply in the invoking chat only after confirmation", { skip: !sdk }, async () => {
  const { registerShareCommands } = await import("../src/share-tool.ts");
  for (const mode of ["off", "first", "all", "failed", "no-post", "no-edit"]) {
    const account = { ...voiceAccount(), agentId: "demo", behavior: { messages: { replyToMode: "all" } },
      communities: { "11": { channels: { "23": { behavior: { messages: {
        replyToMode: ["off", "all"].includes(mode) ? mode : "first",
      } } } } } } };
    const config = { channels: { [channel]: { accounts: { demo: account } } } };
    const events: unknown[] = [];
    let leave;
    registerShareCommands({ config, registerCommand(def) { if (def.name === "leave") leave = def.handler; } }, async () => {
      events.push("leave");
      if (mode === "failed") throw new Error("unconfirmed");
      return { ok: true, output: { details: { phase: "idle", accountId: "demo", channelId: "22" } } };
    });
    const route = { agentId: "demo", sessionKey: "agent:demo:fluxer:channel:23", matchedBy: "binding.peer" };
    const ctx = { cfg: config, account: resolveChannelAccount(config, "demo"), channelRuntime: {
      routing: { resolveAgentRoute: () => route },
      inbound: { buildContext: (input: unknown) => input, dispatch: async (input: any) => {
        const result = await leave({ ...input.route, config, channel, accountId: input.accountId,
          isAuthorizedSender: true, senderIsOwner: true, assertOwnerCurrent: noop });
        if (!result.suppressReply) await input.delivery.deliver(result, { kind: "final" });
      } },
    } };
    const transport = {
      signal: new AbortController().signal, botId: "99", typing: async () => {},
      async send(room, text, ref) {
        if (mode === "no-post" && text.includes("Leaving")) throw new Error("failed");
        events.push([room, text, ref]); return "555";
      },
      async editText(room, id, text) {
        if (mode === "no-edit") throw new Error("failed");
        events.push([room, id, text]);
      },
    };
    await dispatchInbound(ctx, transport, { id: "101", guildId: "11", channelId: "23", senderId: "44",
      senderIsBot: false, text: "<@99> /leave", mentionedIds: ["99"] }, noop);
    assert.deepEqual(events, [
      ...(mode === "no-post" ? [] : [["23", "👋 Leaving <#22>.", mode === "off" ? undefined : "101"]]),
      "leave",
      mode === "no-post" || mode === "no-edit" ? ["23", "👋 Left <#22>.", mode === "no-post" ? "101" : undefined]
        : ["23", "555", mode === "failed" ? "Fluxer voice action unavailable or unconfirmed." : "👋 Left <#22>."],
    ], mode);
  }
});

test("playout unmutes only for speech and keeps active screen sharing", async t => {
  const f = fixture(t, true);
  const call = f.create();
  await call.run("start", noop);
  await call.play(Buffer.alloc(480), f.lifetime.signal);
  assert.deepEqual(f.events.slice(-5), ["false:true", "announce", "audio", "true:true", "announce"]);
  assert.equal(call.status().phase, "sharing");
});

test("cancelled speech remutes; a stale turn cannot publish again", async t => {
  const f = fixture(t, true);
  const call = f.create();
  await call.run("join", noop);
  const consent = new AbortController();
  f.state.hold = true;
  const playing = call.play(Buffer.alloc(480), consent.signal);
  await f.state.waitForFrame.promise;
  await assert.rejects(call.play(Buffer.alloc(480), consent.signal));
  consent.abort();
  await assert.rejects(playing);
  await assert.rejects(call.play(Buffer.alloc(480), consent.signal));
  assert.deepEqual(f.events.slice(-5), ["false:false", "stop", "audio", "true:false", "stop"]);
  assert.equal(call.status().phase, "joined");
});

test("explicit unmute refusal keeps the muted call available for a failure notice", async t => {
  const f = fixture(t, true);
  const call = f.create();
  await call.run("join", noop);
  f.state.reject = true;
  await assert.rejects(call.play(Buffer.alloc(480), f.lifetime.signal));
  assert.equal(f.events.includes("audio"), false);
  f.state.reject = false;
  assert.equal(call.signal.aborted, false);
  assert.equal(call.status().phase, "joined");
});

test("alone policy stops video without leaving during speech cleanup", async t => {
  const f = fixture(t, true);
  const call = f.create({ aloneTimeoutSeconds: 0 });
  await call.run("start", noop);
  await setImmediate();
  f.state.hold = true;
  const consent = new AbortController();
  const playing = call.play(Buffer.alloc(480), consent.signal);
  await f.state.waitForFrame.promise;
  f.state.update([]);
  const cancelled = assert.rejects(playing);
  await delay(15);
  consent.abort();
  f.state.hold = false;
  await cancelled;
  await delay(20);
  assert.equal(call.status().phase, "joined");
  assert.equal(call.signal.aborted, false);
});

test("unmute time does not consume the playback pause budget", async t => {
  const f = fixture(t, true);
  const call = f.create();
  await call.run("join", noop);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const shard = f.gateway.getShard();
  const send = shard.send;
  shard.send = packet => {
    if (!packet.d.self_mute) t.mock.timers.tick(450);
    send(packet);
  };
  f.state.hold = true;
  const consent = new AbortController();
  const playing = call.play(Buffer.alloc(480), consent.signal, { mode: "pause", timeoutMs: 15000, quietMs: 1500 });
  const cancelled = assert.rejects(playing);
  await f.state.waitForFrame.promise;
  t.mock.timers.tick(15300); // 400 ms subscription and 14900 ms paused
  await setImmediate();
  consent.abort();
  await cancelled;
  t.mock.timers.reset();
  assert.equal(call.signal.aborted, false);
});

test("a rejected video announcement keeps a previously joined call available", async t => {
  const f = fixture(t);
  const call = f.create();
  await call.run("join", noop);
  f.state.reject = true;
  await assert.rejects(call.run("start", noop), /voice call remains connected/i);
  assert.deepEqual(f.events, ["join", "connect", "publish", "close", "unpublish"]);
  assert.equal(call.status().phase, "joined");
  f.state.reject = false;
  await call.run("start", noop);
  assert.equal(call.status().phase, "sharing");
});

test("size only the new managed tab, then load the requested page before starting capture", async () => {
  const page = "https://example.org/news";
  for (const denied of [true, false]) {
    const paths = [];
    await assert.rejects(openCapture("ws://127.0.0.1:18789", async (_method, _options, { path, body }) => {
      paths.push([path, body]);
      if (path === "/tabs/open") return { targetId, resolvedProfile: "openclaw" };
      if (path === "/navigate" && denied) throw new Error("denied");
      if (path === "/screencast") throw new Error("end of probe");
      return { ok: true, targetId };
    }, () => { throw new Error("unexpected viewer"); }, new AbortController().signal, noop, noop, "agent:demo:main",
    { resolution: "720p", zoom: 80, quality: 82 }, page), /Browser capture unavailable/);
    const expected = [
      ["/tabs/open", { url: "about:blank", managedOnly: true }],
      ["/act", { kind: "resize", targetId, width: 1600, height: 900 }],
      ["/navigate", { targetId, url: page }],
    ];
    if (!denied) expected.push(["/screencast", { targetId, maxWidth: 1280, maxHeight: 720, quality: 82 }]);
    assert.deepEqual(paths, expected);
  }
});

test("an active voice call has no default deadline at 30 minutes or later", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  const call = f.create();
  await call.run("join", noop);
  t.mock.timers.tick(2 * 60 * 60_000);
  await setImmediate();
  assert.equal(call.status().phase, "joined");
  assert.equal(call.signal.aborted, false);
  assert.deepEqual(f.events, ["join", "connect"]);
  assert.equal(await call.leave(), true);
});

test("a bot's optional voice deadline includes time before screen sharing", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  const demo = voiceAccount();
  const account = resolveChannelAccount({ channels: { [channel]: { accounts: { demo: {
    ...demo, voiceCall: { ...demo.voiceCall, maxDurationMinutes: 45 },
  } } } } }, "demo");
  const config = callSettings(account, "demo")!;
  const call = createCall(f.gateway as any, "99", config, f.lifetime.signal, f.bridge,
    noop, noop, 500, {}, async () => true);
  t.after(() => call.leave());
  await call.run("join", noop);
  t.mock.timers.tick(25 * 60_000);
  await call.run("start", noop);
  t.mock.timers.tick(20 * 60_000 - 1);
  assert.equal(call.signal.aborted, false);
  assert.equal(call.status().phase, "sharing");
  t.mock.timers.tick(1);
  assert.equal(call.signal.aborted, true);
  assert.equal(await call.leave(), true);
  assert.deepEqual(f.events.slice(-4), ["close", "unpublish", "leave", "disconnect"]);
  assert.equal(f.gateway.listenerCount("dispatch"), 0);
});

test("call duration is optional and fits a positive whole-minute Node timer", { skip: !sdk }, async () => {
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const { readFile } = await import("node:fs/promises");
  const manifest = JSON.parse(await readFile(new URL("../openclaw.plugin.json", import.meta.url), "utf8"));
  const { schema } = manifest.channelConfigs[channel];
  const accepts = (overrides: object) => validateJsonSchemaValue({
    schema, value: { accounts: { demo: { ...voiceAccount(), voiceCall: { ...voiceCall, ...overrides } } } },
  }).ok;
  assert.ok(accepts({}));
  for (const maxDurationMinutes of [1, 90, 35791]) assert.ok(accepts({ maxDurationMinutes }));
  for (const maxDurationMinutes of [0, -1, 1.5, 35792, "30"]) assert.ok(!accepts({ maxDurationMinutes }));
});

test("owner invitations bind both directions to the same account text session, never retarget an active call", { skip: !sdk }, async t => {
  const { registerBrowserShare, registerShareCommands } = await import("../src/share-tool.ts");
  const { accountConversationSessionKey } = await import("../src/channel.ts");
  const f = fixture(t);
  t.after(() => f.lifetime.abort());
  const account = { ...voiceAccount(), voiceCall: { ...voiceCall, textSessionChannels: ["23"],
    microphone: { enabled: true, allowFrom: ["44"] } } };
  const config = { channels: { [channel]: { accounts: { demo: account } } },
    bindings: [{ agentId: "demo", match: { channel, accountId: "demo" } }] };
  const run: any = { ready: true, account: resolveChannelAccount(config, "demo"), transport: {
    signal: f.lifetime.signal, botId: "99", voiceGateway: () => f.gateway,
    async resolveCommunityChannelMetadata() { return { kind: "voice" }; },
    async voiceSessionSource(_policy, source) { return ["#dev", "<#23>", "23"].includes(source) ? "23" : "24"; },
  } };
  let factory;
  let join;
  registerBrowserShare({ config, registerCommand() {}, registerTool(tool) { factory = tool; } }, () => run, () => f.bridge);
  const ctx = { channel, config, accountId: "demo", agentId: "demo", senderIsOwner: true,
    messageChannel: channel, agentAccountId: "demo", isAuthorizedSender: true, assertOwnerCurrent: noop, assertInvocationCurrent: noop };
  const key = (id: string) => accountConversationSessionKey(config, run.account, "demo", id);
  const text = await key("23"), room = await key("22");
  const tool = sessionKey => factory.create({ ...ctx, sessionKey });
  registerShareCommands({ config, registerCommand(def) { if (def.name === "join") join = def.handler; } },
    async (_method, _options, input) => ({ ok: true, output: await tool(input.sessionKey).execute("id", input.args) }));
  for (const [sessionKey, args] of [[text, "from #dev"], [room, "here"], [await key("24"), "here"],
    [room, "from #foreign"], ["agent:demo:main", "from #dev"], [text, "here #other"]]) {
    assert.match((await join({ ...ctx, sessionKey, args })).text, /unavailable|Usage/);
  }
  assert.deepEqual(f.events, []);
  for (const [sessionKey, args] of [[text, "here"], [room, "from #dev"], [room, "from <#23>"]]) {
    assert.match((await join({ ...ctx, sessionKey, args })).text, /Continuing <#23>/);
    assert.equal(run.share.sessionKey, sessionKey);
    assert.equal(run.share.call.linked.sessionKey, text);
    await assert.rejects(tool(sessionKey).execute("id", { action: "join", textSession: "here" }));
    await assert.rejects(tool(sessionKey === text ? room : text).execute("id", { action: "leave" }));
    await tool(sessionKey).execute("id", { action: "leave" });
    assert.equal(run.share, undefined);
  }
  for (const participants of [[], ["user_44_pc", "user_55_pc"], ["unknown"]]) {
    await tool(room).execute("id", { action: "join", textSession: "23" });
    const call = run.share.call;
    f.state.update(participants);
    assert.ok(call.signal.aborted);
    await call.leave();
  }
  await tool(text).execute("id", { action: "join" });
  assert.equal(run.share.call.linked, undefined);
  await tool(text).execute("id", { action: "leave" });
  await tool(text).execute("id", { action: "join", textSession: "here" });
  const active = run.share.call;
  account.voiceCall.textSessionChannels = [];
  assert.throws(active.linked.check, /Cannot continue/);
  await active.leave();
  assert.equal(tool(text).parameters.properties.textSession, undefined);
  await assert.rejects(tool(text).execute("id", { action: "join", textSession: "here" }));
});
