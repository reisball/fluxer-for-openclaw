import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setImmediate as nextTurn } from "node:timers/promises";
import { after, before, test, type TestContext } from "node:test";
import { createTransport, type FluxerMessage } from "../src/transport.ts";

const origin = "https://instance.invalid:8443";
const gatewayUrl = "wss://instance.invalid:8443/ws";
const token = "test-token.never-log";

class Socket extends EventEmitter {
  static sockets: Socket[] = [];
  readyState = 1;
  sent: unknown[] = [];
  readonly url: string;
  constructor(url: string) {
    super();
    this.url = url;
    Socket.sockets.push(this);
  }
  send(text: string) { this.sent.push(JSON.parse(text)); }
  close(code = 1000) {
    this.readyState = 3;
    this.emit("close", code);
  }
  frame(payload: object) { this.emit("message", JSON.stringify(payload)); }
  dispatch(type: string, data: unknown) {
    this.frame({ op: 0, t: type, d: data, s: 1 });
  }
  ready(bot: unknown = true) {
    this.dispatch("READY", { user: { id: "99", bot }, session_id: "test-session", guilds: [] });
  }
}

const originalSocket = globalThis.WebSocket;
before(() => { globalThis.WebSocket = Socket as unknown as typeof WebSocket; });
after(() => { globalThis.WebSocket = originalSocket; });

const message = {
  id: "10", channel_id: "20", guild_id: "30", author: { id: "40", username: "alice" },
  type: 0, content: "Hello <@99>", mentions: [{ id: "99" }],
};

function setup(t: TestContext, overrides: {
  origin?: string;
  api?: string;
  gateway?: string;
  registeredGateway?: string;
  gatewayStatus?: number;
  sendStatus?: number;
  hangOnSend?: boolean;
} = {}) {
  const startupOrigin = overrides.origin ?? origin;
  const api = overrides.api ?? origin + "/api";
  const discoveredGateway = overrides.gateway ?? gatewayUrl;
  const calls: { url: string; init: RequestInit }[] = [];
  const messages: FluxerMessage[] = [];
  const events: string[] = [];
  const controller = new AbortController();
  Socket.sockets = [];
  t.mock.method(globalThis, "fetch", async (request: string, init: RequestInit) => {
    calls.push({ url: request, init });
    if (request === startupOrigin.replace(/\/$/, "") + "/.well-known/fluxer") {
      return Response.json({ endpoints: { api_public: api, gateway: discoveredGateway } });
    }
    if (request === api.replace(/\/$/, "") + "/v1/gateway/bot") {
      return Response.json({ url: overrides.registeredGateway ?? discoveredGateway, shards: 1 }, {
        status: overrides.gatewayStatus ?? 200,
      });
    }
    if (request === api.replace(/\/$/, "") + "/v1/channels/20") {
      return Response.json({ id: "20", guild_id: "30" });
    }
    if (request === api.replace(/\/$/, "") + "/v1/channels/21") {
      return new Response(null, { status: 403 });
    }
    if (request === api.replace(/\/$/, "") + "/v1/channels/20/messages") {
      if (overrides.hangOnSend) {
        return new Promise((_, reject) => {
          init.signal?.addEventListener("abort", () => reject(new Error(token)), { once: true });
        });
      }
      return Response.json({ id: "101" }, { status: overrides.sendStatus ?? 200 });
    }
    if (request === api.replace(/\/$/, "") + "/v1/channels/20/typing") return new Response(null, { status: 204 });
    throw new Error("Unexpected URL (no network fallback)");
  });
  t.after(() => controller.abort());
  const promise = createTransport({
    origin: startupOrigin, token, signal: controller.signal,
    onMessage: (message) => messages.push(message),
    onReady: () => events.push("ready"),
    onError: (event) => events.push(event),
  });
  return { calls, messages, events, controller, promise };
}

test("discovers on the configured origin without auth and waits for verified READY", async (t) => {
  const { calls, events, messages, promise } = setup(t, { origin: origin + "/" });
  let resolved = false;
  void promise.then(() => { resolved = true; });
  await nextTurn();
  const [socket] = Socket.sockets;
  assert.ok(socket);
  assert.equal(socket.url, gatewayUrl + "?v=1&encoding=json");
  assert.equal(resolved, false);
  socket.dispatch("MESSAGE_CREATE", message);
  assert.deepEqual(messages, []);
  socket.frame({ op: 10, d: { heartbeat_interval: 60_000 } });
  assert.equal((socket.sent[0] as { d: { token: string } }).d.token, token);
  socket.ready();
  const transport = await promise;
  assert.equal(transport.botId, "99");
  assert.deepEqual(events, ["ready"]);
  assert.deepEqual(calls.map(({ url, init }) => [url, new Headers(init.headers).get("Authorization"), init.redirect]), [
    [origin + "/.well-known/fluxer", null, "error"],
    [origin + "/api/v1/gateway/bot", "Bot " + token, "error"],
  ]);
  await transport.stop();
  assert.equal(socket.readyState, 3);
});

