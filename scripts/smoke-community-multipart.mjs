// Exercise the packaged send paths; only the Fluxer gateway and REST API are mocked.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { textBytes } from "../test/fixtures/documents.ts";

const [staged, state] = process.argv.slice(2);
process.env.OPENCLAW_STATE_DIR = state;
process.env.OPENCLAW_CONFIG_PATH = join(state, "openclaw.json");
await mkdir(state, { recursive: true, mode: 0o700 });
await writeFile(process.env.OPENCLAW_CONFIG_PATH, JSON.stringify({ logging: { file: join(state, "fixture.log") } }));
const sdk = name => import(pathToFileURL(join(staged, "node_modules/openclaw/dist/plugin-sdk", name + ".js")));
const { encodePngRgba, getMediaDir } = await sdk("media-runtime");
const { buildChannelInboundEventContext, dispatchChannelInboundTurn } = await sdk("channel-inbound");
const { resolveAgentRoute } = await sdk("routing");
const { chunkText } = await sdk("reply-runtime");
const { plugin } = await import(pathToFileURL(join(staged, "dist/index.js")));
const origin = "https://fluxer.invalid";
const gateway = "wss://fluxer.invalid/ws";
const channel = plugin.id;
const cfg = {
  channels: { [channel]: { accounts: { primary: {
    enabled: true, origin, token: "fixture-token", agentId: "fixture",
    access: { communityIds: ["30"], channelIds: ["20"] },
  } } } },
  bindings: [{ agentId: "fixture", match: { channel, accountId: "primary", guildId: "30" } }],
};
const root = join(getMediaDir(), "outbound");
await mkdir(root, { recursive: true });
// Valid 1x1 images, but no useful image filename hints.
const png = encodePngRgba(Buffer.from([255, 0, 0, 255]), 1, 1);
const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAAAAAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAABAAEDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAVAQEBAAAAAAAAAAAAAAAAAAAHCf/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ADoDFU3/2Q==", "base64");
const webp = Buffer.from("UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoBAAEAAgA0JaACdLoB+AADsAD+8MQL/yC5YXXI1/8gP+QH/ID/+PIAAAA=", "base64");
const cases = [
  ["scan.png", textBytes, "scan.png", "image/png"],
  ["notes.txt", textBytes, "notes.txt", "text/plain"],
  ["picture", png, "image-3.png", "image/png"],
  ["wrong.webp", jpeg, "image-4.jpg", "image/jpeg"],
  ["wrong.jpg", webp, "image-5.webp", "image/webp"],
];
const mediaUrls = await Promise.all(cases.map(async ([name, bytes]) => {
  const path = join(root, name);
  await writeFile(path, bytes);
  return path;
}));

const posts = [];
let lookupOverride;
let losePostResponse = false;
const connected = Promise.withResolvers();
const dispatched = Promise.withResolvers();
let socket;
globalThis.WebSocket = class extends EventEmitter {
  readyState = 1;
  constructor(url) {
    super();
    assert.equal(url, gateway + "?v=1&encoding=json");
    socket = this;
    queueMicrotask(() => this.frame("READY", { user: { id: "99", bot: true }, session_id: "fixture", guilds: [] }));
  }
  frame(t, d) { this.emit("message", JSON.stringify({ op: 0, t, d })); }
  close() { this.readyState = 3; }
};
globalThis.fetch = async (url, init) => {
  switch (init.method + " " + url) {
    case "GET " + origin + "/.well-known/fluxer":
      return Response.json({ endpoints: { api_public: origin + "/api", gateway } });
    case "GET " + origin + "/api/v1/gateway/bot": return Response.json({ url: gateway, shards: 1 });
    case "GET " + origin + "/api/v1/channels/20":
      if (lookupOverride) return lookupOverride(init.signal);
      return Response.json({ id: "20", guild_id: "30" });
    case "POST " + origin + "/api/v1/channels/20/typing": return new Response(null, { status: 204 });
    case "POST " + origin + "/api/v1/channels/20/messages":
      posts.push(await new Request(url, init).formData());
      if (losePostResponse) throw new TypeError("Lost message response");
      return Response.json({ id: String(100 + posts.length) });
    default: assert.fail("Unexpected mocked request: " + init.method + " " + url);
  }
};

