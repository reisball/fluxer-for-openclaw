import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectVoiceWav, voiceLimitsFromDiscovery } from "../src/outbound-voice.ts";
import { nativeWav } from "./fixtures/voice.ts";

const defaults = voiceLimitsFromDiscovery(undefined);

test("measures PCM frames and computes a real normalized waveform", () => {
  const bytes = nativeWav();
  for (let i = 4000; i < 8000; i++) bytes.writeInt16LE(i < 4800 ? -8192 : -32768, 44 + i * 2);
  const { duration, waveform } = inspectVoiceWav(bytes, defaults);
  assert.equal(duration, 1);
  assert.deepEqual([...Buffer.from(waveform, "base64")], [0, 0, 0, 0, 0, 128, 255, 255, 255, 255]);
  const half = bytes.subarray(0, 44 + 8000);
  half.writeUInt32LE(half.length - 8, 4);
  half.writeUInt32LE(8000, 40);
  assert.equal(inspectVoiceWav(half, defaults).duration, 1);
});

test("rejects malformed WAV, unsupported codecs and advertised/protocol limits", () => {
  const valid = nativeWav();
  for (const bytes of [Buffer.from("ID3"), valid.subarray(0, -1), Buffer.concat([valid, Buffer.alloc(1)])]) {
    assert.throws(() => inspectVoiceWav(bytes, defaults), /requires_pcm16_wav/);
  }
  const compressed = Buffer.from(valid);
  compressed.writeUInt16LE(6, 20);
  assert.throws(() => inspectVoiceWav(compressed, defaults), /requires_pcm16_wav/);
  const discovery = { limits: { version: 2, rules: [
    { overrides: { max_attachment_file_size: valid.length + 1, max_bot_attachment_file_size: valid.length - 1 } },
    { overrides: { max_voice_message_duration: 0, max_attachment_file_size: -1 } },
  ] } };
  const limits = voiceLimitsFromDiscovery(discovery);
  assert.deepEqual(limits, { maxBytes: valid.length - 1, maxSeconds: 0 });
  assert.throws(() => inspectVoiceWav(valid, limits), /size_exceeded/);
  assert.throws(() => inspectVoiceWav(valid, { ...limits, maxBytes: valid.length }), /duration_exceeded/);
});
