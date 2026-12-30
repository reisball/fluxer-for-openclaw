import assert from "node:assert/strict";
import { after, test, type TestContext } from "node:test";
import * as rtc from "@livekit/rtc-node";
import sharp from "sharp";
import { browserBridge } from "../src/share-media.ts";

after(async () => { await rtc.dispose(); });

const noop = () => {};
const jpeg = (background: string) =>
  sharp({ create: { width: 80, height: 80, channels: 3, background } }).jpeg().toBuffer();

// Stub only room signalling. Keep the actual sharp conversion, native source,
// local track and LiveKit reader; no server or gateway should be contacted.
async function fixture(t: TestContext, resolution?: "720p" | "1080p") {
  let track: rtc.LocalVideoTrack;
  let options: rtc.TrackPublishOptions;
  const fail = t.mock.fn();
  const unpublishTrack = t.mock.fn(async () => {});
  const connect = t.mock.method(rtc.Room.prototype, "connect", async function (this: rtc.Room) {
    Object.assign(this, { localParticipant: {
      async publishTrack(video: rtc.LocalVideoTrack, params: rtc.TrackPublishOptions) {
        track = video;
        options = params;
        return { sid: "screen" };
      },
      unpublishTrack,
    } });
  });
  const media = await browserBridge(1, "test", undefined, { resolution }).media(fail);
  await media.connect("wss://rtc.invalid", "test");
  const video = await media.publish();
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    await video.close();
  }
  t.after(close);
  return { room: connect.mock.calls[0].this as rtc.Room, track: track!, options: options!, media, video, fail, unpublishTrack, close };
}

for (const resolution of ["720p", undefined] as const) {
test("a local screen track shows changing JPEGs, preserves aspect ratio and repeats a static tab: " + (resolution ?? "default"),
  { timeout: 10000 }, async t => {
    const { track, options, video } = await fixture(t, resolution);
    assert.ok(track instanceof rtc.LocalVideoTrack);
    assert.equal(options.source, rtc.TrackSource.SOURCE_SCREENSHARE);
    assert.equal(options.simulcast, false);
    const reader = new rtc.VideoStream(track).getReader();
    let starting = true;
    t.signal.addEventListener("abort", () => { void reader.cancel(); }, { once: true });
    async function expectFrame(input: Buffer | undefined, color: "red" | "blue") {
      await video.frame(input, noop);
      // LiveKit can enqueue empty black frames before the first capture.
      // Only discard these at startup. Never skip a frame after the first color.
      let { value } = await reader.read();
      while (starting && value && value.frame.data.subarray(0, value.frame.width * value.frame.height).every(v => v === 0)) {
        ({ value } = await reader.read());
      }
      starting = false;
      assert.ok(value);
      const { width, height, data } = value.frame.convert(rtc.VideoBufferType.RGBA);
      assert.deepEqual([width, height], resolution === "720p" ? [1280, 720] : [1920, 1080]);
      // A square page should be centered with black side bars. Allow JPEG and YUV rounding.
      function pixel(x: number) {
        const offset = (width * (height / 2) + x * width / 1280) * 4;
        return data.slice(offset, offset + 3);
      }
      for (const x of [260, 1020]) assert.ok(pixel(x).every(v => v < 20));
      for (const x of [300, 640, 980]) {
        const [r, g, b] = pixel(x);
        assert.ok(g < 30 && (color === "red" ? r > 220 && b < 30 : b > 220 && r < 30),
          `expected ${color} at ${x}, got ${r},${g},${b}`);
      }
    }
    try {
      await expectFrame(await jpeg("red"), "red");
      await expectFrame(undefined, "red");
      await expectFrame(await jpeg("blue"), "blue");
    } finally { await reader.cancel(); }
  });

}

test("missing, corrupt and revoked frames do not reach the native source", async t => {
  const { video } = await fixture(t);
  const capture = t.mock.method(rtc.VideoSource.prototype, "captureFrame");
  await assert.rejects(video.frame(undefined, noop), /Missing first frame/);
  await assert.rejects(video.frame(Buffer.from([0xff, 0xd8, 0xff]), noop));
  await assert.rejects(video.frame(await jpeg("blue"), () => { throw new Error("revoked"); }), /revoked/);
  assert.equal(capture.mock.callCount(), 0);
});

test("only unexpected removal of the active publication signals failure", async t => {
  const { room, fail, close, unpublishTrack } = await fixture(t);
  const removed = (sid: string) => room.emit(rtc.RoomEvent.LocalTrackUnpublished,
    { sid } as rtc.LocalTrackPublication);
  removed("other");
  assert.equal(fail.mock.callCount(), 0);
  removed("screen");
  assert.equal(fail.mock.callCount(), 1);
  await close();
  assert.deepEqual(unpublishTrack.mock.calls.map(c => c.arguments), [["screen", false]]);
  removed("screen");
  assert.equal(fail.mock.callCount(), 1);
});

test("the audience watcher reports current identities and detaches on cleanup", async t => {
  const { media, room } = await fixture(t);
  const snapshots: string[][] = [];
  const participant = { identity: "user_44_pc" } as rtc.RemoteParticipant;
  room.remoteParticipants.set(participant.identity, participant);
  const detach = media.watchParticipants(ids => snapshots.push([...ids]));
  room.remoteParticipants.clear();
  room.emit(rtc.RoomEvent.ParticipantDisconnected, participant);
  room.remoteParticipants.set(participant.identity, participant);
  room.emit(rtc.RoomEvent.ParticipantConnected, participant);
  detach();
  room.emit(rtc.RoomEvent.ParticipantDisconnected, participant);
  room.emit(rtc.RoomEvent.ParticipantConnected, participant);
  assert.deepEqual(snapshots, [["user_44_pc"], [], ["user_44_pc"]]);
});
