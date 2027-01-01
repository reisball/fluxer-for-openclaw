import "./offline-routing.ts";
import { transferClock } from "./fixtures/transfer-clock.ts";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter } from "node:events";
import { openAsBlob } from "node:fs";
import { createServer } from "node:http";
import { mkdtemp, rm, stat, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { after, before, test, type TestContext } from "node:test";
import type { MediaStreamWriter } from "../src/inbound-attachments.ts";
import { SendRejectedError, createTransport, hasNativeHumanAuthor, explicitMentionUsers, type CommunityJoin, type FluxerMessage, type FluxerReaction } from "../src/transport.ts";
import { dispatchInbound, inboundTrigger, prepareApprovalActor, recheckFluxerMenu, resolveAccount } from "../src/channel.ts";
import { createReactionEngine } from "../src/reaction-engine.ts";
import { createQuestionReactions } from "../src/question-reactions.ts";
import { nativeWav } from "./fixtures/voice.ts";

test("explicit user mentions are limited to leading tags on the first line", () => {
  assert.deepEqual(explicitMentionUsers("<@99> <@98> hello\nmore", ["99", "98", "99"]), ["99", "98"]);
  assert.deepEqual(explicitMentionUsers("<@99>", ["99"]), ["99"]);
  for (const text of [
    "<@99>\n<@98> next line",
    "<@99>\n\n    <@98> code",
    "<@99>\r\n    <@98> code",
    "<@99> \t<@98> not space-separated",
    "> <@99> <@98> quote",
    "`<@99> <@98>` code",
  ]) {
    assert.throws(() => explicitMentionUsers(text, ["99", "98"]), /match leading/);
  }
  assert.deepEqual(explicitMentionUsers("<@99> hello\n\n    <@98> code", ["99"]), ["99"]);
});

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
const originalFetch = globalThis.fetch;
before(() => { globalThis.WebSocket = Socket as unknown as typeof WebSocket; });
after(() => { globalThis.WebSocket = originalSocket; });

const message = {
  id: "10", channel_id: "20", guild_id: "30", author: { id: "40", username: "alice" },
  type: 0, content: "Hello <@99>", mentions: [{ id: "99" }],
};

function setup(t: TestContext, overrides: {
  resolveAudioInputBudget?: import("../src/inbound-voice.ts").AudioBudgetReader;
  origin?: string;
  api?: string;
  gateway?: string;
  apiClient?: string;
  registeredGateway?: string;
  gatewayStatus?: number;
  linkPreview?: boolean;
  sendStatus?: number;
  editStatus?: number;
  deleteStatus?: number;
  editResult?: object;
  hangOnSend?: boolean;
  onPrivacyRead?: (url: string, init: RequestInit) => Response;
  onOpenDm?: (url: string, init: RequestInit) => Promise<Response>;
  onPollRead?: () => Response;
  onSend?: (url: string, init: RequestInit) => Promise<Response>;
  media?: (url: string) => Response;
  saveMediaStream?: MediaStreamWriter;
  onJoin?: (member: CommunityJoin) => void;
  onReaction?: (reaction: FluxerReaction) => void | Promise<void>;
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
      return Response.json({ endpoints: { api_public: api, api_client: overrides.apiClient, gateway: discoveredGateway } });
    }
    if (request === api.replace(/\/$/, "") + "/v1/gateway/bot") {
      return Response.json({ url: overrides.registeredGateway ?? discoveredGateway, shards: 1 }, {
        status: overrides.gatewayStatus ?? 200,
      });
    }
    if (request === api.replace(/\/$/, "") + "/v1/users/@me/channels" && overrides.onOpenDm) {
      return overrides.onOpenDm(request, init);
    }
    if (overrides.onPrivacyRead && /\/v1\/(channels|guilds)\//.test(request)) {
      return overrides.onPrivacyRead(request, init);
    }
    if (request === api.replace(/\/$/, "") + "/v1/channels/20") {
      return Response.json({ id: "20", guild_id: "30" });
    }
    if (request === api.replace(/\/$/, "") + "/v1/channels/21") {
      return new Response(null, { status: 403 });
    }
    if (request === api.replace(/\/$/, "") + "/v1/channels/22") {
      return Response.json({ id: "22", type: 1 });
    }
    if (request === api.replace(/\/$/, "") + "/v1/channels/23") {
      return Response.json({ id: "20", guild_id: "30" });
    }
    if (request === api.replace(/\/$/, "") + "/v1/channels/24") {
      return Response.json({ id: "24", guild_id: 30 });
    }
    if (request === api.replace(/\/$/, "") + "/v1/channels/20/messages") {
      if (overrides.onSend) return overrides.onSend(request, init);
      if (overrides.hangOnSend) {
        return new Promise((_, reject) => {
          init.signal?.addEventListener("abort", () => reject(new Error(token)), { once: true });
        });
      }
      return Response.json({ id: "101" }, { status: overrides.sendStatus ?? 200 });
    }
    if (request === api + "/v1/channels/20/messages/501" && overrides.onPollRead) {
      assert.equal(init.method, "GET");
      return overrides.onPollRead();
    }
    if (request === api.replace(/\/$/, "") + "/v1/channels/20/messages/101") {
      if (init.method === "DELETE") return new Response(null, { status: overrides.deleteStatus ?? 204 });
      return Response.json(overrides.editResult ?? { id: "101", channel_id: "20" }, { status: overrides.editStatus ?? 200 });
    }
    if (request.startsWith(api + "/v1/channels/20/messages/101/reactions/")) return new Response(null, { status: 204 });
    if (request === api.replace(/\/$/, "") + "/v1/channels/20/typing") return new Response(null, { status: 204 });
    if (request.includes("/attachments/") && overrides.media) return overrides.media(request);
    throw new Error("Unexpected URL (no network fallback)");
  });
  t.after(() => controller.abort());
  const storedBytes: Buffer[] = [];
  const promise = createTransport({
    resolveAudioInputBudget: overrides.resolveAudioInputBudget ?? (async () => ({ enabled: true, maxBytes: 20 * 1024 * 1024 })),
    saveMediaStream: overrides.saveMediaStream ?? (async (stream, contentType) => {
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array));
      const bytes = Buffer.concat(chunks);
      const id = String(storedBytes.push(bytes));
      return { id, path: "/mock/inbound/" + id, size: bytes.length, contentType };
    }),
    linkPreview: overrides.linkPreview,
    origin: startupOrigin, token, signal: controller.signal,
    onMessage: (message) => messages.push(message),
    onJoin: overrides.onJoin,
    onReaction: overrides.onReaction,
    onReady: () => events.push("ready"),
    onError: (event) => events.push(event),
  });
  return { calls, messages, events, controller, promise, storedBytes };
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
  socket.dispatch("MESSAGE_REACTION_ADD", {
    user_id: "40", channel_id: "20", message_id: "10", emoji: { name: "1️⃣" },
  });
  assert.deepEqual(messages, []);
  assert.deepEqual(events, ["ready"]);
  assert.deepEqual(calls.map(({ url, init }) => [url, new Headers(init.headers).get("Authorization"), init.redirect]), [
    [origin + "/.well-known/fluxer", null, "error"],
    [origin + "/api/v1/gateway/bot", "Bot " + token, "error"],
  ]);
  await transport.stop();
  assert.equal(socket.readyState, 3);
});

