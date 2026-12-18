import test, { after } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import sharp from "sharp";
import { dispose } from "@livekit/rtc-node";
import { capture, parseFrame } from "./capture.mjs";
import { tabSource } from "./tab-source.mjs";

after(() => dispose());

const signal = new AbortController().signal;
const jpeg = await sharp({ create: { width: 32, height: 24, channels: 3, background: "blue" } }).jpeg().toBuffer();
function native(url = "https://example.com/", image = jpeg) {
  const header = Buffer.from(JSON.stringify({ url, title: "never sent", cssWidth: 32 }));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(header.length);
  return Buffer.concat([size, header, image]);
}

test("strip metadata; accept the two fixture pages, not other tabs or malformed frames", () => {
  for (const url of ["https://example.com/", "https://example.org/"]) {
    const packet = parseFrame(native(url));
    assert.equal(packet.readUInt32BE(), jpeg.length);
    assert.deepEqual(packet.subarray(4), jpeg);
  }
  assert.throws(() => parseFrame(native("https://example.com/login")));
  assert.throws(() => parseFrame(native("https://other.invalid/")));
  assert.throws(() => parseFrame(native(undefined, Buffer.from("123"))));
  assert.throws(() => parseFrame(Buffer.alloc(6, 255)));
});

test("no fallback to an active or different tab", async () => {
  class Client {
    constructor(opts) { this.opts = opts; }
    start() { this.opts.onHelloOk(); }
    async request() { return { targetId: "B".repeat(32), url: "https://example.com/" }; }
    stop() {}
  }
  await assert.rejects(capture(Client, ""), /expected exact/);
  await assert.rejects(capture(Client, "A".repeat(32)), /capture failed/);
});

function room() {
  const actions = [];
  return { actions, localParticipant: {
    publishTrack: async () => { actions.push("publish"); return { sid: "tab" }; },
    unpublishTrack: async sid => actions.push("remove:" + sid),
  } };
}

test("split packet, static repaint, coalesced updates and explicit tab closure", async () => {
  const input = new PassThrough();
  const ready = tabSource(input, signal);
  const packet = parseFrame(native());
  input.write(packet.subarray(0, 3));
  input.write(packet.subarray(3));
  const target = room();
  const video = await (await ready)(target);
  try {
    await video.frame(0, signal);
    await video.frame(1, signal);
    input.write(Buffer.concat([packet, packet]));
    const processing = video.frame(2, signal);
    input.end(Buffer.alloc(4));
    assert.equal(await processing, false);
    assert.equal(await video.frame(3, signal), false);
  } finally { await video.close(); }
  assert.deepEqual(target.actions, ["publish", "remove:tab"]);
});

test("reject empty, oversized and truncated input before publishing", async () => {
  for (const packet of [Buffer.alloc(4), Buffer.alloc(4, 255), Buffer.alloc(2)]) {
    const input = new PassThrough();
    const ready = tabSource(input, signal);
    input.end(packet);
    await assert.rejects(ready);
  }
});

test("broken input never reports a normal tab close", async () => {
  const input = new PassThrough();
  const ready = tabSource(input, signal);
  input.write(parseFrame(native()));
  const video = await (await ready)(room());
  try {
    input.destroy(new Error("private detail"));
    await new Promise(resolve => setImmediate(resolve));
    await assert.rejects(video.frame(1, signal), /source lost/);
  } finally { await video.close(); }
});
