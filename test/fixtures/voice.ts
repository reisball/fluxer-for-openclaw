import assert from "node:assert/strict";
import type { RmOptions } from "node:fs";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { basename } from "node:path";
import type { TestContext } from "node:test";

export function failVoiceCleanup(t: TestContext) {
  const remove = fs.rm;
  const attempts: RmOptions[] = [];
  const mock = t.mock.method(fs, "rm", async (dir: string, options: RmOptions) => {
    // Remove the real fixture first so even failing tests leave no audio behind.
    await remove(dir, options);
    if (typeof dir === "string" && /^fluxer(-for-openclaw)?-voice-/.test(basename(dir))) {
      attempts.push(options);
      throw new Error("could not remove /private/audio/fixture");
    }
  });
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
  });
  const warning = t.mock.method(process, "emitWarning", () => {});
  return () => {
    assert.deepEqual(attempts, [{ recursive: true, force: true, maxRetries: 3 }]);
    assert.deepEqual(warning.mock.calls.map(call => call.arguments), [
      ["Could not remove Fluxer voice temporary directory", { code: "FLUXER_VOICE_CLEANUP_FAILED" }],
    ]);
  };
}

export function nativeWav(seconds = 1) {
  const bytes = Buffer.alloc(44 + 8000 * 2 * seconds);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  return bytes;
}

export function nativeToneWav() {
  const bytes = nativeWav();
  for (let i = 0; i < 8000; i++) bytes.writeInt16LE(Math.round(10000 * Math.sin(i * Math.PI / 10)), 44 + i * 2);
  return bytes;
}

export function mp4SoundContainer(handler = "soun") {
  const box = (type: string, ...parts: Buffer[]) => {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(8 + parts.reduce((size, part) => size + part.length, 0));
    header.write(type, 4);
    return Buffer.concat([header, ...parts]);
  };
  const handlerBytes = Buffer.alloc(24);
  handlerBytes.write(handler, 8);
  return Buffer.concat([
    box("ftyp", Buffer.from("M4A\0\0\0\0\0")), box("mdat", Buffer.alloc(8)),
    box("moov", box("trak", box("mdia", box("hdlr", handlerBytes)))),
  ]);
}