test("normalizes native guild sender, mention IDs, and scoped reply metadata", async (t) => {
  const { messages, promise } = setup(t);
  await nextTurn();
  const [socket] = Socket.sockets;
  socket.ready();
  await promise;
  socket.dispatch("MESSAGE_CREATE", {
    ...message, author: { id: "40", global_name: "Alice\u0007", bot: false },
    mentions: [{ id: "99" }, { id: "99" }, { id: "75" }],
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
  assert.equal(messages.length, 3);
});

test("native author evidence stays with the transport post and respects current channel admission", async t => {
  const { messages, promise } = setup(t);
  await nextTurn();
  const [socket] = Socket.sockets;
  socket.ready();
  const transport = await promise;
  t.after(() => transport.stop());
  socket.dispatch("MESSAGE_CREATE", { ...message, type: 19,
    message_reference: { channel_id: "20", message_id: "18", guild_id: "30" },
    referenced_message: { id: "18", channel_id: "20", guild_id: "30", author: { id: "41" } } });
  socket.dispatch("MESSAGE_CREATE", { ...message, id: "11", author: { id: "42", bot: true } });
  const [post, bot] = messages;
  assert.equal(hasNativeHumanAuthor(post), true);
  assert.equal(hasNativeHumanAuthor(bot), false);
  assert.equal(hasNativeHumanAuthor({ ...post }), false);

  const channel = "fluxer-for-openclaw";
  const lab = { enabled: true, origin, token, agentId: "example",
    access: { channelAllowFrom: { "20": ["40"] } } };
  const route = { agentId: "example", sessionKey: "agent:example:fluxer-for-openclaw:channel:lab-20", matchedBy: "binding.peer" };
  const calls: any[] = [];
  const turns: any[] = [];
  const proof = { ingress: { admission: "drop" } };
  async function send(accounts: object) {
    const cfg = { channels: { [channel]: { accounts } } };
    const ctx = { cfg, account: resolveAccount(cfg, {}, "lab"), channelRuntime: {
      routing: { resolveAgentRoute: () => route },
      inbound: {
        ingress: { resolveStable(input: unknown) { calls.push(input); return proof; } },
        buildContext: (input: unknown) => input,
        dispatch: async ({ ctxPayload }: any) => { turns.push(ctxPayload); },
      },
    } };
    await dispatchInbound(ctx, transport, post, () => {});
  }
  await send({ lab });
  assert.equal(turns.length, 0);
  assert.equal(calls[0].identity.authentication, "verified");
  assert.equal(calls[0].subject.stableId, "40");
  assert.equal(calls[0].groupPolicy, "allowlist");
  assert.deepEqual(calls[0].groupAllowFrom, ["40"]);
  proof.ingress.admission = "dispatch";
  await send({ lab });
  assert.equal(turns[0].channelIngress, proof);
  await send({ lab, other: { ...lab, enabled: false, origin: "https://second.invalid" } });
  assert.equal(calls.length, 2);
  assert.equal(turns[1].extra.SenderId, "lab:40");
  assert.equal(turns[1].channelIngress, undefined);
  post.senderId = "41";
  assert.equal(hasNativeHumanAuthor(post), false);
});

test("only original single-origin DMs attest the author, never menu or approval reactions", async t => {
  const { messages, promise } = setup(t);
  await nextTurn();
  const [socket] = Socket.sockets;
  socket.ready();
  const transport = await promise;
  t.after(() => transport.stop());
  socket.dispatch("MESSAGE_CREATE", {
    id: "11", channel_id: "21", channel_type: 1, author: { id: "50" },
    type: 0, content: "Hello", mentions: [],
  });
  const lab = { enabled: true, origin, token, agentId: "example", dm: { policy: "allowlist", allowFrom: ["50"] } };
  const observations: unknown[] = [];
  function context(accounts: object) {
    const cfg = { channels: { "fluxer-for-openclaw": { accounts } } };
    return { cfg, account: resolveAccount(cfg, {}, "lab"), channelRuntime: {
      routing: { resolveAgentRoute: () => ({ agentId: "example", matchedBy: "binding.peer" }) },
      inbound: { ingress: { resolveStable(input: { identity?: unknown }) {
        observations.push(input.identity);
        return { ingress: { admission: "drop" } };
      } } },
    } };
  }
  const ctx = context({ lab });
  const multi = context({ lab, other: { ...lab, enabled: false, origin: "https://second.invalid" } });
  await dispatchInbound(ctx, transport, messages[0], () => {});
  await dispatchInbound(multi, transport, messages[0], () => {});
  const reaction = { channelId: "21", userId: "50", messageId: "11", emoji: "1️⃣" };
  await recheckFluxerMenu(ctx, transport, reaction, {
    channelId: "21", userId: "50", scope: "direct", sessionKey: "dm", sessionId: "current",
  }, "model");
  await prepareApprovalActor(ctx, ctx.cfg, transport, { ...reaction, emoji: "👍" }, "dm", "/approve example allow-once");
  assert.deepEqual(observations, [{ authentication: "verified" }, undefined, undefined, undefined]);
});

test("admits only explicitly typed one-to-one DMs among guild-less gateway messages", async (t) => {
  const { calls, messages, promise } = setup(t);
  await nextTurn();
  const [socket] = Socket.sockets;
  socket.ready();
  await promise;

  const dm = {
    id: "11", channel_id: "21", channel_type: 1, author: { id: "50", username: "alice" },
    type: 0, content: "Hello", mentions: [],
  };
  socket.dispatch("MESSAGE_CREATE", dm);
  socket.dispatch("MESSAGE_CREATE", { ...dm, id: "12", guild_id: null });

  for (const patch of [
    { channel_type: 3 }, { channel_type: 3, guild_id: "30" },
    { channel_type: undefined }, { channel_type: undefined, guild_id: null },
    { channel_type: 0 }, { channel_type: 999 }, { channel_type: "1" },
    { guild_id: "30" }, { guild_id: "" }, { guild_id: false },
  ]) socket.dispatch("MESSAGE_CREATE", { ...dm, id: "13", ...patch });

  const directMessage = {
    id: "11", scope: "direct", channelId: "21", senderId: "50", senderName: "alice",
    senderIsBot: false, text: "Hello", mentionedIds: [],
  };
  assert.deepEqual(messages, [directMessage, { ...directMessage, id: "12" }]);
  assert.equal(calls.length, 2, "classification uses the raw dispatch without a channel lookup");
});

const reaction = {
  user_id: "40", channel_id: "20", message_id: "10", guild_id: "30", emoji: { name: "1️⃣" },
};

test("ask_user posts the question then PUTs each offered keycap on that exact message", async t => {
  try { import.meta.resolve("openclaw/plugin-sdk/question-gateway-runtime"); }
  catch (error) {
    if (error.code !== "ERR_MODULE_NOT_FOUND" || process.env.OPENCLAW_SDK_ROOT) throw error;
    return t.skip("Requires an installed OpenClaw peer SDK");
  }
  const { questionGatewayRuntime: sdk } = await import("openclaw/plugin-sdk/question-gateway-runtime");
  const chosen = Promise.withResolvers<string>();
  t.mock.method(sdk, "resolveOption", async ({ optionValue }) => {
    chosen.resolve(optionValue);
    return { status: "answered" };
  });
  const { calls, promise } = setup(t, { onReaction: event => engine.react(event) });
  await nextTurn();
  const [socket] = Socket.sockets;
  socket.ready();
  const transport = await promise;
  const engine = createReactionEngine(transport);
  const questions = createQuestionReactions(engine, () => "2026.12.14", () => true);
  const questionId = "ask_" + "a".repeat(32);
  const buttons = ["Left", "Middle", "Right"].map((label, index) => ({
    label, action: { type: "question" as const, questionId, optionValue: "choice-" + index },
  }));
  await questions.deliver({
    channelData: { askUser: { questionId } },
    presentation: { blocks: [{ type: "text", text: "Which direction?" }, { type: "buttons", buttons }] },
  }, {
    cfg: {}, accountId: "lab", senderId: "40", sessionKey: "agent:main:fixture", signal: transport.signal,
    message: { id: "10", channelId: "20", guildId: "30", senderId: "40", senderIsBot: false, text: "Go", mentionedIds: [] },
    authorize: async () => true,
  }, text => transport.send("20", text, "10"));
  await nextTurn();
  const url = origin + "/api/v1/channels/20/messages";
  assert.deepEqual(calls.slice(2).map(c => [c.init.method, decodeURIComponent(c.url)]), [
    ["POST", url], ...["1️⃣", "2️⃣", "3️⃣"].map(emoji => ["PUT", url + "/101/reactions/" + emoji + "/@me"]),
  ]);
  assert.match(JSON.parse(String(calls[2].init.body)).content, /Which direction\?[\s\S]*2️⃣ Middle/);
  socket.dispatch("MESSAGE_REACTION_ADD", { ...reaction, message_id: "101", emoji: { name: "2️⃣" } });
  assert.equal(await chosen.promise, "choice-1");
  await transport.stop();
});

test("delivers only opted-in wire reaction additions from a READY shard without changing messages", async (t) => {
  const reactions: FluxerReaction[] = [];
  const { calls, messages, promise } = setup(t, { onReaction: (event) => { reactions.push(event); } });
  await nextTurn();
  const [socket] = Socket.sockets;
  socket.dispatch("MESSAGE_REACTION_ADD", reaction);
  assert.deepEqual(reactions, []);
  socket.ready();
  const transport = await promise;
  socket.dispatch("MESSAGE_REACTION_ADD", reaction);
  socket.dispatch("MESSAGE_REACTION_ADD", { ...reaction, guild_id: undefined, emoji: { id: null, name: "🔟" } });
  socket.dispatch("MESSAGE_REACTION_REMOVE", reaction);
  socket.dispatch("MESSAGE_REACTION_REMOVE_ALL", reaction);
  socket.dispatch("MESSAGE_REACTION_REMOVE_EMOJI", reaction);
  socket.dispatch("MESSAGE_CREATE", message);
  assert.deepEqual(reactions, [
    { userId: "40", channelId: "20", messageId: "10", guildId: "30", emoji: "1️⃣" },
    { userId: "40", channelId: "20", messageId: "10", emoji: "🔟" },
  ]);
  assert.equal(messages.length, 1);
  assert.equal(calls.length, 2, "reaction delivery needs no REST request");
  await transport.stop();
  socket.dispatch("MESSAGE_REACTION_ADD", reaction);
  assert.equal(reactions.length, 2);
});

test("approval reviewers must be human guild members or the sole human DM recipient", async t => {
  let user: object = { id: "40" };
  const { promise } = setup(t, { onPrivacyRead(url) {
    if (url.endsWith("/guilds/11/members/40")) return Response.json({ user });
    if (url.endsWith("/channels/22")) return Response.json({ id: "22", type: 1, recipients: [user] });
    return new Response(null, { status: 404 });
  } });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  for (const guild of ["11", undefined]) {
    user = { id: "40" };
    assert.equal(await transport.isHumanReviewer("22", guild, "40"), true);
    for (user of [{ id: "40", bot: true }, { id: "40", system: true }, { id: "41" }, {}]) {
      assert.equal(await transport.isHumanReviewer("22", guild, "40"), false);
    }
  }
});

test("sends a DM menu reply and delivers single and batched additions without guild scope", async (t) => {
  const reactions: FluxerReaction[] = [];
  const channelUrl = origin + "/api/v1/channels/22";
  const { calls, promise } = setup(t, {
    onReaction: (event) => { reactions.push(event); },
    onPrivacyRead: (url, init) => {
      if (url === channelUrl && init.method === "GET") {
        return Response.json({ id: "22", type: 1, recipients: [{ id: "40" }] });
      }
      if (url === channelUrl + "/messages" && init.method === "POST") {
        return Response.json({ id: "101", channel_id: "22" });
      }
      throw new Error("Unexpected DM request");
    },
  });
  await nextTurn();
  const [socket] = Socket.sockets;
  socket.ready();
  const transport = await promise;
  assert.equal(await transport.isDirectConversation("22", "40"), true);
  assert.equal(await transport.send("22", "Choose", "10"), "101");
  assert.deepEqual(JSON.parse(String(calls.at(-1)?.init.body)).message_reference, {
    channel_id: "22", message_id: "10",
  });

  const target = { channel_id: "22", message_id: "101" };
  socket.dispatch("MESSAGE_REACTION_ADD", { ...target, user_id: "40", emoji: { name: "1️⃣" } });
  socket.dispatch("MESSAGE_REACTION_ADD_MANY", {
    ...target, guild_id: null, reactions: [{ user_id: "40", emoji: { id: null, name: "2️⃣" } }],
  });
  assert.deepEqual(reactions, [
    { channelId: "22", messageId: "101", userId: "40", emoji: "1️⃣" },
    { channelId: "22", messageId: "101", userId: "40", emoji: "2️⃣" },
  ]);
  assert.equal(calls.length, 4, "wire reactions do not trigger REST lookups");
});

test("rejects malformed DM additions and batch entries that override the target", async (t) => {
  const reactions: FluxerReaction[] = [];
  const { promise } = setup(t, { onReaction: (event) => { reactions.push(event); } });
  await nextTurn();
  const [socket] = Socket.sockets;
  socket.ready();
  await promise;
  const target = { channel_id: "22", message_id: "101" };
  const entry = { user_id: "40", emoji: { name: "1️⃣" } };
  socket.dispatch("MESSAGE_REACTION_ADD", { ...target, ...entry, guild_id: false });
  socket.dispatch("MESSAGE_REACTION_ADD", { ...target, ...entry, user_id: "0" });
  socket.dispatch("MESSAGE_REACTION_ADD_MANY", {
    ...target, reactions: [{ ...entry, guild_id: "30" }, { ...entry, channel_id: "20" }, entry],
  });
  assert.deepEqual(reactions, [{ channelId: "22", messageId: "101", userId: "40", emoji: "1️⃣" }]);
});

test("validates batch scope and each ordered addition independently", async (t) => {
  const reactions: FluxerReaction[] = [];
  const { promise } = setup(t, { onReaction: (event) => { reactions.push(event); } });
  await nextTurn();
  const [socket] = Socket.sockets;
  socket.ready();
  await promise;

  const scope = { channel_id: "20", message_id: "10", guild_id: "30" };
  const entry = { user_id: "40", emoji: { name: "1️⃣" } };
  socket.dispatch("MESSAGE_REACTION_ADD_MANY", {
    ...scope,
    reactions: [
      { ...entry, member: { user: { id: "40" } } },
      null, { member: { user: { id: "40" } }, emoji: entry.emoji },
      { ...entry, member: { user: { id: "41" } } },
      { ...entry, message_id: "123" },
      { ...entry, emoji: { id: "123", name: "2️⃣" } },
      { ...entry, emoji: { name: "3⃣" } },
      { user_id: "42", emoji: { name: "👍🏽" } },
    ],
  });
  for (const batch of [
    { ...scope, reactions: entry },
    { ...scope, reactions: [entry], user_id: "42" },
    { ...scope, guild_id: 30, reactions: [entry] },
    { ...scope, message_id: undefined, reactions: [{ ...entry, message_id: "10" }] },
    { ...scope, reactions: Array(513).fill(entry) },
  ]) socket.dispatch("MESSAGE_REACTION_ADD_MANY", batch);
  assert.deepEqual(reactions, [
    { userId: "40", channelId: "20", messageId: "10", guildId: "30", emoji: "1️⃣" },
    { userId: "40", channelId: "20", messageId: "10", guildId: "30", emoji: "3⃣" },
    { userId: "42", channelId: "20", messageId: "10", guildId: "30", emoji: "👍🏽" },
  ]);
});

test("rejects malformed or ambiguous single reaction additions", async (t) => {
  const reactions: FluxerReaction[] = [];
  const { promise } = setup(t, { onReaction: (event) => { reactions.push(event); } });
  await nextTurn();
  const [socket] = Socket.sockets;
  socket.ready();
  await promise;
  for (const changes of [
    { user_id: 40 }, { channel_id: "020" }, { message_id: "0" },
    { message_id: "18446744073709551616" }, { guild_id: "" },
    { user_id: undefined, member: { user: { id: "40" } } },
    { member: { user: { id: "41" } } }, { reactions: [] },
    { emoji: "1️⃣" }, { emoji: { id: "42", name: "1️⃣" } }, { emoji: { id: false, name: "1️⃣" } },
    { emoji: { name: "1️⃣", animated: true } }, { emoji: { name: "\uFE0F" } },
    { emoji: { name: "1" } }, { emoji: { name: "foo" } }, { emoji: { name: " 1️⃣" } },
    { emoji: { name: "1️⃣2️⃣" } }, { emoji: { name: "1️⃣\u200D" } },
  ]) socket.dispatch("MESSAGE_REACTION_ADD", { ...reaction, ...changes });
  assert.deepEqual(reactions, []);
});

test("contains reaction callback errors without leaking them or interrupting later delivery", async (t) => {
  const { events, messages, promise } = setup(t, {
    onReaction: ({ emoji }) => {
      if (emoji === "1️⃣") throw new Error(token);
      return Promise.reject(new Error(token));
    },
  });
  await nextTurn();
  const [socket] = Socket.sockets;
  socket.ready();
  await promise;
  socket.dispatch("MESSAGE_REACTION_ADD_MANY", {
    channel_id: "20", message_id: "10",
    reactions: [{ user_id: "40", emoji: { name: "1️⃣" } }, { user_id: "40", emoji: { name: "2️⃣" } }],
  });
  socket.dispatch("MESSAGE_CREATE", message);
  await nextTurn();
  assert.deepEqual(events, ["ready", "fluxer_reaction_handler_failed", "fluxer_reaction_handler_failed"]);
  assert.equal(messages.length, 1);
});

test("sends stickers as single-use JSON with unchanged mention controls", async (t) => {
  const { calls, promise } = setup(t);
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  assert.equal(await transport.sendStickers("20", ["70", "71"]), "101");

  const posts = calls.filter(({ init }) => init.method === "POST");
  assert.equal(posts.length, 1);
  const [{ url, init }] = posts;
  assert.ok(init.body instanceof ReadableStream);
  assert.equal((init as RequestInit & { duplex?: string }).duplex, "half");
  const request = new Request(url, init);
  assert.equal(request.headers.get("content-type"), "application/json");
  assert.deepEqual(await request.json(), {
    allowed_mentions: { parse: [], replied_user: false }, sticker_ids: ["70", "71"],
  });
  assert.equal(request.bodyUsed, true);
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
      content: "@everyone <@99>", flags: 0, allowed_mentions: { parse: [], replied_user: false },
      message_reference: { channel_id: "20", message_id: "10" },
    }],
    [origin + "/api/v1/channels/20/messages", "POST", {
      content: "plain", flags: 0, allowed_mentions: { parse: [], replied_user: false },
    }],
    [origin + "/api/v1/channels/20/typing", "POST", undefined],
  ]);
  await assert.rejects(transport.send("20?other", "text"), /target_invalid/);
  await assert.rejects(transport.send("20", "text", "invalid"), /target_invalid/);
  await assert.rejects(transport.send("20", "a".repeat(3901)), /text_invalid/);
  assert.equal(calls.length, 5);
});

