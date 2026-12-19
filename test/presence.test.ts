import "./offline-routing.ts";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setImmediate as nextTurn } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { configurationError, resolveChannelAccount } from "../src/channel.ts";
import { parsePresenceAction, type FluxerPresence } from "../src/presence.ts";
import { createTransport } from "../src/transport.ts";

const parse = (params: Record<string, unknown>) => parsePresenceAction({ senderIsOwner: true, params });

test("presence requires trusted owner context and never derives public text from a message", () => {
  for (const senderIsOwner of [undefined, false]) {
    assert.throws(() => parsePresenceAction({ senderIsOwner, params: { senderIsOwner: true, status: "online" } }), /owner/);
  }
  for (const status of ["online", "idle", "dnd", "invisible"]) {
    assert.deepEqual(parse({ status, message: "private", text: "private", caption: "private" }), { status });
  }
  const activityState = "x".repeat(128);
  assert.deepEqual(parse({ status: "idle", activityType: "custom", activityState }),
    { status: "idle", activity: activityState });
  assert.equal(parse({ status: "default" }), undefined);
});

test("presence rejects unsupported activities, mixed reset, invalid statuses and unsafe text without echoing it", () => {
  for (const params of [
    {}, { status: "offline" }, { status: "default", activityState: "private" },
    { status: "online", activityType: "playing", activityState: "private" },
    { status: "idle", activityUrl: "private" }, { status: "dnd", activityName: "private" },
    { status: "idle", activityType: "custom" },
    ...[NaN, null, {}, [], "", "   ", "a\nprivate", "\u0000", "\u2028", "\ud800", "x".repeat(129)]
      .map(activityState => ({ status: "online", activityState })),
  ]) {
    assert.throws(() => parse(params), (e: Error) => e.message.includes("Fluxer") && !e.message.includes("private"));
  }
});

const origin = "https://instance.invalid";
const gateway = "wss://instance.invalid/ws";
const base = { origin, enabled: true, token: "test-token" };

test("only the selected named account supplies a validated presence default", () => {
  const presence = { status: "idle", activity: "Away" };
  function resolve(value: unknown, id = "one") {
    return resolveChannelAccount({ channels: { "fluxer-for-openclaw": {
      presence, accounts: { one: { ...base, presence: value }, two: { ...base } },
    } } }, id);
  }
  assert.deepEqual(resolve(presence).presence, presence);
  assert.equal(configurationError(resolve(presence)), undefined);
  assert.equal(resolve(presence, "two").presence, undefined);
  for (const value of [null, [], {}, { activity: "Away" }, { status: "default" }, { ...presence, extra: true },
    { ...presence, activity: "x".repeat(129) }]) assert.match(configurationError(resolve(value))!, /presence/);
});

// The SDK caches the first WebSocket constructor across connections.
const sockets: Socket[] = [];
class Socket extends EventEmitter {
  readyState = 1;
  sent: unknown[] = [];
  constructor() { super(); sockets.push(this); }
  send(text: string) { this.sent.push(JSON.parse(text)); }
  close(code = 1000) { this.readyState = 3; this.emit("close", code); }
  dispatch(t: string) {
    const d = t === "READY" ? { user: { bot: true, id: "99" }, session_id: "abc" } : null;
    this.emit("message", JSON.stringify({ op: 0, t, s: 1, d }));
  }
}

function mockGateway(t: TestContext, shards = 1) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  sockets.length = 0;
  const original = globalThis.WebSocket;
  globalThis.WebSocket = Socket as unknown as typeof WebSocket;
  t.after(() => { globalThis.WebSocket = original; });
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url === origin + "/.well-known/fluxer") return Response.json({ endpoints: { api_public: origin + "/api", gateway } });
    if (url === origin + "/api/v1/gateway/bot") return Response.json({ url: gateway, shards });
    throw new Error("Unexpected request");
  });
  async function connect(presence?: FluxerPresence) {
    const controller = new AbortController();
    t.after(() => controller.abort());
    const starting = createTransport({
      ...base, presence, signal: controller.signal, onReady() {}, onMessage() {}, onError() {},
      saveMediaStream: async () => { throw new Error("unexpected media"); },
    });
    await nextTurn();
    const connected = sockets.slice(-shards);
    assert.equal(connected.length, shards);
    for (const socket of connected) {
      assert.deepEqual(socket.sent, []);
      socket.dispatch("READY");
    }
    return { socket: connected[0], connected, transport: await starting };
  }
  async function reconnect(socket: Socket, type: "READY" | "RESUMED") {
    socket.close(1006);
    t.mock.timers.tick(1300);
    await nextTurn();
    const replacement = sockets.at(-1)!;
    assert.notEqual(replacement, socket);
    replacement.dispatch(type);
    return replacement;
  }
  return { connect, reconnect };
}

