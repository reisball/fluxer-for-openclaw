import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { paint, sample } from "./video.mjs";

// Exercise the serialized page callback with deterministic frames, including
// re-encoded stills where media time advances but the actual pixels do not.
function viewer({ scale = 1, frozen, times = [0, 0.6, 1.25], change } = {}) {
  const track = { readyState: "live", enabled: true, muted: false, id: "synthetic" };
  const stream = { getVideoTracks: () => [track], getAudioTracks: () => [] };
  let index = 0, timeout, x;
  const video = {
    srcObject: stream, paused: false, readyState: 4, videoWidth: 1280 * scale, videoHeight: 720 * scale,
    checkVisibility: () => true,
    getBoundingClientRect: () => ({ width: 640, height: 360 }),
    requestVideoFrameCallback(callback) {
      queueMicrotask(() => {
        if (index === times.length) return timeout();
        if (index === 1) change?.({ video, stream, track, players });
        const now = index * 625;
        callback(now, { mediaTime: times[index++] });
      });
      return index;
    },
    cancelVideoFrameCallback() {},
  };
  const players = [video];
  const ctx = {
    drawImage(_source, left) { x = left / scale; },
    getImageData() {
      if (x === 640) return { data: [32, 112, 255] };
      const white = (x < 640) === (frozen || index % 2 === 1);
      return { data: white ? [255, 255, 255] : [0, 0, 0] };
    },
  };
  const document = {
    querySelectorAll: () => players,
    createElement: () => ({ getContext: () => ctx }),
  };
  return {
    evaluate: (fn, color) => runInNewContext(`(${fn})(color)`, {
      color, document, setTimeout(fn) { timeout = fn; }, clearTimeout() {},
    }),
  };
}

test("sample requires sustained moving video on one stable video-only track", async () => {
  const result = await sample(viewer(), "blue");
  assert.deepEqual({ ...result }, { frames: 3, ms: 1250, trackId: "synthetic" });
  assert.equal((await sample(viewer({ scale: 1.5 }), "blue", "1080p")).frames, 3);
  await assert.rejects(sample(viewer(), "blue", "1080p"), /Share video not verified/);
  await assert.rejects(sample(viewer({ scale: 1.5 }), "blue", "720p"), /Share video not verified/);
  await assert.rejects(sample(viewer(), "orange"), /Share video not verified/);
  for (const options of [
    { frozen: true },
    { times: [0, 0.6, 1.19] },
    { times: [0, 0.6, 0.6, 2] },
    { change: ({ video }) => { video.videoWidth = 640; } },
    { change: ({ players, video }) => players.push(video) },
    { change: ({ track }) => { track.muted = true; } },
    { change: ({ stream }) => { stream.getAudioTracks = () => [{}]; } },
    { change: ({ stream, track }) => { stream.getVideoTracks = () => [{ ...track }]; } },
  ]) await assert.rejects(sample(viewer(options), "blue"), /Share video not verified/);
});

test("page errors are not forwarded", async () => {
  const page = { evaluate() { throw new Error("unexpected details"); } };
  await assert.rejects(paint(page, "blue"), { message: "Cannot paint share fixture" });
  await assert.rejects(sample(page, "blue"), { message: "Share video not verified" });
});

test("Chrome decodes both fixture colors without external media", { timeout: 20000 }, async (t) => {
  let chromium;
  try {
    ({ chromium } = await import("playwright-core"));
  } catch (error) {
    if (error.code === "ERR_MODULE_NOT_FOUND") return t.skip("optional playwright-core not installed");
    throw error;
  }
  const executablePath = [chromium.executablePath(), "/usr/bin/google-chrome", "/usr/bin/chromium"].find(existsSync);
  if (!executablePath) return t.skip("optional Chrome not installed");
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  for (const color of ["blue", "orange"]) {
    await paint(page, color);
    const id = await page.evaluate(async () => {
      const { document } = globalThis;
      const video = document.createElement("video");
      video.muted = true;
      video.srcObject = document.querySelector("canvas").captureStream(15);
      document.body.append(video);
      await video.play();
      return video.srcObject.getVideoTracks()[0].id;
    });
    const result = await sample(page, color);
    assert.ok(result.frames >= 3 && result.ms >= 1200);
    assert.equal(result.trackId, id);
    await assert.rejects(sample(page, color === "blue" ? "orange" : "blue"), /Share video not verified/);
    await assert.rejects(paint(page, color), /Cannot paint share fixture/);
    await page.evaluate(() => {
      const video = globalThis.document.querySelector("video");
      video.srcObject.getVideoTracks()[0].stop();
      video.remove();
    });
  }
});
