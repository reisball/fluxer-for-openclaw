import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, watch } from "node:fs";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { deliverVoicePayload, inspectVoiceWav, voiceLimitsFromDiscovery, type VoiceLimits } from "../../src/outbound-voice.ts";
import type { Transport } from "../../src/transport.ts";
import { failVoiceCleanup, nativeToneWav } from "../fixtures/voice.ts";

test("native voice normalization against the installed SDK and FFmpeg", {
  timeout: 45_000,
}, async t => {
  const temp = await mkdtemp(join(tmpdir(), "fluxer-normalization-test-"));
  const oldTmp = process.env.TMPDIR;
  process.env.TMPDIR = temp;
  t.after(async () => {
    if (oldTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = oldTmp;
    await rm(temp, { recursive: true, force: true });
  });
  const fixtures = new Map<string, Buffer>();
  const wav = nativeToneWav();
  const encode = (name: string, ...args: string[]) => {
    const file = join(temp, name);
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "wav", "-i", "pipe:0",
      ...args, file], { input: wav, timeout: 10_000 });
    return file;
  };
  const load = (name: string, file: string) => fixtures.set(name, readFileSync(file));
  load("variant", encode("variant.wav", "-c:a", "pcm_f32le"));
  load("ogg", encode("voice.ogg", "-c:a", "libopus"));
  load("long", encode("long.ogg", "-af", "aloop=loop=1:size=8000", "-c:a", "libopus"));
  load("webm", encode("voice.webm", "-c:a", "libopus"));
  load("m4a", encode("voice.m4a", "-c:a", "aac"));
  load("aac", encode("voice.aac", "-c:a", "aac"));
  load("mp3", encode("voice.mp3", "-c:a", "libmp3lame"));
  load("vorbis", encode("vorbis.ogg", "-c:a", "libvorbis"));
  load("mkv", encode("voice.mkv", "-c:a", "libopus"));
  load("video", encode("video.webm", "-f", "lavfi", "-i", "color=size=16x16:duration=1",
    "-c:v", "libvpx", "-c:a", "libopus", "-shortest"));
  fixtures.set("pcm16", wav);
  fixtures.set("raw", wav.subarray(44));
  const corrupt = Buffer.from(wav.subarray(0, 46));
  corrupt.writeUInt32LE(corrupt.length - 8, 4);
  corrupt.writeUInt32LE(2, 40);
  corrupt.writeUInt16LE(24, 34); // invalid 24-bit sample, too little data to decode
  corrupt.writeUInt16LE(3, 32);
  corrupt.writeUInt32LE(24000, 28);
  fixtures.set("corrupt", corrupt);
  for (const [name, bytes] of fixtures) await writeFile(join(temp, `claims-to-be-${name}.txt`), bytes);
  const defaults = voiceLimitsFromDiscovery(undefined);
  const send = async (fixture: string, uploads: unknown[], voiceLimits: VoiceLimits = defaults, signal = new AbortController().signal) =>
    deliverVoicePayload({
      transport: {
        voiceLimits,
        async sendVoice(target, bytes, metadata, replyTo) {
          uploads.push({ target, bytes, metadata, replyTo });
          return "900";
        },
        async send() { assert.fail("Unexpected caption after failed conversion"); },
      } as Transport,
      target: "22", replyToId: "101", signal,
      // Every fixture has the same misleading extension.
      media: { mediaAccess: { localRoots: [temp] } },
      payload: { audioAsVoice: true, mediaUrl: join(temp, `claims-to-be-${fixture}.txt`) },
      textChunks: () => [],
    });

  for (const kind of ["pcm16", "variant", "ogg", "webm", "m4a", "aac", "mp3"]) {
    await t.test(kind, async () => {
      const uploads: unknown[] = [];
      const limits = kind === "ogg" ? { maxBytes: 48_044, maxSeconds: 1 } : defaults;
      assert.equal(await send(kind, uploads, limits), "900");
      assert.equal(uploads.length, 1);
      const { bytes } = uploads[0] as { bytes: Buffer };
      if (kind === "pcm16") assert.deepEqual(bytes, wav);
      else assert.equal(bytes.readUInt32LE(24), 24_000);
      const metadata = inspectVoiceWav(bytes, defaults);
      assert.equal(metadata.duration, 1);
      assert.ok(Buffer.from(metadata.waveform, "base64").some(point => point > 0));
      assert.deepEqual(uploads, [{ target: "22", bytes, metadata, replyTo: "101" }]);
    });
  }

  for (const [kind, code, limits] of [
    ["vorbis", /unsupported_audio/, defaults],
    ["mkv", /unsupported_audio/, defaults],
    ["video", /unsupported_audio/, defaults],
    ["raw", /conversion_failed/, defaults],
    ["corrupt", /conversion_failed/, defaults],
    ["ogg", /size_exceeded/, { ...defaults, maxBytes: fixtures.get("ogg")!.length }],
    ["long", /duration_exceeded/, { ...defaults, maxSeconds: 1 }],
  ] as const) {
    await t.test(`rejects ${kind}: ${code}`, async () => {
      const uploads: unknown[] = [];
      await assert.rejects(send(kind, uploads, limits), code);
      assert.deepEqual(uploads, []);
    });
  }

  await t.test("voice cleanup failure preserves normalized audio", async t => {
    const verifyCleanup = failVoiceCleanup(t);
    const uploads: unknown[] = [];
    assert.equal(await send("ogg", uploads), "900");
    assert.equal(uploads.length, 1);
    assert.equal(inspectVoiceWav((uploads[0] as { bytes: Buffer }).bytes, defaults).duration, 1);
    verifyCleanup();
  });

  await t.test("voice cleanup failure preserves the unsupported audio error", async t => {
    const verifyCleanup = failVoiceCleanup(t);
    const uploads: unknown[] = [];
    await assert.rejects(send("vorbis", uploads), /fluxer_voice_unsupported_audio/);
    assert.deepEqual(uploads, []);
    verifyCleanup();
  });

  await t.test("cancellation during media conversion never uploads and cleans up", async () => {
    const abort = new AbortController();
    const reason = new Error("cancel fixture voice");
    const watcher = watch(temp, (_event, file) => {
      if (file?.startsWith("fluxer-voice-")) abort.abort(reason);
    });
    try {
      const uploads: unknown[] = [];
      await assert.rejects(send("ogg", uploads, defaults, abort.signal), reason);
      assert.deepEqual(uploads, []);
    } finally {
      watcher.close();
    }
  });
  assert.ok(!(await readdir(temp)).some(name => name.startsWith("fluxer-voice-")), "all conversion workspaces removed");
});