test("SDK publishes custom_status per account, clears it and restores only that account's default", async t => {
  const { connect } = mockGateway(t);
  const a = await connect({ status: "idle", activity: "Back soon" });
  const b = await connect();
  const idle = { op: 3, d: { status: "idle", custom_status: { text: "Back soon" } } };
  assert.deepEqual(a.socket.sent, [idle]);
  assert.deepEqual(b.socket.sent, []);
  a.transport.setPresence(parse({ status: "invisible" }));
  a.transport.setPresence(parse({ status: "default" }));
  assert.deepEqual(a.socket.sent, [idle, { op: 3, d: { status: "invisible", custom_status: null } }, idle]);
  assert.deepEqual(b.socket.sent, []);
  b.transport.setPresence(parse({ status: "dnd", activityState: "In a meeting" }));
  b.transport.setPresence(undefined);
  assert.deepEqual(b.socket.sent, [
    { op: 3, d: { status: "dnd", custom_status: { text: "In a meeting" } } },
    { op: 3, d: { status: "online", custom_status: null } },
  ]);
  assert.equal(a.socket.sent.length, 3);
  await a.transport.stop();
  assert.throws(() => a.transport.setPresence(undefined), /stopped/);
});

test("last explicit public presence survives RESUMED and fresh READY; offline requests do not replace it", async t => {
  const { connect, reconnect } = mockGateway(t);
  const { transport, socket } = await connect({ status: "idle" });
  transport.setPresence({ status: "online", activity: "Available" });
  const expected = [{ op: 3, d: { status: "online", custom_status: { text: "Available" } } }];
  socket.once("close", () => assert.throws(() => transport.setPresence(undefined), /disconnected/));
  const resumed = await reconnect(socket, "RESUMED");
  assert.deepEqual(resumed.sent, expected);
  const fresh = await reconnect(resumed, "READY");
  assert.deepEqual(fresh.sent, expected);
  transport.setPresence({ status: "online" });
  const cleared = await reconnect(fresh, "RESUMED");
  assert.deepEqual(cleared.sent, [{ op: 3, d: { status: "online", custom_status: null } }]);
});


test("closing sockets and failed writes do not report success or publish private errors", async t => {
  const { connect, reconnect } = mockGateway(t);
  const { transport, socket } = await connect();
  socket.readyState = 2;
  assert.throws(() => transport.setPresence({ status: "idle" }), /disconnected/);
  socket.readyState = 1;
  t.mock.method(socket, "send", () => { throw new Error("private socket details"); });
  assert.throws(() => transport.setPresence({ status: "dnd" }), /^Error: fluxer_presence_send_failed$/);
  const resumed = await reconnect(socket, "RESUMED");
  assert.deepEqual(resumed.sent, []);
});

test("two-shard presence checks every socket before publishing even if close has not fired", async t => {
  const { connect, reconnect } = mockGateway(t, 2);
  const { transport, connected: [first, second] } = await connect();
  second.readyState = 2;
  assert.throws(() => transport.setPresence({ status: "idle" }), /disconnected/);
  assert.deepEqual(first.sent, []);
  assert.deepEqual(second.sent, []);
  assert.deepEqual((await reconnect(second, "RESUMED")).sent, []);
});

test("two-shard presence restores the last successful override after a partial write", async t => {
  const { connect, reconnect } = mockGateway(t, 2);
  const { transport, connected: [first, second] } = await connect({ status: "idle" });
  transport.setPresence({ status: "online", activity: "Available" });
  const previous = { op: 3, d: { status: "online", custom_status: { text: "Available" } } };
  assert.deepEqual(first.sent.at(-1), previous);
  assert.deepEqual(second.sent.at(-1), previous);
  t.mock.method(second, "send", () => { throw new Error("private socket details"); });
  assert.throws(() => transport.setPresence(undefined), /^Error: fluxer_presence_send_failed$/);
  assert.deepEqual(first.sent.slice(-2), [{ op: 3, d: { status: "idle", custom_status: null } }, previous]);
  assert.deepEqual((await reconnect(second, "RESUMED")).sent, [previous]);
  assert.deepEqual((await reconnect(first, "READY")).sent, [previous]);
});

test("two-shard presence clears a partial first update on reconnect even if compensation failed", async t => {
  const { connect, reconnect } = mockGateway(t, 2);
  const { transport, connected: [first, second] } = await connect();
  t.mock.method(second, "send", () => {
    first.readyState = 2;
    throw new Error("private socket details");
  });
  assert.throws(() => transport.setPresence({ status: "idle", activity: "Away" }), /^Error: fluxer_presence_send_failed$/);
  assert.deepEqual(first.sent, [{ op: 3, d: { status: "idle", custom_status: { text: "Away" } } }]);
  assert.deepEqual((await reconnect(first, "RESUMED")).sent, [{ op: 3, d: { status: "online", custom_status: null } }]);
});
