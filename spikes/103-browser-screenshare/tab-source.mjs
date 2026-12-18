import sharp from "sharp";
import { VideoBufferType, VideoFrame } from "@livekit/rtc-node";
import { publishVideo } from "./share.mjs";

const width = 1280, height = 720;

// One latest JPEG and one decoded frame; no queue of repaints or recording.
// A zero length is a normal target close. Broken pipes are not a successful stop.
export async function tabSource(input, signal) {
  const first = Promise.withResolvers();
  let pending = Buffer.alloc(0), latest, frame, closed = false, failed = false;
  function fail() {
    failed = true;
    first.reject(new Error("source lost"));
  }
  input.on("error", fail);
  input.on("end", () => { if (!closed) fail(); });
  input.on("close", () => { if (!closed) fail(); });
  input.on("data", chunk => {
    if (closed || failed) return;
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 4) {
      const length = pending.readUInt32BE();
      if (length === 0) {
        closed = true;
        first.reject(new Error("closed before first frame"));
        latest = frame = undefined;
        return;
      }
      if (length > 2000000) return fail();
      if (pending.length < length + 4) return;
      if (length < 2 || pending.readUInt16BE(4) !== 0xffd8) return fail();
      first.resolve();
      latest = pending.subarray(4, length + 4);
      pending = pending.subarray(length + 4);
    }
  });
  const timer = setTimeout(fail, 12000);
  signal.addEventListener("abort", fail, { once: true });
  try {
    signal.throwIfAborted();
    await first.promise;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", fail);
  }
  return async function publishTab(room) {
    if (failed || closed) throw new Error("source unavailable");
    const video = await publishVideo(room, false, width, height);
    return {
      close: video.close,
      async frame(_index, signal) {
        if (failed) throw new Error("source lost");
        if (closed) return false;
        if (latest) {
          const jpeg = latest;
          latest = undefined;
          const rgba = await sharp(jpeg, { limitInputPixels: 4000000 })
            .resize(width, height, { fit: "contain" }).toColourspace("srgb").ensureAlpha().raw().toBuffer();
          frame = new VideoFrame(new Uint8Array(rgba), width, height, VideoBufferType.RGBA);
        }
        signal.throwIfAborted();
        if (failed) throw new Error("source lost");
        if (closed) return false;
        // Repeat static frames so subscribers arriving after the repaint can see them.
        if (frame) video.capture(frame);
      },
    };
  };
}