test("normalizes native sender, mention IDs, DMs, and scoped reply metadata", async (t) => {
  const { messages, promise } = setup(t);
  await nextTurn();
  const [socket] = Socket.sockets;
  socket.ready();
  await promise;
  socket.dispatch("MESSAGE_CREATE", {
    ...message, author: { id: "40", global_name: "Alice\u0007", bot: false },
    mentions: [{ id: "99" }, { id: "99" }, { id: "75" }],
  });
  socket.dispatch("MESSAGE_CREATE", {
    ...message, id: "11", guild_id: null, author: { id: "50", bot: true }, mentions: [],
  });
  const reference = { channel_id: "20", message_id: "18", guild_id: "30" };
  const original = { id: "18", channel_id: "20", guild_id: "30", author: { id: "99", bot: true } };
  socket.dispatch("MESSAGE_CREATE", {
    ...message, id: "12", type: 19, message_reference: reference, referenced_message: original,
  });
  socket.dispatch("MESSAGE_CREATE", {
    ...message, id: "13", type: 19, message_reference: reference, referenced_message: null,
  });
  const guildMessage = {
    id: "10", guildId: "30", channelId: "20", senderId: "40", senderName: "Alice",
    senderIsBot: false, text: "Hello <@99>", mentionedIds: ["99", "75"],
  };
  assert.deepEqual(messages, [
    guildMessage,
    { id: "11", channelId: "20", senderId: "50", senderIsBot: true, text: "Hello <@99>", mentionedIds: [] },
    { ...guildMessage, id: "12", senderName: "alice", mentionedIds: ["99"], referenceId: "18", referencedAuthorId: "99" },
    { ...guildMessage, id: "13", senderName: "alice", mentionedIds: ["99"], referenceId: "18" },
  ]);

  for (const malformed of [
    { id: 10 }, { guild_id: false }, { webhook_id: "90" }, { content: ["text"] }, { mentions: null },
    { author: { id: "40", bot: "false" } }, { author: { id: "40", system: true } },
    { mentions: [{ id: 99 }] }, { type: 6 },
    { type: 19 }, { type: 19, message_reference: { ...reference, type: 1 } },
    { type: 19, message_reference: { ...reference, channel_id: "99" } },
    { type: 19, message_reference: { ...reference, guild_id: "99" } },
    { type: 19, message_reference: reference, referenced_message: { ...original, id: "99" } },
    { type: 19, message_reference: reference, referenced_message: { ...original, webhook_id: "90" } },
  ]) socket.dispatch("MESSAGE_CREATE", { ...message, ...malformed });
  socket.dispatch("MESSAGE_UPDATE", message);
  assert.equal(messages.length, 4);
});

test("sends unpinged native reply and plain messages; typing uses the scoped route", async (t) => {
  const { calls, promise } = setup(t);
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  assert.equal(await transport.send("20", "@everyone <@99>", "10"), "101");
  assert.equal(await transport.send("20", "plain"), "101");
  await transport.typing("20");
  assert.deepEqual(calls.slice(2).map(({ url, init }) => [url, init.method, init.body && JSON.parse(String(init.body))]), [
    [origin + "/api/v1/channels/20/messages", "POST", {
      content: "@everyone <@99>", flags: 4, allowed_mentions: { parse: [], replied_user: false },
      message_reference: { channel_id: "20", message_id: "10" },
    }],
    [origin + "/api/v1/channels/20/messages", "POST", {
      content: "plain", flags: 4, allowed_mentions: { parse: [], replied_user: false },
    }],
    [origin + "/api/v1/channels/20/typing", "POST", undefined],
  ]);
  await assert.rejects(transport.send("20?other", "text"), /target_invalid/);
  await assert.rejects(transport.send("20", "text", "invalid"), /target_invalid/);
  await assert.rejects(transport.send("20", "a".repeat(2001)), /text_invalid/);
  assert.equal(calls.length, 5);
});

test("rejects a non-origin bootstrap before I/O", async (t) => {
  const { calls, promise } = setup(t, { origin: origin + "/api" });
  await assert.rejects(promise, /fluxer_origin_invalid/);
  assert.deepEqual(calls, []);
});