for (const linkPreview of [true, false]) {
  test(`text link previews ${linkPreview} preserve silent sends and reply references`, async (t) => {
    const { calls, promise } = setup(t, { linkPreview });
    await nextTurn();
    Socket.sockets[0].ready();
    const transport = await promise;
    await transport.send("20", "https://example.com", "10", { silent: true });
    const body = JSON.parse(String(calls.at(-1)!.init.body));
    assert.equal(body.flags, linkPreview ? 4096 : 4100);
    assert.deepEqual(body.allowed_mentions, { parse: [], replied_user: false });
    assert.equal(body.message_reference.message_id, "10");
  });
}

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

const cloud = { origin: "https://fluxer.com", api: "https://fluxer.com/api", gateway: "wss://gateway.fluxer.com" };
const legacyCloud = { origin: "https://fluxer.app", api: "https://api.fluxer.app", gateway: "wss://gateway.fluxer.app" };

for (const instance of [cloud, legacyCloud]) {
  test("accepts pinned Cloud discovery for " + instance.origin, async (t) => {
    const { calls, promise } = setup(t, instance);
    const sockets = Socket.sockets;
    const [transport] = await Promise.all([promise, nextTurn().then(() => sockets[0].ready())]);
    assert.deepEqual(calls.map(({ url }) => url), [
      instance.origin + "/.well-known/fluxer", instance.api + "/v1/gateway/bot",
    ]);
    await transport.stop();
  });

  test("rejects foreign Cloud endpoints before authentication for " + instance.origin, async (t) => {
    const other = instance === cloud ? legacyCloud : cloud;
    for (const bad of [
      { ...instance, gateway: other.gateway }, { ...instance, api: other.api },
      { origin, gateway: instance.gateway }, { origin, api: instance.api },
    ]) {
      const { calls, promise } = setup(t, bad);
      await assert.rejects(promise, /fluxer_discovery_endpoint_rejected/);
      assert.equal(calls.length, 1);
      assert.equal(new Headers(calls[0].init.headers).get("Authorization"), null);
    }
  });
}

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
  await assert.rejects(transport.send("20", "text"), (e: unknown) => e instanceof SendRejectedError && e.message === "fluxer_rate_limited");
  assert.equal(calls.filter(({ init }) => init.method === "POST").length, 1);
});


test("gateway callbacks keep their account context after reload and reconnect", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const context = new AsyncLocalStorage<string>();
  const retired = context.run("retired", () => setup(t));
  await nextTurn();
  const old = Socket.sockets[0];
  old.ready();
  await retired.promise;
  retired.controller.abort();

  const seen: string[] = [];
  async function start(account: string) {
    const controller = new AbortController();
    t.after(() => controller.abort());
    const record = (event: string) => seen.push(account + ":" + event + ":" + context.getStore());
    const connected = context.run(account, () => createTransport({
      origin, token: token + account, signal: controller.signal,
      saveMediaStream: async () => { throw new Error("unexpected attachment"); },
      onReady: () => record("ready"),
      onError: event => record(event),
      onMessage: msg => record(msg.id),
    }));
    await nextTurn();
    const socket = Socket.sockets.at(-1)!;
    context.run("retired", () => socket.ready());
    await connected;
    return socket;
  }
  const a = await start("a");
  const b = await start("b");
  // A reused socket may emit in an earlier instance's context or a sibling account's.
  context.run("retired", () => {
    old.dispatch("MESSAGE_CREATE", message);
    a.dispatch("MESSAGE_CREATE", message);
    b.dispatch("MESSAGE_CREATE", { ...message, id: "11", guild_id: undefined, channel_type: 1 });
    a.close(1006);
    assert.equal(context.getStore(), "retired");
  });
  t.mock.timers.tick(1_300);
  await nextTurn();
  const resumed = Socket.sockets.at(-1)!;
  assert.notEqual(resumed, b);
  context.run("b", () => {
    resumed.frame({ op: 10, d: { heartbeat_interval: 60_000 } });
    resumed.dispatch("MESSAGE_CREATE", { ...message, id: "12" });
    resumed.dispatch("RESUMED", null);
    assert.equal(context.getStore(), "b");
  });
  assert.deepEqual(retired.messages, []);
  assert.deepEqual(seen, [
    "a:ready:a", "b:ready:b", "a:10:a", "b:11:b",
    "a:fluxer_gateway_disconnected:a", "a:12:a", "a:ready:a",
  ]);
});

test("reconnect resumes the identified shard and preserves replayed messages", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { events, messages, promise } = setup(t);
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;

  Socket.sockets[0].close(1006);
  assert.equal(transport.signal.aborted, false);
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


test("own reaction path limit applies after normalization; stopped transport cannot mutate", async (t) => {
  const { calls, promise } = setup(t);
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  const name = "a".repeat(61);
  await transport.setOwnReaction("20", "101", "<a:" + name + ":42>", false);
  assert.equal(calls.at(-1)?.url, origin + "/api/v1/channels/20/messages/101/reactions/" + name + "%3A42/@me");
  const count = calls.length;
  await assert.rejects(transport.setOwnReaction("20", "101", name + "a:42", false), /emoji_invalid/);
  await transport.stop();
  await assert.rejects(transport.setOwnReaction("20", "101", "👍", true), /transport_stopped/);
  assert.equal(calls.length, count);
});

test("explicit outbound community lookup requires a matching accessible Fluxer channel with a valid guild", async (t) => {
  const { calls, promise } = setup(t);
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  assert.deepEqual(await transport.resolveOutboundChannel("20"), { kind: "community", guildId: "30" });
  assert.deepEqual(await transport.resolveOutboundChannel("22"), { kind: "direct" });
  for (const target of ["21", "23", "24", "20?bad"]) {
    assert.equal(await transport.resolveOutboundChannel(target), undefined, target);
  }
  assert.deepEqual(calls.slice(2).map(({ url, init }) => [
    url, init.method, new Headers(init.headers).get("Authorization"), init.redirect,
  ]), ["20", "22", "21", "23", "24"].map(id =>
    [origin + "/api/v1/channels/" + id, "GET", "Bot " + token, "error"]));
});


test("verified current images reach stock SDK media facts only after all inbound gates", async (t) => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mNgYPgPAAEDAQA2dBFAAAAAAElFTkSuQmCC", "base64");
  const attachment = {
    id: "55", filename: "photo.png", size: png.length, content_type: "image/png",
    url: origin + "/media/attachments/20/55/photo.png",
  };
  let mediaAvailable = true;
  let saveAvailable = true;
  let saveAttempts = 0;
  const { calls, messages, promise, controller } = setup(t, {
    media: () => mediaAvailable ? new Response(png, { headers: { "Content-Type": "image/png" } }) :
      new Response(null, { status: 404 }),
    async saveMediaStream(stream, mime, dir, maxBytes, fileName) {
      saveAttempts++;
      if (!saveAvailable) throw new Error("private SDK error");
      assert.equal(mime, "image/png");
      assert.equal(dir, "inbound");
      assert.equal(maxBytes, png.length);
      assert.equal(fileName, "photo.png");
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array));
      assert.deepEqual(Buffer.concat(chunks), png);
      return { path: "/mock/inbound/photo.png", id: "photo.png", size: png.length };
    },
  });
  await nextTurn();
  const [socket] = Socket.sockets;
  socket.ready();
  const transport = await promise;
  const cfg = { channels: { "fluxer-for-openclaw": { accounts: { fixture: {
    enabled: true, origin, token, agentId: "fixture",
    access: { communityIds: ["30"], channelIds: ["20"], bots: { allowFrom: ["40"] } },
  } } } } };
  const account = resolveAccount(cfg);
  let matchedBy = "binding.peer";
  const contexts: any[] = [];
  const logs: string[] = [];
  const ctx = {
    account, cfg, abortSignal: controller.signal,
    channelRuntime: {
      routing: { resolveAgentRoute: () => ({ agentId: "fixture", sessionKey: "fixture-session", matchedBy }) },
      inbound: {
        buildContext: (facts: any) => facts,
        dispatch: async ({ ctxPayload }: any) => { contexts.push(ctxPayload); },
      },
    },
  };
  async function dispatch(patch: Record<string, unknown>, allowBot = false) {
    socket.dispatch("MESSAGE_CREATE", { ...message, content: "", attachments: [attachment], ...patch });
    const inbound = messages.at(-1)!;
    await dispatchInbound(ctx, transport, inbound, (_level, event) => logs.push(event), () => allowBot);
  }
  const startCalls = calls.length;
  for (const patch of [
    { guild_id: "35" }, { channel_id: "21" }, { mentions: [] }, { author: { id: "99", bot: true } },
    { author: { id: "40", bot: true } }, { author: { id: "41", bot: true } },
  ]) await dispatch(patch);
  matchedBy = "default";
  await dispatch({});
  matchedBy = "binding.peer";

  const reference = { channel_id: "20", message_id: "18", guild_id: "30" };
  const original = { id: "18", channel_id: "20", guild_id: "30", author: { id: "99", bot: true }, attachments: [attachment] };
  await dispatch({ attachments: [], embeds: [{ image: { url: attachment.url } }], message_snapshots: [{ attachments: [attachment] }] });
  await dispatch({ attachments: [], type: 19, mentions: [], message_reference: reference, referenced_message: original });
  assert.equal(calls.length, startCalls);
  assert.equal(saveAttempts, 0);
  assert.deepEqual(contexts, []);

  await dispatch({ type: 19, mentions: [], message_reference: reference, referenced_message: original });
  await dispatch({ content: "<@99> Caption with <https://example.invalid>" });
  const media = [{ path: "/mock/inbound/photo.png", contentType: "image/png", fileName: "photo.png", kind: "image" }];
  assert.deepEqual(contexts[0].media, media);
  assert.deepEqual(contexts[0].message, { body: "[image attached]", bodyForAgent: "[image attached]", rawBody: "" });
  assert.equal(contexts[0].reply.replyToId, "18");
  assert.equal(contexts[0].access.mentions.wasMentioned, true);
  assert.deepEqual(contexts[1].media, media);
  assert.equal(contexts[1].message.body, "Caption with <https://example.invalid>");

  mediaAvailable = false;
  await dispatch({});
  assert.equal(contexts.length, 2);
  await dispatch({ content: "<@99> Still deliver this caption" });
  assert.equal(Object.hasOwn(contexts[2], "media"), false);
  assert.equal(contexts[2].message.body, "Still deliver this caption");
  mediaAvailable = true;
  saveAvailable = false;
  await dispatch({});
  assert.equal(contexts.length, 3);
  assert.equal(saveAttempts, 3);

  const fetches = calls.slice(startCalls).filter(({ url }) => url.includes("/attachments/"));
  assert.equal(fetches.length, 5);
  assert.ok(fetches.every(({ url, init }) => url === attachment.url &&
    init.redirect === "error" && init.credentials === "omit" && !new Headers(init.headers).has("Authorization")));
  assert.equal(JSON.stringify(contexts).includes(attachment.url), false);
  assert.ok(logs.includes("inbound_images_skipped"));
  assert.equal(logs.join("").includes("private SDK error"), false);
});