const stop = new AbortController();
const started = plugin.gateway.startAccount({
  cfg, accountId: "primary", account: plugin.config.resolveAccount(cfg), abortSignal: stop.signal,
  getStatus: () => ({}), setStatus: status => { if (status.connected) connected.resolve(); },
  channelRuntime: { routing: { resolveAgentRoute }, text: { chunkText }, inbound: {
    buildContext: buildChannelInboundEventContext,
    async dispatch(params) {
      try {
        const turn = await dispatchChannelInboundTurn({ ...params, dispatchReplyFromConfig: async ({ dispatcher }) => ({
          queuedFinal: dispatcher.sendFinalReply({ mediaUrls }), counts: dispatcher.getQueuedCounts(),
        }) });
        dispatched.resolve();
        return turn;
      } catch (error) { dispatched.reject(error); throw error; }
    },
  } },
});
let timer;
const untilDeadline = new Promise((_, reject) => {
  timer = setTimeout(() => reject(new Error("Timed out waiting for the community multipart smoke")), 15_000);
});
async function assertBatch(form, reply) {
  assert.ok(form instanceof FormData);
  assert.deepEqual([...form.keys()], ["payload_json", ...cases.map((_, i) => `files[${i}]`)]);
  const json = JSON.parse(form.get("payload_json"));
  assert.deepEqual(json.message_reference, { channel_id: "20", message_id: reply });
  assert.deepEqual(json.attachments, cases.map(([, , filename, content_type], id) => ({ id, filename, content_type })));
  for (const [i, [, bytes, name, mime]] of cases.entries()) {
    const file = form.get(`files[${i}]`);
    assert.equal(file.name, name);
    assert.equal(file.type, mime);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
  }
}
try {
  await Promise.race([connected.promise, started, untilDeadline]);
  socket.frame("MESSAGE_CREATE", { id: "10", guild_id: "30", channel_id: "20", author: { id: "40" },
    type: 0, content: "Hello <@99>", mentions: [{ id: "99" }] });
  await Promise.race([dispatched.promise, untilDeadline]);
  assert.equal(posts.length, 1);
  await assertBatch(posts[0], "10");
  const send = signal => plugin.outbound.sendPayload({ cfg, to: channel + ":20", replyToId: "11",
    payload: { mediaUrls }, mediaAccess: { localRoots: [root] }, signal });
  // Headers have arrived, but discarding the failed response stream rejects.
  const failedBody = init => new Response(new ReadableStream({
    start(controller) { controller.error(new TypeError("Lost response body")); },
  }), init);
  for (const [status, header, retryAfterMs] of [[429, "2", 2000], [503, "3", 3000], [503, "invalid", undefined]]) {
    lookupOverride = () => failedBody({ status, headers: { "Retry-After": header } });
    await assert.rejects(send(), { name: "PlatformMessageNotDispatchedError", retryable: true, status, retryAfterMs });
  }
  lookupOverride = () => { throw new TypeError("Lost lookup response"); };
  await assert.rejects(send(), { name: "PlatformMessageNotDispatchedError", retryable: true });
  const caller = new AbortController();
  lookupOverride = signal => {
    caller.abort();
    signal.throwIfAborted();
    return new Response(null, { status: 503 });
  };
  await assert.rejects(send(caller.signal), { name: "PlatformMessageNotDispatchedError", retryable: false });
  for (const denied of [() => failedBody({ status: 403 }), () => failedBody({ status: 404 }), () => Response.json({ id: "20", guild_id: "99" })]) {
    lookupOverride = denied;
    await assert.rejects(send(), /not an accessible allowed community channel/);
  }
  assert.equal(posts.length, 1, "failed lookups must not POST");
  lookupOverride = undefined;
  await Promise.race([send(), untilDeadline]);
  assert.equal(posts.length, 2);
  await assertBatch(posts[1], "11");
  losePostResponse = true;
  await assert.rejects(send(), error => error.name !== "PlatformMessageNotDispatchedError" && error.retryable !== true);
  assert.equal(posts.length, 3, "an ambiguous POST must not be replayed");
} finally {
  clearTimeout(timer);
  stop.abort();
  await started;
}
console.log("Community multipart: both sends preserve all five filenames, MIME types and byte sequences");