test("rejects cross-origin discovery before credentials are used", async (t) => {
  const { calls, promise } = setup(t, { api: "https://other.invalid/api" });
  await assert.rejects(promise, /fluxer_discovery_endpoint_rejected/);
  assert.equal(calls.length, 1);
  assert.equal(new Headers(calls[0].init.headers).get("Authorization"), null);
});

test("permits only the official split hosts for the official discovery origin", async (t) => {
  const { calls, promise } = setup(t, {
    origin: "https://fluxer.app", api: "https://api.fluxer.app", gateway: "wss://gateway.fluxer.app",
  });
  await nextTurn();
  Socket.sockets[0].ready();
  await promise;
  assert.deepEqual(calls.map(({ url }) => url), [
    "https://fluxer.app/.well-known/fluxer", "https://api.fluxer.app/v1/gateway/bot",
  ]);
});

test("rejects an unexpected gateway registration before opening a socket", async (t) => {
  const { promise } = setup(t, { registeredGateway: "wss://other.invalid/ws" });
  await assert.rejects(promise, /fluxer_gateway_endpoint_rejected/);
  assert.deepEqual(Socket.sockets, []);
});

test("rejects invalid bot identity and destroys the socket", async (t) => {
  const { promise } = setup(t);
  await nextTurn();
  const [socket] = Socket.sockets;
  socket.ready("true");
  await assert.rejects(promise, /fluxer_gateway_identity_invalid/);
  assert.equal(socket.readyState, 3);
});

test("startup abort settles without exposing details", async (t) => {
  const { controller, events, promise } = setup(t);
  await nextTurn();
  const [socket] = Socket.sockets;
  controller.abort(new Error(token));
  await assert.rejects(promise, { message: "fluxer_startup_aborted" });
  assert.equal(socket.readyState, 3);
  assert.deepEqual(events, []);
});

test("fatal auth close reports a stable event and stops an established transport", async (t) => {
  const { events, promise } = setup(t);
  await nextTurn();
  const [socket] = Socket.sockets;
  socket.ready();
  const transport = await promise;
  socket.close(4004);
  assert.deepEqual(events, ["ready", "fluxer_gateway_auth_failed"]);
  await assert.rejects(transport.typing("20"), { message: "fluxer_transport_stopped" });
  await transport.stop();
});

test("abort stops delivery and cancels a pending REST send", async (t) => {
  const { controller, messages, promise } = setup(t, { hangOnSend: true });
  await nextTurn();
  const [socket] = Socket.sockets;
  socket.ready();
  const transport = await promise;
  const pending = transport.send("20", "pending");
  controller.abort(new Error(token));
  await assert.rejects(pending, { message: "fluxer_request_aborted" });
  socket.dispatch("MESSAGE_CREATE", message);
  assert.deepEqual(messages, []);
  await transport.stop();
});

test("rate limits are surfaced without a potentially duplicate send", async (t) => {
  const { calls, promise } = setup(t, { sendStatus: 429 });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  await assert.rejects(transport.send("20", "text"), { message: "fluxer_rate_limited" });
  assert.equal(calls.filter(({ init }) => init.method === "POST").length, 1);
});


test("reconnect resumes the identified shard and preserves replayed messages", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { events, messages, promise } = setup(t);
  await nextTurn();
  Socket.sockets[0].ready();
  await promise;

  Socket.sockets[0].close(1006);
  assert.deepEqual(events, ["ready", "fluxer_gateway_disconnected"]);
  t.mock.timers.tick(1_300);
  await nextTurn();
  const resumed = Socket.sockets[1];
  assert.ok(resumed);
  resumed.frame({ op: 10, d: { heartbeat_interval: 60_000 } });
  assert.deepEqual(resumed.sent[0], { op: 6, d: { token, session_id: "test-session", seq: 1 } });

  resumed.dispatch("MESSAGE_CREATE", message);
  resumed.dispatch("RESUMED", null);
  assert.equal(messages[0]?.id, "10");
  assert.deepEqual(events, ["ready", "fluxer_gateway_disconnected", "ready"]);
});


test("explicit outbound requires the live Fluxer guild and accessible channel", async (t) => {
  const { calls, promise } = setup(t);
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  assert.equal(await transport.inGuild("20", "30"), true);
  assert.equal(await transport.inGuild("20", "31"), false);
  assert.equal(await transport.inGuild("21", "30"), false);
  assert.equal(await transport.inGuild("20?bad", "30"), false);
  assert.equal(calls.length, 5);
});