test("admitted turns get one safe attachment failure notice while usable input still dispatches", async t => {
  const leak = "PRIVATE https://hidden.invalid/signed-link @everyone";
  let responseBodyRead = false;
  let responseBodyCancelled = 0;
  const { calls, messages, promise, storedBytes } = setup(t, {
    media: url => {
      const id = Number(url.split("/").at(-2));
      if (id === 60) return new Response("a");
      const status = ({ 61: 404, 62: 404, 63: 413, 64: 415, 65: 502 } as Record<number, number>)[id];
      return new Response(new ReadableStream({
        pull(controller) {
          responseBodyRead = true;
          controller.enqueue(Buffer.from(id === 61 ? "This content is no longer available." : leak));
          controller.close();
        },
        cancel() { responseBodyCancelled++; },
      }, { highWaterMark: 0 }), { status, headers: { "content-type": "text/plain; charset=utf-8" } });
    },
  });
  const attachments = [60, 61, 62, 63, 64, 65, 66].map(id => ({
    id: String(id), filename: `${id}.txt`, size: 1, content_type: "text/plain",
    url: `${origin}/attachments/20/${id}/${id}.txt`, ...(id === 66 ? { expired: true } : {}),
  }));
  await nextTurn();
  const [socket] = Socket.sockets;
  socket.ready();
  const transport = await promise;
  const cfg = { channels: { "fluxer-for-openclaw": { accounts: { fixture: {
    enabled: true, origin, token, agentId: "fixture",
    access: { communityIds: ["30"], channelIds: ["20"], bots: { allowFrom: ["40"] } },
  } } } } };
  let matchedBy = "binding.peer";
  const contexts: any[] = [];
  const account = resolveAccount(cfg);
  const ctx = { account, cfg, channelRuntime: {
    routing: { resolveAgentRoute: () => ({ agentId: "fixture", sessionKey: "fixture", matchedBy }) },
    inbound: { buildContext: (facts: any) => facts,
      dispatch: async ({ ctxPayload }: any) => { contexts.push(ctxPayload); } },
  } };
  const log = t.mock.fn();
  async function dispatch(id: string, patch: Record<string, unknown> = {}) {
    socket.dispatch("MESSAGE_CREATE", { ...message, id, content: "", attachments: [attachments[1]], ...patch });
    await dispatchInbound(ctx, transport, messages.at(-1)!, log, () => false);
  }
  const startupCalls = calls.length;
  await dispatch("100", { mentions: [] });
  await dispatch("101", { guild_id: "31" });
  await dispatch("102", { author: { id: "40", bot: true } });
  await dispatch("103", { mentions: [], attachments: [attachments[6]] });
  matchedBy = "default";
  await dispatch("104");
  matchedBy = "binding.peer";
  assert.equal(calls.length, startupCalls);
  assert.deepEqual(contexts, []);

  await dispatch("105", { content: "<@99> Keep the caption", attachments });
  await dispatch("106");
  await dispatch("107", { attachments: [attachments[5]] });
  await dispatch("108", { attachments: [attachments[6]] });
  const posts = calls.filter(({ url }) => url.endsWith("/messages")).map(({ init }) =>
    JSON.parse(String(init.body)));
  assert.equal(posts.length, 4);
  assert.deepEqual(posts.map(post => post.message_reference?.message_id), ["105", "106", "107", "108"]);
  assert.match(posts[0].content, /too large/i);
  assert.match(posts[0].content, /file type/i);
  assert.equal(posts[0].content.match(/no longer available/gi)?.length, 1);
  assert.match(posts[1].content, /no longer available/i);
  assert.match(posts[2].content, /couldn’t read/i);
  assert.equal(posts[2].content, posts[3].content);
  assert.doesNotMatch(JSON.stringify({ posts, contexts, logs: log.mock.calls.map(call => call.arguments) }),
    /hidden\.invalid|PRIVATE|@everyone|instance\.invalid/);
  assert.equal(responseBodyRead, false);
  assert.equal(responseBodyCancelled, 7);
  assert.deepEqual(storedBytes, [Buffer.from("a")]);
  assert.equal(contexts.length, 1);
  assert.deepEqual(contexts[0].message, { body: "Keep the caption", bodyForAgent: "Keep the caption", rawBody: "Keep the caption" });
  assert.deepEqual(contexts[0].media.map((item: any) => item.fileName), ["60.txt"]);
});

test("native voice resolves the current SDK budget before fetching and allows an eligible fallback", async t => {
  const wav = nativeWav();
  const cfg = { tools: { media: { audio: { maxBytes: 1 }, models: [
    { provider: "first", capabilities: ["audio"] },
    { provider: "fallback", capabilities: ["audio"], maxBytes: wav.length },
  ] } } };
  const lookup = t.mock.fn(async ({ cfg: current }: { cfg: typeof cfg }) => {
    assert.equal(current, cfg);
    return { enabled: true as const, maxBytes: wav.length };
  });
  const { calls, messages, promise } = setup(t, {
    resolveAudioInputBudget: lookup,
    media: () => new Response(new Uint8Array(wav), { headers: { "content-type": "audio/wav" } }),
  });
  await nextTurn();
  const [socket] = Socket.sockets;
  socket.ready();
  const transport = await promise;
  const audio = { id: "55", filename: "voice.wav", content_type: "audio/wav", size: wav.length,
    url: origin + "/media/attachments/20/55/voice.wav" };
  socket.dispatch("MESSAGE_CREATE", { ...message, content: "", flags: 8192, attachments: [audio] });
  const get = () => transport.downloadVoice(messages[0], transport.signal, cfg);
  assert.equal(lookup.mock.callCount(), 0);
  const before = calls.length;
  assert.deepEqual(await get(), { format: "wav", bytes: wav });
  lookup.mock.mockImplementation(async () => ({ enabled: true, maxBytes: wav.length - 1 }));
  await assert.rejects(get());
  lookup.mock.mockImplementation(async () => ({ enabled: false }));
  await assert.rejects(get());
  lookup.mock.mockImplementation(async () => { throw new Error("no budget"); });
  await assert.rejects(get());
  const pending = Promise.withResolvers<{ enabled: true; maxBytes: number }>();
  lookup.mock.mockImplementation(() => pending.promise);
  const stop = new AbortController();
  const stopped = transport.downloadVoice(messages[0], stop.signal, cfg);
  stop.abort();
  await assert.rejects(stopped, { name: "AbortError" });
  pending.resolve({ enabled: true, maxBytes: wav.length });
  await nextTurn();
  assert.equal(lookup.mock.callCount(), 5);
  assert.equal(calls.length, before + 1);
});

test("voice gateway detection needs the native flag and empty text; approved downloads isolate auth", async (t) => {
  const wav = nativeWav();
  const clientBase = origin + "/client/api";
  const { calls, messages, promise } = setup(t, {
    apiClient: clientBase,
    media: () => new Response(new Uint8Array(wav), { headers: { "content-type": "audio/wav" } }),
  });
  await nextTurn();
  const [socket] = Socket.sockets;
  socket.ready();
  const transport = await promise;
  const audio = { id: "55", filename: "voice.wav", content_type: "audio/wav", size: wav.length,
    url: origin + "/media/attachments/20/55/voice.wav" };
  const raw = { ...message, content: "", mentions: [], attachments: [audio] };
  socket.dispatch("MESSAGE_CREATE", { ...raw, id: "50" });
  socket.dispatch("MESSAGE_CREATE", { ...raw, id: "51", flags: "8192" });
  socket.dispatch("MESSAGE_CREATE", { ...raw, id: "52", flags: 8192, content: "caption" });
  socket.dispatch("MESSAGE_CREATE", { ...raw, id: "53", flags: 8192 | 4 });
  socket.dispatch("MESSAGE_CREATE", { ...raw, id: "54", flags: 8192, attachments: [audio, audio] });
  socket.dispatch("MESSAGE_CREATE", { ...raw, id: "55", flags: 8192, attachments: [{ ...audio,
    url: clientBase + "/channels/20/attachments/55/voice.wav?mid=55" }] });
  const account = resolveAccount({ channels: { "fluxer-for-openclaw": { accounts: { fixture: { access: { communityIds: ["30"] }, behavior: { requireMention: false } } } } } });
  // Ordinary audio may trigger as a generic file, but only native voice uses downloadVoice.
  assert.deepEqual(messages.map(msg => [msg.id, !!msg.voiceMessage, !!msg.voiceMessage?.attachment,
    !!inboundTrigger(msg, account, transport.botId)]), [
    ["50", false, false, true], ["51", false, false, true], ["52", false, false, true],
    ["53", true, true, true], ["54", true, false, true], ["55", true, true, true],
  ]);
  assert.equal(calls.length, 2); // Normalization and policy checks never touch media.
  assert.equal(await transport.downloadVoice(messages[0], transport.signal, {}), undefined);
  assert.deepEqual(await transport.downloadVoice(messages[3], transport.signal, {}), { format: "wav", bytes: wav });
  assert.equal(await transport.downloadVoice(messages[4], transport.signal, {}), undefined);
  assert.deepEqual(await transport.downloadVoice(messages[5], transport.signal, {}), { format: "wav", bytes: wav });
  assert.equal(await transport.downloadVoice({ ...messages[5], id: "70" }, transport.signal, {}), undefined);
  assert.deepEqual(calls.slice(2).map(({ url, init }) => [
    url, new Headers(init.headers).get("authorization"), init.redirect, init.credentials,
  ]), [
    [audio.url, null, "error", "omit"],
    [origin + "/api/v1/channels/20/attachments/55/voice.wav?mid=55", "Bot " + token, "error", "omit"],
  ]);
});

