// Runs against an extracted package with the pinned SDK and mocked Fluxer I/O.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { nativeWav } from "../test/fixtures/voice.ts";

const [staged, stateDir] = process.argv.slice(2);
process.env.OPENCLAW_STATE_DIR = stateDir;
process.env.OPENCLAW_CONFIG_PATH = join(stateDir, "openclaw.json");
process.env.FLUXER_BOT_TOKEN = "fixture-token-not-a-secret";
const sdkPath = join(staged, "node_modules/openclaw");
assert.equal(JSON.parse(await readFile(join(sdkPath, "package.json"), "utf8")).version, "2026.11.12");
const { getMediaDir } = await import(pathToFileURL(join(sdkPath, "dist/plugin-sdk/media-runtime.js")));
const mediaDir = getMediaDir();
assert.equal(mediaDir, join(stateDir, "media"));
const voiceDir = join(mediaDir, "tool-speech-synthesis");
await mkdir(voiceDir, { recursive: true });
const autoWav = join(voiceDir, "tts.wav");
const explicitWav = join(stateDir, "explicit.wav");
const audio = nativeWav();
audio.writeInt16LE(16384, 44);
await Promise.all([writeFile(autoWav, audio), writeFile(explicitWav, audio)]);

const origin = "https://fluxer.invalid";
const gateway = "wss://fluxer.invalid/ws";
const posts = [];
const patches = [];
let socket;
let failVoice;
globalThis.WebSocket = class extends EventEmitter {
  readyState = 1;
  constructor(url) {
    super();
    assert.equal(url, gateway + "?v=1&encoding=json");
    socket = this;
  }
  ready() {
    this.emit("message", JSON.stringify({ op: 0, t: "READY", d: {
      user: { id: "99", bot: true }, session_id: "fixture", guilds: [],
    } }));
  }
  message(id = "10") {
    this.emit("message", JSON.stringify({ op: 0, t: "MESSAGE_CREATE", s: 1, d: {
      id, guild_id: "30", channel_id: "20", author: { id: "40" },
      type: 0, content: "Hello <@99>", mentions: [{ id: "99" }],
    } }));
  }
  close() { this.readyState = 3; }
};
globalThis.fetch = async (url, init) => {
  switch (url) {
    case origin + "/.well-known/fluxer":
      return Response.json({ endpoints: { api_public: origin + "/api", gateway } });
    case origin + "/api/v1/gateway/bot":
      return Response.json({ url: gateway, shards: 1 });
    case origin + "/api/v1/channels/20":
      return Response.json({ id: "20", guild_id: "30" });
    case origin + "/api/v1/channels/20/typing":
      return new Response(null, { status: 204 });
    case origin + "/api/v1/channels/20/messages": {
      const n = posts.length;
      posts.push(init.body);
      if (failVoice && init.body instanceof FormData) throw new Error("Lost create response");
      return Response.json({ id: String(100 + n) });
    }
    case origin + "/api/v1/channels/20/messages/106":
    case origin + "/api/v1/channels/20/messages/108":
      assert.equal(init.method, "PATCH");
      patches.push(JSON.parse(init.body));
      return Response.json({ id: url.split("/").at(-1), channel_id: "20" });
    default:
      assert.fail("Unexpected network destination");
  }
};
const { plugin } = await import(pathToFileURL(join(staged, "dist/index.js")));
assert.equal(plugin.capabilities.media, false);
assert.deepEqual(plugin.capabilities.tts.voice, {
  synthesisTarget: "audio-file", audioFileFormats: ["wav"], captionedFinalText: false,
});
assert.equal(plugin.outbound.sendMedia, undefined);
const cfg = { channels: { fluxer: { enabled: true, origin, guildId: "30", channelId: "20", agentId: "fixture" } } };
const controller = new AbortController();
let status = {};
const inbound = Promise.withResolvers();
const resolved = plugin.config.resolveAccount(cfg);
assert.equal(resolved.statusCard, "off");
assert.equal(resolved.statusCardMaxToolRows, 5);
const started = plugin.gateway.startAccount({
  cfg, account: resolved, abortSignal: controller.signal,
  getStatus: () => status, setStatus: (s) => { status = s; },
  channelRuntime: {
    routing: { resolveAgentRoute: () => ({ agentId: "fixture", sessionKey: "fixture", matchedBy: "binding.peer" }) },
    text: { chunkText: (text) => [text] }, media: { saveMediaBuffer: () => assert.fail("Not inbound media") },
    inbound: {
      buildContext: (facts) => facts,
      async dispatch({ delivery, ctxPayload, replyOptions }) {
        if (ctxPayload.messageId === "11" || ctxPayload.messageId === "12") {
          replyOptions.onPreparedAgentRunStart({ runId: "fixture", transcriptStart: null });
          replyOptions.onItemEvent({ kind: "tool", toolCallId: "alpha", phase: "update", name: "web_search",
            status: "running", progressText: "Checking sources", meta: "private search arguments" });
          for (let i = 0; i < 7; i++) {
            replyOptions.onItemEvent({ kind: "tool", toolCallId: "extra-" + i,
              phase: "start", name: "web_search", status: "running" });
          }
          await sleep(10);
          replyOptions.onItemEvent({ kind: "tool", toolCallId: "alpha", phase: "end", status: "completed" });
          replyOptions.onAgentRunTerminalOutcome("completed");
          await delivery.deliver({ text: "Normal final reply" });
          return;
        }
        assert.equal(replyOptions.onItemEvent, undefined);
        try {
          // Simulates the released TTS payload after synthesis, not a provider call.
          const receipt = await delivery.deliver({ audioAsVoice: true, mediaUrl: autoWav, text: "Automatic reply" });
          await delivery.deliver({ mediaUrl: autoWav, text: "Ordinary reply" });
          inbound.resolve(receipt);
        } catch (error) {
          inbound.reject(error);
        }
      },
    },
  },
});
const waitFor = async (predicate) => {
  for (let i = 0; i < 50 && !predicate(); i++) await sleep(10);
  assert.ok(predicate());
};
const voiceJson = (form) => JSON.parse(form.get("payload_json"));
try {
  await waitFor(() => socket);
  socket.ready();
  await waitFor(() => status.connected);
  socket.message();
  const receipt = await Promise.race([inbound.promise, sleep(2500).then(() => assert.fail("No inbound result"))]);
  assert.deepEqual(receipt.messageIds, ["100", "101"]);
  assert.equal(voiceJson(posts[0]).flags, 8192);
  assert.equal(voiceJson(posts[0]).message_reference.message_id, "10");
  assert.equal(JSON.parse(posts[1]).content, "Automatic reply");
  assert.equal(JSON.parse(posts[1]).message_reference, undefined);
  assert.equal(JSON.parse(posts[2]).content, "Ordinary reply");
  assert.equal(JSON.parse(posts[2]).flags, 4);

  const explicit = {
    cfg, to: "fluxer:20", replyToId: "10",
    payload: { mediaUrl: explicitWav, audioAsVoice: true, text: "Explicit caption" },
    mediaAccess: { localRoots: [stateDir] },
  };
  const handoffs = [];
  const reportedIds = [];
  const result = await plugin.outbound.sendPayload({
    ...explicit,
    onPlatformSendDispatch: () => handoffs.push("dispatch"),
    assertDirectAdapterHandoff: () => handoffs.push("assert"),
    onDeliveryResult: (result) => reportedIds.push(result.messageId),
  });
  assert.equal(result.messageId, "103");
  assert.deepEqual(reportedIds, ["103", "104"]);
  assert.deepEqual(handoffs, ["dispatch", "assert", "dispatch", "assert"]);
  const fields = voiceJson(posts[3]);
  assert.equal(fields.flags, 8192);
  assert.equal(fields.content, undefined);
  assert.equal(fields.attachments[0].duration, 1);
  assert.equal(Buffer.from(fields.attachments[0].waveform, "base64")[0], 255);
  assert.deepEqual(Buffer.from(await posts[3].get("files[0]").arrayBuffer()), audio);
  assert.equal(JSON.parse(posts[4]).content, "Explicit caption");
  assert.equal(JSON.parse(posts[4]).flags, 4);

  await assert.rejects(plugin.outbound.sendPayload({ ...explicit, mediaAccess: { localRoots: [voiceDir] } }),
    /fluxer_voice_media_load_rejected/);
  await assert.rejects(plugin.outbound.sendPayload({ ...explicit, to: "fluxer:21" }), /outside configured channel/);
  assert.equal(posts.length, 5);
  failVoice = true;
  await assert.rejects(plugin.outbound.sendPayload(explicit), /fluxer_request_failed/);
  assert.equal(posts.length, 6);
  assert.ok(posts[5] instanceof FormData);

  // Exercise the staged plugin's SDK formatter and same-ID transport. The
  // channel-runtime fixture calls the SDK callbacks; no agent or provider runs.
  resolved.statusCard = "icons";
  resolved.statusCardRecap = true;
  resolved.statusCardMaxToolRows = 8;
  socket.message("11");
  await waitFor(() => posts.length === 8 && patches.length === 1);
  const card = JSON.parse(posts[6]);
  assert.equal(card.message_reference.message_id, "11");
  assert.match(card.content, /🔎 ⏳ Web Search/);
  assert.match(card.content, /⏱️ [0-9:]+ · 8 calls$/);
  assert.doesNotMatch(card.content, /private search arguments|Checking sources|Running:/);
  assert.equal(JSON.parse(posts[7]).content, "Normal final reply");
  assert.match(patches[0].content, /🔎 ✅ Web Search ×1/);
  assert.match(patches[0].content, /📋 Tool recap/);
  assert.match(patches[0].content, /8 calls/);
  assert.equal(patches[0].content.split("\n\n")[1].split("\n").length, 8);
  assert.deepEqual(patches[0].allowed_mentions, { parse: [], replied_user: false });

  resolved.statusCard = "detailed";
  socket.message("12");
  await waitFor(() => posts.length === 10 && patches.length === 2);
  const detailed = JSON.parse(posts[8]);
  assert.equal(detailed.message_reference.message_id, "12");
  assert.match(detailed.content, /🔎 ⏳ Web Search · Checking sources/);
  assert.doesNotMatch(detailed.content, /private search arguments/);
  assert.equal(JSON.parse(posts[9]).content, "Normal final reply");
  assert.doesNotMatch(patches[1].content, /Checking sources|private search arguments/);
} finally {
  controller.abort();
  await started;
}
console.log("OpenClaw 2026.11.12 packaged status card, voice callback and explicit adapter smoke passed (mock Fluxer)");
