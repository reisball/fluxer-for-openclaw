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
  message() {
    this.emit("message", JSON.stringify({ op: 0, t: "MESSAGE_CREATE", s: 1, d: {
      id: "10", guild_id: "30", channel_id: "20", author: { id: "40" },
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
const started = plugin.gateway.startAccount({
  cfg, account: plugin.config.resolveAccount(cfg), abortSignal: controller.signal,
  getStatus: () => status, setStatus: (s) => { status = s; },
  channelRuntime: {
    routing: { resolveAgentRoute: () => ({ agentId: "fixture", sessionKey: "fixture", matchedBy: "binding.peer" }) },
    text: { chunkText: (text) => [text] }, media: { saveMediaBuffer: () => assert.fail("Not inbound media") },
    inbound: {
      buildContext: (facts) => facts,
      async dispatch({ delivery }) {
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
} finally {
  controller.abort();
  await started;
}
console.log("OpenClaw 2026.11.12 packaged voice callback and explicit adapter smoke passed (mock Fluxer)");