for (const official of [cloud, legacyCloud, undefined]) {
  test(`generic attachment media origins (${official?.origin ?? origin})`, async t => {
    const bytes = Buffer.from("%PDF-1.4\n%%EOF\n");
    const configured = official?.origin ?? origin;
    const { calls, messages, promise, storedBytes } = setup(t, {
      ...official,
      media: () => new Response(bytes, { headers: { "content-type": "application/pdf" } }),
    });
    await nextTurn();
    const [socket] = Socket.sockets;
    socket.ready();
    const transport = await promise;
    const cdn = "https://fluxerusercontent.com";
    const attachments = [configured, cdn, "https://other.invalid"].map((host, i) => ({
      id: String(61 + i), filename: "fixture.pdf", size: bytes.length, content_type: "application/pdf",
      url: host + "/attachments/20/" + (61 + i) + "/fixture.pdf",
    }));
    socket.dispatch("MESSAGE_CREATE", { ...message, attachments });
    const admitted = official ? attachments.slice(0, 2) : attachments.slice(0, 1);
    assert.deepEqual(messages[0].inboundAttachments?.attachments.map(item => item.url), admitted.map(item => item.url));
    assert.equal((await transport.storeAttachments(messages[0])).stored.length, admitted.length);
    assert.deepEqual(storedBytes, admitted.map(() => bytes));
    const downloads = calls.filter(({ url }) => url.includes("/attachments/"));
    assert.deepEqual(downloads.map(({ url, init }) => [
      url, init.redirect, init.credentials, new Headers(init.headers).get("Authorization"),
    ]), admitted.map(({ url }) => [url, "error", "omit", null]));
    await transport.stop();
  });
}

test("only the official instance may use its pinned separate media host", async (t) => {
  const wav = nativeWav();
  const { calls, messages, promise } = setup(t, {
    ...cloud,
    media: () => new Response(new Uint8Array(wav), { headers: { "content-type": "audio/wav" } }),
  });
  await nextTurn();
  const [socket] = Socket.sockets;
  socket.ready();
  const transport = await promise;
  const audio = { id: "55", filename: "voice.wav", content_type: "audio/wav", size: wav.length,
    url: "https://fluxerusercontent.com/attachments/20/55/voice.wav" };
  const raw = { ...message, content: "", flags: 8192, attachments: [audio] };
  socket.dispatch("MESSAGE_CREATE", raw);
  socket.dispatch("MESSAGE_CREATE", { ...raw, id: "11", attachments: [{ ...audio,
    url: audio.url.replace("fluxerusercontent.com", "alternate.invalid") }] });
  assert.ok(messages[0].voiceMessage?.attachment);
  assert.equal(messages[1].voiceMessage?.attachment, undefined);
  assert.ok(await transport.downloadVoice(messages[0], transport.signal, {}));
  assert.equal(await transport.downloadVoice(messages[1], transport.signal, {}), undefined);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].url, audio.url);
  assert.equal(new Headers(calls[2].init.headers).get("authorization"), null);
});

test("terminal socket closure cancels voice ingress without waiting for the host to abort", { timeout: 2000 }, async (t) => {
  const wav = nativeWav();
  const { calls, controller, messages, promise } = setup(t, {
    media: () => new Response(wav, { headers: { "Content-Type": "audio/wav" } }),
  });
  await nextTurn();
  const [socket] = Socket.sockets;
  socket.ready();
  const transport = await promise;
  socket.dispatch("MESSAGE_CREATE", {
    ...message, content: "", flags: 1 << 13,
    attachments: [{ id: "55", filename: "voice.wav", size: wav.length, content_type: "audio/wav",
      url: origin + "/media/attachments/20/55/voice.wav" }],
  });
  const cfg = { channels: { "fluxer-for-openclaw": { accounts: { fixture: {
      enabled: true, origin, token, agentId: "fixture", access: { communityIds: ["30"] }, behavior: { requireMention: false },
    } } } } };
  const entered = Promise.withResolvers<void>();
  const provider = Promise.withResolvers<{ text: string }>();
  let scratch!: string;
  let providerSignal!: AbortSignal;
  const contexts: unknown[] = [];
  const ctx = {
    account: resolveAccount(cfg), cfg, abortSignal: controller.signal,
    channelRuntime: {
      routing: { resolveAgentRoute: () => ({ agentId: "fixture", sessionKey: "fixture-session", matchedBy: "binding.peer" }) },
      inbound: {
        buildContext: (facts: unknown) => { contexts.push(facts); return facts; },
        dispatch: async () => {},
      },
    },
  };
  assert.ok(messages[0]?.voiceMessage?.attachment);
  const pending = dispatchInbound(ctx, transport, messages[0], () => {}, undefined, ({ filePath }, { signal }) => {
    scratch = filePath;
    providerSignal = signal;
    entered.resolve();
    return provider.promise;
  });
  await entered.promise;
  socket.close(4004);
  assert.equal(controller.signal.aborted, false);
  try {
    await pending;
    await assert.rejects(stat(dirname(scratch)), { code: "ENOENT" });
  } finally {
    provider.resolve({ text: "late transcript" });
  }
  await nextTurn();
  assert.equal(providerSignal.aborted, true);
  assert.deepEqual(contexts, []);
  assert.equal(calls.filter(({ init }) => init.method === "POST").length, 0);
});
for (const stage of ["session admission", "reply execution"] as const) {
  test(`terminal socket closure reaches SDK hooks during ${stage}`, { timeout: 2000 }, async (t) => {
    const { controller, messages, promise } = setup(t);
    await nextTurn();
    const [socket] = Socket.sockets;
    socket.ready();
    const transport = await promise;
    socket.dispatch("MESSAGE_CREATE", message);
    const cfg = { channels: { "fluxer-for-openclaw": { accounts: { fixture: {
      enabled: true, origin, token, agentId: "fixture", access: { communityIds: ["30"] }, behavior: { requireMention: false },
    } } } } };
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const effects: string[] = [];
    let signal: AbortSignal | undefined;
    const ctx = {
      account: resolveAccount(cfg), cfg, abortSignal: controller.signal,
      channelRuntime: {
        routing: { resolveAgentRoute: () => ({ agentId: "fixture", sessionKey: "fixture-session", matchedBy: "binding.peer" }) },
        inbound: {
          buildContext: (facts: unknown) => facts,
          dispatch: async (options: { assertAuthority?: () => void; replyOptions?: { abortSignal?: AbortSignal } }) => {
            signal = options.replyOptions?.abortSignal;
            if (stage === "session admission") {
              entered.resolve();
              await resume.promise;
            }
            options.assertAuthority?.();
            effects.push("record");
            options.assertAuthority?.();
            effects.push("run");
            if (stage === "reply execution") {
              entered.resolve();
              await resume.promise;
            }
            if (!signal?.aborted) effects.push("reply work completed");
          },
        },
      },
    };
    assert.ok(messages[0]);
    const settled = dispatchInbound(ctx, transport, messages[0], () => {}).then(() => "completed", (error) => error);
    await entered.promise;
    socket.close(4004);
    resume.resolve();
    const outcome = await settled;
    assert.equal(controller.signal.aborted, false);
    assert.deepEqual(effects, stage === "session admission" ? [] : ["record", "run"]);
    assert.equal(signal, transport.signal);
    assert.equal(signal?.aborted, true);
    assert.equal(outcome, stage === "session admission" ? signal?.reason : "completed");
  });
}

test("sends images and caption in one native multipart reply without pinging", async (t) => {
  const { calls, promise } = setup(t);
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  const bytes = Buffer.from("image fixture");
  assert.equal(await transport.sendAttachments("20", [{ blob: new Blob([bytes], { type: "image/png" }), filename: "image-1.png", contentType: "image/png" }],
    "Caption", "10", { silent: true }), "101");
  const [post] = calls.filter(({ init }) => init.method === "POST");
  assert.equal(post.url, origin + "/api/v1/channels/20/messages");
  assert.match(new Headers(post.init.headers).get("Content-Type")!, /^multipart\/form-data; boundary=/);
  const form = await new Request(post.url, post.init).formData();
  assert.deepEqual([...form.keys()], ["payload_json", "files[0]"]);
  assert.deepEqual(JSON.parse(form.get("payload_json") as string), {
    content: "Caption", flags: 4100,
    allowed_mentions: { parse: [], replied_user: false },
    message_reference: { channel_id: "20", message_id: "10" },
    attachments: [{ id: 0, filename: "image-1.png", content_type: "image/png" }],
  });
  const file = form.get("files[0]") as File;
  assert.equal(file.name, "image-1.png");
  assert.equal(file.type, "image/png");
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
});

test("rejects a refused image post without a retry or caption-only fallback", async (t) => {
  const { calls, promise } = setup(t, { sendStatus: 413 });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  await assert.rejects(transport.sendAttachments("20", [{ blob: new Blob(["fixture"], { type: "image/png" }),
    filename: "image-1.png", contentType: "image/png" }], "Caption", "10"), /fluxer_attachment_size_exceeded/);
  assert.equal(calls.filter(({ init }) => init.method === "POST").length, 1);
});

test("attachment 421, redirect and connection loss never replay an on-wire multipart POST", async (t) => {
  const requests: { method?: string; url?: string; headers: Headers; body: Buffer }[] = [];
  let outcome: "rejection" | "redirect" | "lost" = "rejection";
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ method: req.method, url: req.url, headers: new Headers(req.headers as Record<string, string>),
      body: Buffer.concat(chunks) });
    if (outcome === "lost") req.socket.destroy();
    else if (outcome === "redirect") res.writeHead(307, { location: "/must-not-follow" }).end();
    else res.writeHead(421).end("DO-NOT-ECHO");
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const { promise } = setup(t, {
    onSend: (url, init) => originalFetch("http://127.0.0.1:" + port + new URL(url).pathname, init),
  });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  const bytes = Buffer.from([0, 0xFE, 1, 0xFF]);
  const filename = "rapport été.dat";
  const send = () => transport.sendAttachments("20", [{
    blob: new Blob([bytes]), filename, contentType: "application/octet-stream",
  }], "Résumé", "10");
  await assert.rejects(send(), (error: Error) => {
    assert.match(error.message, /^fluxer_attachment_rejected_by_instance:/);
    assert.doesNotMatch(error.message, /DO-NOT-ECHO/);
    return true;
  });
  assert.equal(requests.length, 1, "Must not replay a multipart POST on HTTP 421");
  const [{ method, url, headers, body }] = requests;
  assert.equal(method, "POST");
  assert.equal(url, "/api/v1/channels/20/messages");
  assert.equal(headers.get("authorization"), "Bot " + token);
  assert.equal(headers.get("content-length"), String(body.length));
  assert.equal(headers.get("transfer-encoding"), null);
  const fields = await new Response(body, { headers }).formData();
  assert.equal(JSON.parse(fields.get("payload_json") as string).content, "Résumé");
  const file = fields.get("files[0]") as File;
  assert.equal(file.name, filename);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);

  for (const mode of ["redirect", "lost"] as const) {
    outcome = mode;
    const before = requests.length;
    await assert.rejects(send(), { code: "fluxer_attachment_upload_unconfirmed",
      message: /Could not confirm attachment delivery:/ });
    assert.equal(requests.length, before + 1);
    assert.equal(requests.at(-1)?.url, "/api/v1/channels/20/messages");
  }
});

