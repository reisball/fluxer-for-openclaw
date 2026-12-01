// Runs against an extracted package with the pinned SDK and mocked Fluxer I/O.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { crc32 } from "node:zlib";
import { nativeWav } from "../test/fixtures/voice.ts";
import { fixturePdf, textBytes } from "../test/fixtures/documents.ts";
import { zipBytes } from "../test/fixtures/archive.ts";

const [staged, stateDir] = process.argv.slice(2);
process.env.OPENCLAW_STATE_DIR = stateDir;
process.env.OPENCLAW_CONFIG_PATH = join(stateDir, "openclaw.json");
process.env.FLUXER_BOT_TOKEN = "fixture-token-not-a-secret";
const sdkPath = join(staged, "node_modules/openclaw");
const { version } = JSON.parse(await readFile(join(sdkPath, "package.json"), "utf8"));
assert.ok(["2026.11.12", "2026.12.1-beta.3"].includes(version), "Use a pinned SDK fixture");
const { getMediaDir, encodePngRgba, saveMediaBuffer } = await import(pathToFileURL(join(sdkPath, "dist/plugin-sdk/media-runtime.js")));
const { buildChannelInboundEventContext, dispatchChannelInboundTurn } = await import(pathToFileURL(join(sdkPath, "dist/plugin-sdk/channel-inbound.js")));
const { resolveAgentRoute } = await import(pathToFileURL(join(sdkPath, "dist/plugin-sdk/routing.js")));
const mediaDir = getMediaDir();
assert.equal(mediaDir, join(stateDir, "media"));
const voiceDir = join(mediaDir, "tool-speech-synthesis");
await mkdir(voiceDir, { recursive: true });
await writeFile(process.env.OPENCLAW_CONFIG_PATH, JSON.stringify({ logging: { file: join(stateDir, "fixture.log") } }));
const autoWav = join(voiceDir, "tts.wav");
const explicitWav = join(stateDir, "explicit.wav");
const audio = nativeWav();
audio.writeInt16LE(16384, 44);
const imageDir = join(mediaDir, "tool-image-generation");
await mkdir(imageDir, { recursive: true });
const autoPng = join(imageDir, "generated.png");
const explicitPng = join(stateDir, "explicit.png");
const png = encodePngRgba(Buffer.from([255, 0, 0, 255]), 1, 1);
await Promise.all([writeFile(autoWav, audio), writeFile(explicitWav, audio), writeFile(autoPng, png), writeFile(explicitPng, png)]);