test("attachment cancellation distinguishes no dispatch from unknown delivery", async (t) => {
  const { calls, promise, controller } = setup(t, { hangOnSend: true });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  const files = [{ blob: new Blob(["fixture"]), filename: "file.bin", contentType: "application/octet-stream" }];
  const abort = new AbortController();
  const reason = new DOMException("private caller cancellation", "AbortError");
  abort.abort(reason);
  await assert.rejects(transport.sendAttachments("20", files, undefined, undefined, { signal: abort.signal }),
    error => error === reason);
  assert.equal(calls.filter(({ init }) => init.method === "POST").length, 0);

  const pending = new AbortController();
  const userSend = transport.sendAttachments("20", files, undefined, undefined, { signal: pending.signal });
  pending.abort(reason);
  const unknown = { code: "fluxer_attachment_upload_cancelled",
    message: /^fluxer_attachment_upload_cancelled: Could not confirm attachment delivery: .*cancelled[.]$/ };
  await assert.rejects(userSend, unknown);

  const shutdownSend = transport.sendAttachments("20", files);
  controller.abort();
  await assert.rejects(shutdownSend, unknown);
  assert.equal(calls.filter(({ init }) => init.method === "POST").length, 2);
});

test("gives a 200 MB attachment upload a payload-scaled deadline and aborts once", async (t) => {
  const { calls, promise } = setup(t, { hangOnSend: true });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  const timeout = new AbortController();
  const budgets: number[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    budgets.push(ms);
    return timeout.signal;
  });

  // Like a staged large file, this sparse fixture is not buffered in memory.
  const path = await mkdtemp(join(tmpdir(), "fluxer-test-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  const file = join(path, "large.bin");
  await writeFile(file, "");
  await truncate(file, 200_000_000);
  const blob = await openAsBlob(file, { type: "application/octet-stream" });
  const result = transport.sendAttachments("20", [{
    blob, filename: "large.bin", contentType: blob.type,
  }], "Caption", "10");
  assert.deepEqual(budgets, [830_000]);
  timeout.abort(new DOMException("fixture timeout", "TimeoutError"));
  await assert.rejects(result, /fluxer_attachment_upload_timeout: .*could not confirm/i);
  const posts = calls.filter(({ init }) => init.method === "POST");
  assert.equal(posts.length, 1);
  assert.equal(posts[0].init.signal?.aborted, true);
});

test("voice POST completes at 2 Mbit/s beyond ten seconds without retry", async (t) => {
  const bytes = nativeWav(500); // 8,000,044 bytes, just over 32 s on this link.
  let sent = 0;
  const { promise, calls } = setup(t, { onSend: async (_url, init) => {
    for await (const chunk of init.body as ReadableStream<Uint8Array>) {
      const elapsed = Math.ceil(sent / 250);
      sent += chunk.byteLength;
      t.mock.timers.tick(Math.ceil(sent / 250) - elapsed);
      init.signal!.throwIfAborted();
    }
    return Response.json({ id: "101" });
  } });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  transferClock(t);
  assert.equal(await transport.sendVoice("20", bytes, { duration: 500, waveform: "AA==" }), "101");
  assert.ok(sent > bytes.length);
  assert.equal(calls.filter(({ init }) => init.method === "POST").length, 1);
});

test("sends one native multipart voice POST with a scoped, unpinged reply", async (t) => {
  const { calls, promise } = setup(t);
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  const bytes = nativeWav();
  const waveform = Buffer.alloc(10).toString("base64");
  assert.equal(await transport.sendVoice("20", bytes, { duration: 1, waveform }, "10"), "101");
  const [post] = calls.filter(({ init }) => init.method === "POST");
  assert.equal(post.url, origin + "/api/v1/channels/20/messages");
  assert.equal(post.init.redirect, "error");
  const headers = new Headers(post.init.headers);
  assert.equal(headers.get("Authorization"), "Bot " + token);
  assert.equal(calls.filter(({ init }) => init.method === "POST").length, 1);
  assert.match(headers.get("Content-Type")!, /^multipart\/form-data; boundary=/);
  assert.ok(post.init.body instanceof ReadableStream);
  assert.equal((post.init as RequestInit & { duplex?: string }).duplex, "half");
  const request = new Request(post.url, post.init);
  const bytesOnWire = await request.clone().arrayBuffer();
  assert.equal(Number(headers.get("Content-Length")), bytesOnWire.byteLength);
  const form = await request.formData();
  assert.deepEqual([...form.keys()], ["payload_json", "files[0]"]);
  assert.deepEqual(JSON.parse(form.get("payload_json") as string), {
    flags: 8192,
    allowed_mentions: { parse: [], replied_user: false },
    message_reference: { channel_id: "20", message_id: "10" },
    attachments: [{ id: 0, filename: "voice.wav", duration: 1, waveform }],
  });
  const file = form.get("files[0]") as File;
  assert.equal(file.name, "voice.wav");
  assert.equal(file.type, "audio/wav");
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
});

test("voice POST rejection and ambiguous timeout make no fallback or retry", async (t) => {
  for (const [sendStatus, code] of [
    [403, "fluxer_voice_permission_denied"], [413, "fluxer_voice_size_exceeded"], [429, "fluxer_rate_limited"],
  ] as const) {
    await t.test(String(sendStatus), async (sub) => {
      const { promise, calls } = setup(sub, { sendStatus });
      await nextTurn();
      Socket.sockets[0].ready();
      const transport = await promise;
      await assert.rejects(transport.sendVoice("20", nativeWav(), { duration: 1, waveform: "AA==" }), { message: code });
      assert.equal(calls.filter(({ init }) => init.method === "POST").length, 1);
    });
  }
  await t.test("timeout", async (sub) => {
    const { promise, calls } = setup(sub, { hangOnSend: true });
    await nextTurn();
    Socket.sockets[0].ready();
    const transport = await promise;
    const timeout = new AbortController();
    sub.mock.method(AbortSignal, "timeout", (ms: number) => {
      assert.equal(ms, 10_065); // 16,044-byte WAV at 2 Mbit/s + 10 seconds.
      return timeout.signal;
    });
    const pending = transport.sendVoice("20", nativeWav(), { duration: 1, waveform: "AA==" });
    timeout.abort(new DOMException("Timed out", "TimeoutError"));
    await assert.rejects(pending, { message: "fluxer_request_aborted" });
    assert.equal(calls.filter(({ init }) => init.method === "POST").length, 1);
  });
});

for (const source of ["caller", "shutdown"]) {
  test(`in-flight voice POST stops on ${source} cancellation without retry`, async t => {
    const { promise, controller, calls } = setup(t, { hangOnSend: true });
    await nextTurn();
    Socket.sockets[0].ready();
    const transport = await promise;
    const caller = new AbortController();
    const pending = transport.sendVoice("20", nativeWav(), { duration: 1, waveform: "AA==" }, undefined,
      { signal: caller.signal });
    (source === "caller" ? caller : controller).abort();
    await assert.rejects(pending, { message: "fluxer_request_aborted" });
    assert.equal(calls.filter(({ init }) => init.method === "POST").length, 1);
  });
}

test("native PATCH edits just the confirmed bot message with no mentions or reply retargeting", async (t) => {
  const { calls, promise } = setup(t);
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  const id = await transport.send("20", "First", "10", { silent: true });
  const deadline = new AbortController();
  await transport.editText("20", id, "Updated", deadline.signal);
  const edit = calls.at(-1)!;
  deadline.abort();
  assert.equal(edit.init.signal?.aborted, true);
  assert.equal(transport.signal.aborted, false);
  assert.equal(edit.url, origin + "/api/v1/channels/20/messages/101");
  assert.equal(edit.init.method, "PATCH");
  assert.equal(edit.init.redirect, "error");
  assert.equal(new Headers(edit.init.headers).get("Authorization"), "Bot " + token);
  assert.deepEqual(JSON.parse(edit.init.body as string), {
    content: "Updated", allowed_mentions: { parse: [], replied_user: false },
  });
  const count = calls.length;
  await assert.rejects(transport.editText("20", "../101", "Updated"), /target_invalid/);
  await assert.rejects(transport.editText("20", id, "x".repeat(3901)), /text_invalid/);
  assert.equal(calls.length, count);
});

test("PATCH rejects rate limits, missing ownership confirmation and permission failures without retries", async t => {
  for (const [title, opts, error] of [
    ["wrong channel", { editResult: { id: "101", channel_id: "21" } }, /edit_unconfirmed/],
    ["wrong ID", { editResult: { id: "102", channel_id: "20" } }, /edit_unconfirmed/],
    ["rate limit", { editStatus: 429 }, /rate_limited/],
    ["forbidden", { editStatus: 403 }, /edit_unconfirmed/],
    ["timeout", { editStatus: 408 }, /edit_unconfirmed/],
    ["server failure", { editStatus: 503 }, /edit_unconfirmed/],
  ] as const) {
    await t.test(title, async t => {
      const { calls, promise } = setup(t, opts);
      await nextTurn();
      Socket.sockets[0].ready();
      const transport = await promise;
      await assert.rejects(transport.editText("20", "101", "Updated"), (e: unknown) =>
        e instanceof Error && error.test(e.message) &&
        (e instanceof SendRejectedError) === (title === "rate limit" || title === "forbidden"));
      assert.equal(calls.filter(c => c.init.method === "PATCH").length, 1);
    });
  }
});

test("native DELETE targets only the returned message ID, without a body, redirect or retry", async t => {
  for (const status of [204, 403, 404, 429] as const) {
    await t.test(String(status), async t => {
      const { calls, promise, controller } = setup(t, { deleteStatus: status });
      await nextTurn();
      Socket.sockets[0].ready();
      const transport = await promise;
      const id = await transport.send("20", "Temporary card", "10", { silent: true });
      await assert.rejects(transport.deleteMessage("20", "../10"), /target_invalid/);
      const deletion = transport.deleteMessage("20", id);
      if (status === 204) await deletion;
      else await assert.rejects(deletion, status === 429 ? /rate_limited/ : /delete_unconfirmed/);
      const deletes = calls.filter(({ init }) => init.method === "DELETE");
      assert.equal(deletes.length, 1);
      assert.equal(deletes[0].url, origin + "/api/v1/channels/20/messages/101");
      assert.equal(deletes[0].init.redirect, "error");
      assert.equal(deletes[0].init.body, undefined);
      assert.equal(new Headers(deletes[0].init.headers).get("Authorization"), "Bot " + token);
      controller.abort();
      await assert.rejects(transport.deleteMessage("20", id), /transport_stopped/);
      assert.equal(calls.filter(({ init }) => init.method === "DELETE").length, 1);
    });
  }
});

test("channel pins: list one page and return only the pin summary fields", async (t) => {
  const before = "2026-03-05T14:00:00.000Z";
  const pinnedAt = "2026-03-04T12:34:56.000Z";
  const item = { message: { ...message, id: "501" }, pinned_at: pinnedAt, pinned_by: "77" };
  const { calls, promise } = setup(t, { onPrivacyRead: () => Response.json({ items: [item], has_more: true }) });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  const count = calls.length;
  assert.deepEqual(await transport.listPins("20", { limit: 1, before }), {
    pins: [{ messageId: "501", authorId: "40", content: message.content, pinnedAt }],
    hasMore: true,
  });
  assert.equal(calls.length, count + 1);
  const { url, init } = calls[count];
  const target = new URL(url);
  assert.deepEqual([...target.searchParams].sort(), [["before", before], ["limit", "1"]]);
  target.search = "";
  assert.equal(target.href, origin + "/api/v1/channels/20/messages/pins");
  assert.equal(init.method, "GET");
  assert.equal(init.body, undefined);
  assert.equal(init.redirect, "error");
  assert.equal(new Headers(init.headers).get("Authorization"), "Bot " + token);
});

test("channel pins: reject malformed pages and never return partial cross-channel results", async (t) => {
  const item = { message: { ...message, id: "501" }, pinned_at: "2026-03-04T12:34:56.000Z" };
  const other = { ...item, message: { ...message, id: "502", channel_id: "21" } };
  let page: unknown = { items: [], has_more: false };
  const { promise } = setup(t, { onPrivacyRead: () => Response.json(page) });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  assert.deepEqual(await transport.listPins("20", {}), { pins: [], hasMore: false });
  for (page of [
    { items: [item, other], has_more: false },
    { items: {}, has_more: false },
    { items: [item], has_more: "false" },
    { items: [{ pinned_at: item.pinned_at }], has_more: false },
  ]) {
    await assert.rejects(transport.listPins("20", {}));
  }
});

test("channel pins: PUT and DELETE send no body and require 204", async (t) => {
  let status = 204;
  const { calls, promise } = setup(t, { onPrivacyRead: () => new Response(null, { status }) });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  for (const pinned of [true, false]) {
    for (status of [204, 200]) {
      const count = calls.length;
      const result = transport.setPinned("20", "501", pinned);
      if (status === 204) assert.equal(await result, undefined);
      else await assert.rejects(result);
      assert.equal(calls.length, count + 1);
      const { url, init } = calls[count];
      assert.equal(url, origin + "/api/v1/channels/20/pins/501");
      assert.equal(init.method, pinned ? "PUT" : "DELETE");
      assert.equal(init.body, undefined);
      assert.equal(init.redirect, "error");
      assert.equal(new Headers(init.headers).get("Authorization"), "Bot " + token);
    }
  }
});

test("channel pins: GET, PUT and DELETE reject 403, 404 and 429 without retry", async (t) => {
  let status = 403;
  const { calls, promise } = setup(t, { onPrivacyRead: () => new Response(null, { status }) });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  for (status of [403, 404, 429]) {
    for (const request of [
      () => transport.listPins("20", {}),
      () => transport.setPinned("20", "501", true),
      () => transport.setPinned("20", "501", false),
    ]) {
      const count = calls.length;
      if (status === 404) await assert.rejects(request());
      else await assert.rejects(request(), status === 403 ? /permission/i : /rate/i);
      assert.equal(calls.length, count + 1);
    }
  }
});

test("bot opens or reuses only the exact one-to-one recipient's channel", async (t) => {
  const ids = new Map([["601", "501"], ["602", "502"]]);
  const peers: string[] = [];
  const { calls, promise } = setup(t, { onOpenDm: async (url, init) => {
    assert.equal(url, origin + "/api/v1/users/@me/channels");
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    assert.equal(new Headers(init.headers).get("authorization"), "Bot " + token);
    assert.equal(new Headers(init.headers).get("content-type"), "application/json");
    const payload = await new Response(init.body).json();
    assert.deepEqual(Object.keys(payload), ["recipient_id"]);
    peers.push(payload.recipient_id);
    return Response.json({ id: ids.get(payload.recipient_id), type: 1, recipients: [{ id: payload.recipient_id }] });
  } });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  for (const id of ["601", "602", "601"]) assert.equal(await transport.openDirectConversation(id), ids.get(id));
  assert.deepEqual(peers, ["601", "602", "601"]);
  const count = calls.length;
  for (const bad of ["99", "0601", "0", "9223372036854775808", "@alice", ""]) {
    await assert.rejects(transport.openDirectConversation(bad), /fluxer_dm_recipient_invalid/);
  }
  await assert.rejects(transport.openDirectConversation("601", AbortSignal.abort()), /fluxer_request_aborted/);
  await transport.stop();
  await assert.rejects(transport.openDirectConversation("601"), /fluxer_transport_stopped/);
  assert.equal(calls.length, count);
});

test("opening a DM rejects provider failures and malformed or misrouted channels without fallback", async (t) => {
  const valid = { id: "501", type: 1, recipients: [{ id: "601" }] };
  let reply: Response;
  const { calls, promise } = setup(t, { onOpenDm: async () => reply });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  for (const patch of [{ id: 501 }, { id: "0501" }, { id: "9223372036854775808" }, { type: 3 }, { type: "1" },
    { guild_id: "702" }, { recipients: undefined }, { recipients: [] }, { recipients: [{ id: "602" }] },
    { recipients: [{ id: 601 }] }, { recipients: [{ id: "99" }] }, { recipients: [{ id: "601" }, { id: "99" }] }]) {
    const count = calls.length;
    reply = Response.json({ ...valid, ...patch });
    await assert.rejects(transport.openDirectConversation("601"), /fluxer_dm_open_unconfirmed/);
    assert.equal(calls.length, count + 1);
  }
  for (const status of [201, 403, 429, 500]) {
    const count = calls.length;
    reply = Response.json(valid, { status });
    await assert.rejects(transport.openDirectConversation("601"), status === 429 ? /rate_limited/ : /dm_open_unconfirmed/);
    assert.equal(calls.length, count + 1);
  }
});

test("HTTP 421 cannot replay a DM open or its single-attempt first message on the wire", async (t) => {
  const requests: string[] = [];
  const server = createServer(async (req, res) => {
    for await (const _chunk of req) { /* consume before rejection */ }
    requests.push(req.url!);
    res.writeHead(421).end();
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const proxy = (url: string, init: RequestInit) => originalFetch("http://127.0.0.1:" + port + new URL(url).pathname, init);
  const { promise } = setup(t, { onOpenDm: proxy, onSend: proxy });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  await assert.rejects(transport.openDirectConversation("601"), /dm_open_unconfirmed/);
  await assert.rejects(transport.send("20", "First", undefined, { singleAttempt: true }), /send_unconfirmed/);
  assert.deepEqual(requests, ["/api/v1/users/@me/channels", "/api/v1/channels/20/messages"]);
});

test("private text visibility follows current default role and channel permissions", async t => {
  const view = { id: "30", type: 0, allow: "0", deny: "1024" };
  const roles = [{ id: "30", permissions: "1024" }];
  const room = { id: "20", guild_id: "30", type: 0, permission_overwrites: [view] };
  let channelData: unknown = room;
  let roleData: unknown = roles;
  let roleStatus = 200;
  const { promise } = setup(t, { onPrivacyRead(url, init) {
    assert.equal(new Headers(init.headers).get("Authorization"), "Bot " + token);
    return url.endsWith("/roles")
      ? Response.json(roleData, { status: roleStatus })
      : Response.json(channelData);
  } });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  const check = () => transport.isPrivateTextChannel!("20", "30");
  assert.equal(await check(), true);
  channelData = { ...room, permission_overwrites: [] };
  assert.equal(await check(), false, "making a channel public takes effect without a restart");
  roleData = [{ id: "30", permissions: "0" }];
  assert.equal(await check(), true, "base role can deny view without an explicit overwrite");
  for (const patch of [
    { type: 2 }, { type: 11 }, { guild_id: "31" }, { permission_overwrites: undefined },
    { permission_overwrites: [{ ...view, type: 2 }] },
    { permission_overwrites: [{ ...view, allow: "1024" }] },
    { permission_overwrites: [{ ...view, deny: "invalid" }] },
    { permission_overwrites: [view, view] },
  ]) {
    channelData = { ...room, ...patch };
    assert.equal(await check(), false);
  }
  channelData = room;
  roleData = [{ id: "30", permissions: "8" }];
  assert.equal(await check(), false, "administrator overrides channel deny");
  roleData = [];
  assert.equal(await check(), false, "missing default role");
  roleData = [...roles, ...roles];
  assert.equal(await check(), false, "ambiguous default role");
  roleData = roles;
  roleStatus = 429;
  assert.equal(await check(), false);
  await transport.stop();
  assert.equal(await check(), false);
});

test("native poll writes one Fluxer message with explicit answer and duration fields", async t => {
  const { promise, calls } = setup(t, { onSend: async (url, init) => {
    const body = await new Request(url, init as RequestInit & { duplex: string }).json();
    assert.deepEqual(body, {
      allowed_mentions: { parse: [], replied_user: false },
      content: "Context", flags: 4096,
      poll: { question: { text: "When?" }, answers: ["Tuesday", "Thursday"].map(text => ({ poll_media: { text } })),
        allow_multiselect: true, duration: 2 },
    });
    return Response.json({ id: "501", channel_id: "20", poll: body.poll });
  } });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  const poll = { question: "When?", options: ["Tuesday", "Thursday"], maxSelections: 2, durationHours: 2 };
  assert.equal(await transport.sendPoll("20", { ...poll, content: "Context" }, undefined, true), "501");
  await assert.rejects(transport.sendPoll("20", { ...poll, durationHours: 769 }), /Invalid Fluxer poll/);
  assert.equal(calls.filter(call => call.init.method === "POST").length, 1);
  await transport.stop();
});

test("native poll does not accept a text receipt or a different channel and does not retry", async t => {
  let response: object = { id: "501", channel_id: "20", content: "Ordinary message" };
  const { promise, calls } = setup(t, { onSend: async () => Response.json(response) });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  const poll = { question: "When?", options: ["Tuesday", "Thursday"] };
  await assert.rejects(transport.sendPoll("20", poll), /fluxer_poll_unconfirmed/);
  response = { id: "501", channel_id: "21", poll: { question: { text: poll.question },
    answers: poll.options.map(text => ({ poll_media: { text } })) } };
  await assert.rejects(transport.sendPoll("20", poll), /fluxer_poll_unconfirmed/);
  assert.equal(calls.filter(call => call.init.method === "POST").length, 2);
  await transport.stop();
});

test("poll read returns only provider-visible aggregate data and rejects mismatched messages", async t => {
  const expiry = "2026-12-14T01:00:00Z";
  const poll = { expiry, results: { is_finalized: false, total_votes: 2,
    answer_counts: [{ id: 1, count: 2, me_voted: true }], voters: ["77"] } };
  let body: object = { id: "501", channel_id: "20", poll };
  const { promise } = setup(t, { onPollRead: () => Response.json(body) });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  assert.deepEqual(await transport.readPoll("20", "501"), {
    expiresAt: expiry, isFinalized: false, totalVotes: 2, counts: [{ answerId: 1, count: 2 }],
  });
  body = { id: "501", channel_id: "20", poll: { expiry, results: { is_finalized: false, total_votes: 2 } } };
  assert.deepEqual(await transport.readPoll("20", "501"), { expiresAt: expiry, isFinalized: false, totalVotes: 2 });
  body = { id: "501", channel_id: "20", poll: { expiry, results: { is_finalized: true, total_votes: 0,
    answer_counts: [{ id: 1, count: 0 }] } } };
  assert.deepEqual(await transport.readPoll("20", "501"), {
    expiresAt: expiry, isFinalized: true, totalVotes: 0, counts: [{ answerId: 1, count: 0 }],
  });
  body = { id: "501", channel_id: "20", poll: { expiry } };
  assert.deepEqual(await transport.readPoll("20", "501"), { expiresAt: expiry, isFinalized: null });
  body = { id: "501", channel_id: "21", poll };
  await assert.rejects(transport.readPoll("20", "501"), /could not be read/);
  await transport.stop();
});

test("poll experiment denial is actionable, sanitized and not retried", async t => {
  if (!process.env.OPENCLAW_SDK_ROOT) {
    try { import.meta.resolve("openclaw/plugin-sdk/error-runtime"); }
    catch (error) {
      if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
      return t.skip("Requires an installed OpenClaw peer SDK");
    }
  }
  const { promise, calls } = setup(t, { onSend: async () => Response.json({
    code: "POLLS_UNAVAILABLE", message: "provider-private details",
  }, { status: 403 }) });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  await assert.rejects(transport.sendPoll("20", { question: "When?", options: ["Tue", "Thu"] }), {
    message: /^(?!.*provider-private).*POLLS_UNAVAILABLE.*bot assignment/,
    retryable: false,
  });
  assert.equal(calls.filter(call => call.init.method === "POST").length, 1);
  await transport.stop();
});

test("behavior metadata resolves type, category and visibility from one channel snapshot", async t => {
  const room = { id: "20", guild_id: "30", type: 0, parent_id: "40",
    permission_overwrites: [{ id: "30", type: 0, allow: "0", deny: "1024" }] };
  let channelData: unknown = room;
  let channelStatus = 200;
  let roleStatus = 200;
  const reads: string[] = [];
  const { promise } = setup(t, { onPrivacyRead(url) {
    const path = new URL(url).pathname;
    reads.push(path);
    return path.endsWith("/roles")
      ? Response.json([{ id: "30", permissions: "1024" }], { status: roleStatus })
      : Response.json(channelData, { status: channelStatus });
  } });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  const lookup = () => transport.resolveCommunityChannelMetadata!("20", "30", true);

  assert.deepEqual(await lookup(), { kind: "text", categoryId: "40", textVisibility: "private" });
  assert.deepEqual(reads.splice(0), ["/api/v1/channels/20", "/api/v1/guilds/30/roles"]);
  channelData = { ...room, permission_overwrites: [] };
  assert.equal((await lookup())?.textVisibility, "visible");
  roleStatus = 429;
  assert.deepEqual(await lookup(), { kind: "text", categoryId: "40", textVisibility: undefined });
  reads.splice(0);
  channelData = { ...room, type: 2 };
  assert.deepEqual(await lookup(), { kind: "voice", categoryId: "40" });
  channelData = { ...room, type: 11 };
  assert.deepEqual(await lookup(), { kind: undefined, categoryId: undefined });
  channelData = { ...room, guild_id: "31" };
  assert.equal(await lookup(), undefined);
  assert.deepEqual(reads, Array(3).fill("/api/v1/channels/20"));
  channelStatus = 429;
  assert.equal(await lookup(), undefined);
  await transport.stop();
});

test("voice roster uses matching guild member users, not names or malformed bot flags", async t => {
  let user: unknown = { id: "44", username: "bot" };
  const { promise } = setup(t, { onPrivacyRead(url) {
    assert.equal(new URL(url).pathname, "/api/v1/guilds/30/members/44");
    return Response.json({ user });
  } });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  const lookup = () => transport.voiceHuman!("30", "44", new AbortController().signal);
  assert.equal(await lookup(), true);
  user = { id: "44", bot: true };
  assert.equal(await lookup(), false);
  for (user of [{ id: "45" }, { id: "44", system: true }, { id: "44", bot: 1 }, null]) {
    assert.equal(await lookup(), undefined);
  }
  await transport.stop();
});

test("live transcript card is an explicit embed even with link previews disabled", async t => {
  const { calls, promise } = setup(t, { linkPreview: false });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  const text = "🎙️ **Kai:** One.\nTwo.";
  await transport.send("20", text, undefined, { transcriptEmbed: true });
  const body = JSON.parse(String(calls.at(-1)!.init.body));
  assert.deepEqual(body.embeds, [{ description: text, color: 0x33d4bd }]);
  assert.equal(body.content, undefined);
  assert.equal(body.flags, 0);
  assert.deepEqual(body.allowed_mentions, { parse: [], replied_user: false });
});

test("only verified community member adds identify a new human; never initial sync, channel or voice events", async t => {
  const joins: CommunityJoin[] = [];
  const { promise } = setup(t, { onJoin: member => joins.push(member) });
  await nextTurn();
  const [socket] = Socket.sockets;
  const data = { guild_id: "30", user: { id: "40", username: "alice", global_name: "Alice" },
    nick: "A", joined_at: "2026-12-01T10:00:00Z" };
  socket.dispatch("GUILD_MEMBER_ADD", data);
  socket.ready();
  await promise;
  for (const type of ["GUILD_CREATE", "GUILD_MEMBERS_CHUNK", "GUILD_MEMBER_UPDATE", "VOICE_STATE_UPDATE",
    "CHANNEL_RECIPIENT_ADD", "GUILD_MEMBER_LIST_UPDATE", "RESUMED"]) socket.dispatch(type, data);
  for (const user of [{ bot: true }, { bot: 0 }, { system: true }, { id: "99" }]) {
    socket.dispatch("GUILD_MEMBER_ADD", { ...data, user: { ...data.user, ...user } });
  }
  socket.dispatch("GUILD_MEMBER_ADD", { ...data, joined_at: null });
  socket.dispatch("GUILD_MEMBER_ADD", data);
  assert.deepEqual(joins, [{ guildId: "30", userId: "40", username: "alice", globalName: "Alice",
    nickname: "A", joinedAt: Date.parse(data.joined_at) }]);
});

test("recovery verifies REST destination, DM participant and native message author", async t => {
  let target: any = { id: "20", guild_id: "30", type: 0 };
  let body: any = { ...message, guild_id: undefined };
  const { promise, controller } = setup(t, {
    onPrivacyRead: url => Response.json(url.endsWith("/messages/10") ? body : target),
  });
  await nextTurn();
  Socket.sockets[0].ready();
  const run = await promise;
  const read = (guildId?: string) => run.readIngressMessage("20", "10", guildId, "40", controller.signal);
  const recoveredPost = await read("30");
  assert.ok(recoveredPost);
  assert.equal(recoveredPost.guildId, "30");
  assert.equal(hasNativeHumanAuthor(recoveredPost), true);
  assert.equal(await read("31"), undefined);
  assert.equal(await read(), undefined);
  target = { id: "20", type: 1, recipients: [{ id: "40" }] };
  const recoveredDm = await read();
  assert.ok(recoveredDm);
  assert.equal(recoveredDm.scope, "direct");
  assert.equal(hasNativeHumanAuthor(recoveredDm), true);
  target.recipients = [{ id: "41" }];
  assert.equal(await read(), undefined);
  target.recipients = [{ id: "40" }];
  for (const patch of [{ channel_id: "21" }, { id: "11" }, { author: { id: "41" } },
    { author: { id: "40", bot: true } }, { guild_id: "30" }, { channel_type: 3 }]) {
    body = { ...message, guild_id: undefined, ...patch };
    assert.equal(await read(), undefined);
  }
});

test("only public thread events request a thread route, never a parent starter or reply", async t => {
  const { promise, messages } = setup(t);
  await nextTurn();
  const [socket] = Socket.sockets;
  socket.ready();
  await promise;
  for (const channel_type of [0, 10, 11, 12]) {
    socket.dispatch("MESSAGE_CREATE", { ...message, channel_type, thread: { id: "77" } });
  }
  assert.deepEqual(messages.map(x => [x.channelId, x.publicThread]), [["20", undefined], ["20", true]]);
});

test("thread metadata pins the lifetime, parent and send-in-threads permission", async t => {
  let failure = 0;
  const viewHistory = 1024n | 65536n;
  const post = 1n << 38n;
  let permissions = viewHistory | post;
  const meta = { archived: false, locked: false, create_timestamp: "2026-10-10T12:00:00Z" };
  const room = { id: "20", type: 11, guild_id: "30", parent_id: "21", thread_metadata: meta };
  const parent = { id: "21", type: 0, guild_id: "30", permission_overwrites: [] };
  const { promise, messages, calls } = setup(t, { onPrivacyRead(url) {
    const rows: Record<string, unknown> = {
      "/channels/20": room, "/channels/21": parent,
      "/guilds/30": { id: "30", owner_id: "60", roles: [{ id: "30", permissions: String(permissions) }] },
      "/guilds/30/members/@me": { user: { id: "99" }, roles: [] },
      "/guilds/30/members/40": { user: { id: "40" }, roles: [] },
    };
    if (failure && url.endsWith("/channels/20")) {
      const status = failure;
      failure = 0;
      return new Response(null, { status, headers: { "Retry-After": "0" } });
    }
    return Response.json(rows[url.split("/v1")[1]] ?? {});
  } });
  await nextTurn();
  const [socket] = Socket.sockets;
  socket.ready();
  const transport = await promise;
  socket.dispatch("MESSAGE_CREATE", { ...message, channel_type: 11 });
  const event = messages[0];
  const inspect = () => transport.inspectThread!(event);
  const identity = await inspect();
  assert.deepEqual(identity, { parentId: "21", created: Date.parse(meta.create_timestamp) }, calls.map(x => x.url).join(", "));
  for (failure of [503, 429]) assert.deepEqual(await inspect(), identity);
  for (failure of [403, 404]) assert.equal(await inspect(), undefined);
  event.thread = identity;
  assert.equal(await transport.resolveOutboundChannel("20"), undefined);
  for (const patch of [{ archived: true }, { locked: true }, { create_timestamp: "2026-10-11T12:00:00Z" }]) {
    room.thread_metadata = { ...meta, ...patch };
    assert.equal(await inspect(), undefined);
  }
  room.thread_metadata = meta;
  for (permissions of [viewHistory | 2048n, post | 1024n, post | 65536n]) assert.equal(await inspect(), undefined);
  permissions = viewHistory | post;
  parent.guild_id = "31";
  assert.equal(await inspect(), undefined);
  parent.guild_id = "30";
  room.type = 12;
  assert.equal(await inspect(), undefined);
});

test("meeting display names come only from the verified human member", async t => {
  const profile = { nick: "Member", user: { id: "44", global_name: "Display", username: "user" } };
  const { promise } = setup(t, { onPrivacyRead() { return Response.json(profile); } });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  const names: string[] = [];
  const check = () => transport.voiceHuman!("30", "44", new AbortController().signal, name => names.push(name));
  await check();
  profile.nick = "";
  await check();
  profile.user.id = "45";
  await check();
  assert.deepEqual(names, ["Member", "Display"]);
  await transport.stop();
});

test("text and DM-open refusals identify Fluxer without naming a missing grant or retrying", async t => {
  let status = 403;
  const deny = async () => new Response("secret provider detail", { status });
  const { calls, promise } = setup(t, { onOpenDm: deny, onSend: deny });
  await nextTurn();
  Socket.sockets[0].ready();
  const transport = await promise;
  const before = calls.length;
  for (const request of [() => transport.openDirectConversation("601"), () => transport.send("20", "private")]) {
    status = 403;
    await assert.rejects(request(), (error: Error) => {
      assert.match(error.message, /Fluxer denied.*403/);
      assert.doesNotMatch(error.message, /secret|private|601|missing|test-token/);
      return true;
    });
    status = 500;
    await assert.rejects(request(), /unconfirmed$/);
  }
  assert.equal(calls.length, before + 4);
  await transport.stop();
});