const pdf = fixturePdf();
const { path: autoZip } = await saveMediaBuffer(zipBytes, "application/zip", "outbound", undefined, "données.ZIP");
const explicitZip = join(stateDir, "bundle.zip");
const explicitText = join(stateDir, "rapport été.TXT");
const unsafeText = join(stateDir, 'bad"name.txt');
const maxBytes = 128 * 1024;
const maxText = join(stateDir, "cap.txt");
const tooBigText = join(stateDir, "oversize.txt");
await Promise.all([
  writeFile(explicitText, textBytes), writeFile(unsafeText, textBytes), writeFile(explicitZip, zipBytes),
  writeFile(maxText, Buffer.alloc(maxBytes, 65)), writeFile(tooBigText, Buffer.alloc(maxBytes + 1, 65)),
]);
const origin = "https://fluxer.invalid";
const gateway = "wss://fluxer.invalid/ws";
const posts = [];
const deletes = [];
const edits = [];
const traffic = [];
let socket;
let failVoice;
let failStatus;
const attachmentDispatches = new Map();
const automaticFailureSettled = Promise.withResolvers();
const dispatchedMessages = [];
const downloads = [];
const attachment = (id, filename, content_type, bytes) => ({
  id, filename, content_type, size: bytes.length,
  url: origin + "/media/attachments/20/" + id + "/" + encodeURIComponent(filename),
});
const inboundPdf = attachment("31", "café report.PDF", "application/pdf", pdf);
const inboundPng = attachment("32", "photo.png", "image/png", png);
// A valid PNG with a text chunk, exactly one byte over the SDK's default
// saveMediaBuffer limit. Fluxer traffic remains mocked.
const maxInboundFileBytes = 5 * 1024 * 1024 + 1;
const pngText = Buffer.alloc(maxInboundFileBytes - png.length, 65);
pngText.writeUInt32BE(pngText.length - 12);
pngText.write("tEXtComment\0", 4);
pngText.writeUInt32BE(crc32(pngText.subarray(4, -4)), pngText.length - 4);
const largePng = Buffer.concat([png.subarray(0, -12), pngText, png.subarray(-12)]);
const inboundLargePng = attachment("36", "large.png", "image/png", largePng);
const inboundZip = attachment("33", "résumé.zip", "application/zip", zipBytes);
const rejected = { ...inboundZip, id: "34", url: "https://other.invalid/attachments/20/34/rejected.zip" };
const missing = attachment("35", "DO-NOT-ECHO.pdf", "application/pdf", pdf);
const available = new Map([
  [inboundPdf.url, [pdf, inboundPdf]], [inboundPng.url, [png, inboundPng]],
  [inboundZip.url, [zipBytes, inboundZip]], [inboundLargePng.url, [largePng, inboundLargePng]],
]);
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
  message(id = "10", fields = {}) {
    this.emit("message", JSON.stringify({ op: 0, t: "MESSAGE_CREATE", s: 1, d: {
      id, guild_id: "30", channel_id: "20", author: { id: "40" },
      type: 0, content: "Hello <@99>", mentions: [{ id: "99" }], ...fields,
    } }));
  }
  close() { this.readyState = 3; }
};
globalThis.fetch = async (url, init) => {
  if (available.has(url) || url === missing.url) {
    downloads.push(url);
    assert.equal(init.credentials, "omit");
    assert.equal(new Headers(init.headers).get("Authorization"), null);
    assert.equal(init.redirect, "error");
    if (url === missing.url) return new Response(null, { status: 410 });
    const [bytes, item] = available.get(url);
    return new Response(bytes, { headers: { "Content-Type": item.content_type } });
  }
  switch (url) {
    case origin + "/.well-known/fluxer":
      return Response.json({ endpoints: { api_public: origin + "/api", gateway }, limits: { rules: [{ limits: { max_attachment_file_size: maxBytes } }] } });
    case origin + "/api/v1/gateway/bot":
      return Response.json({ url: gateway, shards: 1 });
    case origin + "/api/v1/channels/20":
      return Response.json({ id: "20", guild_id: "30" });
    case origin + "/api/v1/channels/20/typing":
      return new Response(null, { status: 204 });
    case origin + "/api/v1/channels/20/messages": {
      const n = posts.length;
      posts.push(init.body);
      traffic.push(`POST ${100 + n}`);
      if (failVoice && init.body instanceof FormData) throw new Error("Lost create response");
      if (failStatus && init.body instanceof FormData) return new Response(null, { status: failStatus });
      return Response.json({ id: String(100 + n) });
    }
    case origin + "/api/v1/channels/20/messages/106":
    case origin + "/api/v1/channels/20/messages/110":
      assert.equal(init.method, "DELETE");
      assert.equal(init.body, undefined);
      deletes.push(url.split("/").at(-1));
      traffic.push(`DELETE ${deletes.at(-1)}`);
      return new Response(null, { status: 204 });
    case origin + "/api/v1/channels/20/messages/112":
      assert.equal(init.method, "PATCH");
      edits.push(JSON.parse(init.body));
      traffic.push("PATCH 112");
      return Response.json({ id: "112", channel_id: "20" });
    default:
      assert.fail("Unexpected network destination");
  }
};
const { default: entry, plugin } = await import(pathToFileURL(join(staged, "dist/index.js")));
const channel = "fluxer-for-openclaw";
assert.equal(entry.id, channel);
assert.equal(entry.name, "Fluxer for OpenClaw");
assert.equal(plugin.id, channel);
assert.deepEqual(plugin.meta, JSON.parse(await readFile(join(staged, "package.json"), "utf8")).openclaw.channel);
assert.equal(plugin.messaging.targetResolver.hint, "fluxer-for-openclaw:<channel-id>");
assert.equal(plugin.capabilities.media, true);
assert.deepEqual(plugin.capabilities.tts.voice, {
  synthesisTarget: "audio-file", audioFileFormats: ["wav"], captionedFinalText: false,
});
assert.equal(typeof plugin.outbound.sendMedia, "function");
const cfg = {
  channels: { [channel]: {
    enabled: true, origin, guildId: "30", channelId: "20", agentId: "fixture",
    inboundAttachments: { maxFileBytes: maxInboundFileBytes, maxTotalBytes: 6 * 1024 * 1024 },
  } },
  bindings: [{ agentId: "fixture", match: { channel, accountId: "default", guildId: "30" } }],
};
const routeInput = { cfg, channel, accountId: "default", peer: { kind: "channel", id: "20" }, guildId: "30" };
const route = resolveAgentRoute(routeInput);
assert.equal(route.matchedBy, "binding.guild");
assert.equal(route.sessionKey, "agent:fixture:fluxer-for-openclaw:channel:20");
assert.equal(resolveAgentRoute({ ...routeInput, channel: "fluxer" }).matchedBy, "default");
const oldRoute = resolveAgentRoute({ ...routeInput, channel: "fluxer", cfg: {
  bindings: [{ agentId: "fixture", match: { ...cfg.bindings[0].match, channel: "fluxer" } }],
} });
assert.equal(oldRoute.sessionKey, "agent:fixture:fluxer:channel:20");
assert.notEqual(oldRoute.sessionKey, route.sessionKey);
const controller = new AbortController();
let status = {};
const inbound = Promise.withResolvers();
const resolved = plugin.config.resolveAccount(cfg);
assert.equal(resolved.statusCard, "off");
assert.equal(resolved.statusCardSummary, true);
assert.equal(resolved.statusCardSummaryPlacement, "append");
resolved.statusCardSummaryPlacement = "reply";
assert.equal(resolved.statusCardRecap, false);
assert.equal(resolved.statusCardMaxToolRows, 5);
const started = plugin.gateway.startAccount({
  cfg, account: resolved, abortSignal: controller.signal,
  getStatus: () => status, setStatus: (s) => { status = s; },
  channelRuntime: {
    routing: { resolveAgentRoute },
    text: { chunkText: (text) => text === "Normal final reply" ? ["Normal final", "reply"] : [text] }, media: { saveMediaBuffer },
    inbound: {
      buildContext(args) {
        if (["15", "17", "21", "22"].includes(args.messageId)) {
          attachmentDispatches.set(args.messageId, { facts: args.media, body: args.message.body, raw: args.message.rawBody, agent: args.message.bodyForAgent });
        }
        return buildChannelInboundEventContext(args);
      },
      async dispatch(params) {
        const { delivery, ctxPayload, replyOptions } = params;
        dispatchedMessages.push(ctxPayload.MessageSid);
        assert.equal(params.channel, channel);
        assert.equal(ctxPayload.Provider, channel);
        assert.equal(ctxPayload.Surface, channel);
        assert.equal(ctxPayload.From, "fluxer-for-openclaw:20");
        assert.equal(ctxPayload.To, "fluxer-for-openclaw:20");
        assert.equal(ctxPayload.SessionKey, route.sessionKey);
        if (ctxPayload.MessageSid === "11" || ctxPayload.MessageSid === "12") {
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
          return dispatchChannelInboundTurn({
            ...params,
            dispatchReplyFromConfig: async ({ dispatcher }) => {
              const queuedFinal = dispatcher.sendFinalReply({ text: "Normal final reply" });
              return { queuedFinal, counts: dispatcher.getQueuedCounts() };
            },
          });
        }
        assert.equal(replyOptions.onItemEvent, undefined);
        if (ctxPayload.MessageSid === "13" || ctxPayload.MessageSid === "14") {
          return dispatchChannelInboundTurn({
            ...params,
            dispatchReplyFromConfig: async ({ dispatcher }) => {
              const queuedFinal = dispatcher.sendFinalReply({
                mediaUrl: autoPng,
                ...(ctxPayload.MessageSid === "14" ? { text: "Automatic image caption" } : {}),
              });
              return { queuedFinal, counts: dispatcher.getQueuedCounts() };
            },
          });
        }
        if (ctxPayload.MessageSid === "22") {
          assert.deepEqual(ctxPayload.media.map(({ kind, contentType }) => [kind, contentType]), [["image", "image/png"]]);
          return { queuedFinal: false, counts: {} };
        }
        if (["15", "17", "18", "21"].includes(ctxPayload.MessageSid)) {
          if (ctxPayload.MessageSid === "21") {
            assert.equal(ctxPayload.BodyForAgent, "Ordinary chatter");
            return { queuedFinal: false, counts: {} };
          }
          if (ctxPayload.MessageSid === "17") {
            assert.deepEqual(ctxPayload.media.map(({ contentType }) => contentType), ["application/zip"]);
            assert.equal(ctxPayload.BodyForAgent, "[file attached]\n\n[One or more Fluxer attachments were unavailable.]");
            return { queuedFinal: false, counts: {} };
          }
          if (ctxPayload.MessageSid === "15") {
            assert.deepEqual(ctxPayload.media.map(({ contentType }) => contentType), ["application/pdf", "image/png", "application/zip"]);
            assert.equal(ctxPayload.BodyForAgent, "Review these fixtures\n\n[One or more Fluxer attachments were unavailable.]");
          }
          try {
            return await dispatchChannelInboundTurn({
              ...params,
              dispatchReplyFromConfig: async ({ dispatcher }) => {
                const queuedFinal = dispatcher.sendFinalReply({ mediaUrl: autoZip, text: "Automatic ZIP caption" });
                return { queuedFinal, counts: dispatcher.getQueuedCounts() };
              },
            });
          } finally {
            if (ctxPayload.MessageSid === "18") automaticFailureSettled.resolve();
          }
        }
        assert.ok(!["16", "19", "20"].includes(ctxPayload.MessageSid), "Rejected attachment-only turn must not dispatch");
        try {
          // Simulates the released TTS payload after synthesis, not a provider call.
          const receipt = await delivery.deliver({ audioAsVoice: true, mediaUrl: autoWav, text: "Automatic reply" });
          await delivery.deliver({ mediaUrl: autoWav, audioAsVoice: false, text: "Ordinary reply" });
          inbound.resolve(receipt);
        } catch (error) {
          inbound.reject(error);
        }
      },
    },
  },
});
const waitFor = async (predicate) => {
  for (let i = 0; i < 250 && !predicate(); i++) await sleep(10);
  assert.ok(predicate(), `Unexpected mocked Fluxer traffic: ${traffic.join(", ")}`);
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
    cfg, to: "fluxer-for-openclaw:20", replyToId: "10",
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
  assert.deepEqual(result, { channel, messageId: "103", chatId: "20" });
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
  await assert.rejects(plugin.outbound.sendPayload({ ...explicit, to: "fluxer-for-openclaw:21" }), /outside configured channel/);
  await assert.rejects(plugin.outbound.sendPayload({ ...explicit, to: "fluxer:20" }), /outside configured channel/);
  assert.equal(posts.length, 5);
  failVoice = true;
  await assert.rejects(plugin.outbound.sendPayload(explicit), /fluxer_request_failed/);
  assert.equal(posts.length, 6);
  assert.ok(posts[5] instanceof FormData);

  // Exercise the packaged adapter with the released SDK's real dispatcher
  // and delivery observer. Only progress and model reply production are faked.
  resolved.statusCard = "icons";
  resolved.statusCardRecap = true;
  resolved.statusCardMaxToolRows = 8;
  socket.message("11");
  await waitFor(() => posts.length === 10 && deletes.length === 1);
  assert.deepEqual(traffic.slice(6), ["POST 106", "POST 107", "POST 108", "DELETE 106", "POST 109"]);
  const card = JSON.parse(posts[6]);
  assert.equal(card.message_reference.message_id, "11");
  assert.equal(card.content.split("\n").slice(2).length, 8);
  assert.match(card.content, /^⏳ Working · 00:00\n\n/);
  assert.match(card.content, /🔎 ⏳ Web Search/);
  assert.doesNotMatch(card.content, /private search arguments|Checking sources|Running:|⏱️|OpenClaw/);
  assert.equal(JSON.parse(posts[7]).content, "Normal final");
  assert.equal(JSON.parse(posts[8]).content, "reply");
  const summary = JSON.parse(posts[9]);
  assert.equal(summary.message_reference.message_id, "108");
  assert.match(summary.content, /^⏱️ [0-9:]+ · 8 calls\n\n📋 Tool recap/);
  assert.match(summary.content, /🔎 ✅ Web Search ×1/);
  assert.match(summary.content, /🔎 ❔ Web Search ×7/);
  assert.deepEqual(summary.allowed_mentions, { parse: [], replied_user: false });

  resolved.statusCard = "detailed";
  resolved.statusCardSummaryPlacement = "append";
  socket.message("12");
  await waitFor(() => posts.length === 14 && deletes.length === 2 && edits.length === 1);
  assert.deepEqual(traffic.slice(11), ["POST 110", "POST 111", "POST 112", "DELETE 110", "PATCH 112", "POST 113"]);
  const detailed = JSON.parse(posts[10]);
  assert.equal(detailed.message_reference.message_id, "12");
  assert.match(detailed.content, /🔎 ⏳ Web Search · Checking sources/);
  assert.doesNotMatch(detailed.content, /private search arguments/);
  assert.equal(JSON.parse(posts[11]).content, "Normal final");
  assert.equal(JSON.parse(posts[12]).content, "reply");
  assert.match(edits[0].content, /^reply\n\n⏱️ [0-9:]+ · 8 calls$/);
  assert.deepEqual(edits[0].allowed_mentions, { parse: [], replied_user: false });
  const separateRecap = JSON.parse(posts[13]);
  assert.equal(separateRecap.message_reference.message_id, "112");
  assert.match(separateRecap.content, /^📋 Tool recap\n/);
  assert.doesNotMatch(separateRecap.content, /⏱️/);

  failVoice = false;
  resolved.statusCard = "off";
  const assertImage = async (position, reply, caption, names = ["image-1.png"], flags = 4) => {
    const form = posts[position];
    assert.ok(form instanceof FormData);
    assert.deepEqual(voiceJson(form), {
      allowed_mentions: { parse: [], replied_user: false },
      message_reference: { channel_id: "20", message_id: reply },
      ...(caption === undefined ? {} : { content: caption }),
      flags,
      attachments: names.map((filename, id) => ({ id, filename, content_type: "image/png" })),
    });
    for (const [index, name] of names.entries()) {
      const file = form.get(`files[${index}]`);
      assert.equal(file.name, name);
      assert.equal(file.type, "image/png");
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), png);
    }
  };
  socket.message("13");
  await waitFor(() => posts.length === 15);
  await assertImage(14, "13");
  socket.message("14");
  await waitFor(() => posts.length === 16);
  await assertImage(15, "14", "Automatic image caption");

  const imageHandoffs = [];
  const explicitImage = {
    cfg, to: "fluxer-for-openclaw:20", replyToId: "10", mediaUrl: explicitPng, text: "Explicit image caption",
    mediaAccess: { localRoots: [stateDir] }, silent: true,
    onPlatformSendDispatch: () => imageHandoffs.push("dispatch"),
    assertDirectAdapterHandoff: () => imageHandoffs.push("assert"),
    onDeliveryResult: ({ messageId }) => imageHandoffs.push(messageId),
  };
  assert.deepEqual(await plugin.outbound.sendMedia(explicitImage), { channel, messageId: "116", chatId: "20" });
  await assertImage(16, "10", "Explicit image caption", undefined, 4100);
  assert.deepEqual(imageHandoffs, ["dispatch", "assert", "116"]);

  await plugin.outbound.sendPayload({
    ...explicitImage, payload: { mediaUrl: explicitPng, mediaUrls: [explicitPng, autoPng] },
  });
  await assertImage(17, "10", undefined, ["image-1.png", "image-2.png"], 4100);

  const virtual = join(stateDir, "virtual.png");
  await plugin.outbound.sendMedia({
    ...explicitImage, mediaUrl: virtual,
    mediaAccess: { localRoots: [stateDir], readFile: async file => {
      assert.equal(file, virtual);
      return png;
    } },
  });
  await assertImage(18, "10", "Explicit image caption", undefined, 4100);

  await assert.rejects(plugin.outbound.sendMedia({ ...explicitImage, mediaAccess: { localRoots: [voiceDir] } }),
    /fluxer_attachment_media_load_rejected/);
  await assert.rejects(plugin.outbound.sendPayload({
    ...explicitImage, payload: { mediaUrls: [explicitPng, tooBigText] },
  }), /fluxer_attachment_media_load_rejected/);
  await assert.rejects(plugin.outbound.sendMedia({
    ...explicitImage, assertDirectAdapterHandoff: () => { throw new Error("send authority revoked"); },
  }), /send authority revoked/);
  assert.equal(posts.length, 19);
  failVoice = true;
  await assert.rejects(plugin.outbound.sendMedia(explicitImage), /fluxer_request_failed/);
  assert.equal(posts.length, 20);
  failVoice = false;
  const offset = posts.length;
  const assertFile = async (form, position, mime, filename, expectBytes) => {
    assert.ok(form instanceof FormData);
    assert.deepEqual(voiceJson(form).attachments[position], { id: position, filename, content_type: mime });
    const file = form.get("files[" + position + "]");
    assert.equal(file.name, filename);
    assert.equal(file.type, mime);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), expectBytes);
  };
  socket.message("15", { content: "<@99> Review these fixtures", attachments: [inboundPdf, inboundPng, inboundZip, missing] });
  await waitFor(() => posts.length === offset + 1);
  const { facts, raw, agent } = attachmentDispatches.get("15");
  assert.equal(raw, "Review these fixtures");
  assert.doesNotMatch(agent, /DO-NOT-ECHO/);
  assert.deepEqual(facts.map(({ kind, fileName }) => [kind, fileName]),
    [[undefined, inboundPdf.filename], ["image", inboundPng.filename], [undefined, inboundZip.filename]]);
  for (const [index, bytes] of [pdf, png, zipBytes].entries()) assert.deepEqual(await readFile(facts[index].path), bytes);
  await assertFile(posts[offset], 0, "application/zip", "données.zip", zipBytes);
  assert.equal(voiceJson(posts[offset]).content, "Automatic ZIP caption");
  assert.equal(voiceJson(posts[offset]).message_reference.message_id, "15");
  assert.deepEqual(downloads, [inboundPdf.url, inboundPng.url, inboundZip.url]);

  // Attachment-only still uses ordinary scope and mention rules. Unavailable
  // files don't cause a standalone notice, scoped or otherwise.
  socket.message("19", { content: "", mentions: [], attachments: [inboundZip] });
  socket.message("16", { content: "<@99>", attachments: [rejected] });
  await sleep(20);
  assert.deepEqual(downloads, [inboundPdf.url, inboundPng.url, inboundZip.url]);
  resolved.requireMention = false;
  socket.message("17", { content: "", mentions: [], attachments: [inboundZip, missing] });
  await waitFor(() => attachmentDispatches.has("17") && downloads.length === 5);
  assert.equal(attachmentDispatches.get("17").body, "[file attached]");
  assert.equal(attachmentDispatches.get("17").agent, "[file attached]\n\n[One or more Fluxer attachments were unavailable.]");
  socket.message("20", { content: "", mentions: [], attachments: [missing] });
  socket.message("21", { content: "Ordinary chatter", mentions: [], attachments: [rejected] });
  await waitFor(() => dispatchedMessages.includes("21"));
  assert.equal(attachmentDispatches.get("21").agent, "Ordinary chatter");
  assert.deepEqual(downloads.slice(3), [inboundZip.url, missing.url, missing.url]);
  assert.equal(posts.length, offset + 1);

  socket.message("22", { content: "", attachments: [inboundLargePng] });
  await waitFor(() => dispatchedMessages.includes("22"));
  assert.equal(downloads.at(-1), inboundLargePng.url);
  const largeImageContext = attachmentDispatches.get("22");
  assert.equal(largeImageContext.body, "[image attached]");
  assert.deepEqual(await readFile(largeImageContext.facts[0].path), largePng);

  const explicitDocument = { ...explicitImage, mediaUrl: explicitText, text: "Explicit TXT caption" };
  assert.equal((await plugin.outbound.sendMedia(explicitDocument)).messageId, String(100 + offset + 1));
  await assertFile(posts.at(-1), 0, "text/plain", "rapport été.TXT", textBytes);
  assert.equal(voiceJson(posts.at(-1)).content, "Explicit TXT caption");
  assert.equal(voiceJson(posts.at(-1)).message_reference.message_id, "10");

  await plugin.outbound.sendPayload({ ...explicitDocument, payload: { mediaUrls: [explicitPng, explicitZip] } });
  await assertFile(posts.at(-1), 0, "image/png", "image-1.png", png);
  await assertFile(posts.at(-1), 1, "application/zip", "bundle.zip", zipBytes);
  await plugin.outbound.sendMedia({ ...explicitDocument, mediaUrl: explicitWav });
  await assertFile(posts.at(-1), 0, "audio/wav", "explicit.wav", audio);
  assert.equal(voiceJson(posts.at(-1)).flags, 4100);
  await plugin.outbound.sendMedia({ ...explicitDocument, mediaUrl: maxText });
  assert.equal(posts.at(-1).get("files[0]").size, maxBytes);
  const beforeRejected = posts.length;
  for (const [mediaUrl, pattern] of [
    [tooBigText, /fluxer_attachment_media_load_rejected/],
    [unsafeText, /fluxer_attachment_filename_invalid/],
  ]) await assert.rejects(plugin.outbound.sendMedia({ ...explicitDocument, mediaUrl }), pattern);
  await assert.rejects(plugin.outbound.sendMedia({ ...explicitDocument, mediaAccess: { localRoots: [voiceDir] } }),
    /fluxer_attachment_media_load_rejected/);
  await assert.rejects(plugin.outbound.sendPayload({
    ...explicitDocument, payload: { mediaUrls: [explicitText, maxText] },
  }), /fluxer_attachment_media_load_rejected/);
  assert.equal(posts.length, beforeRejected);

  for (const [status, error] of [[400, "rejected_by_instance"], [403, "permission_denied"], [413, "size_exceeded"]]) {
    const before = posts.length;
    failStatus = status;
    let confirmed = 0;
    await assert.rejects(plugin.outbound.sendMedia({ ...explicitDocument, onDeliveryResult: () => confirmed++ }),
      new RegExp("fluxer_attachment_" + error));
    assert.equal(posts.length, before + 1);
    assert.equal(confirmed, 0);
  }
  socket.message("18");
  await Promise.race([automaticFailureSettled.promise, sleep(2500).then(() => assert.fail("Automatic upload did not settle"))]);
  assert.equal(posts.length, beforeRejected + 4);
  assert.ok(!dispatchedMessages.some(id => ["16", "19", "20"].includes(id)));
  assert.ok(posts.at(-1) instanceof FormData);
  assert.equal(voiceJson(posts.at(-1)).message_reference.message_id, "18");
} finally {
  controller.abort();
  await started;
}
console.log("OpenClaw " + version + " packaged identity, routing, status-card, voice, image and generic attachment smoke passed (mock Fluxer)");
