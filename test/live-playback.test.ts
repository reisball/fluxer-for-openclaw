import assert from "node:assert/strict";
import test from "node:test";
import { behaviorOverrides } from "../src/behavior.ts";

test("voice output modes resolve to the existing playback and delivery modes", () => {
  for (const [mode, delivery] of [["text", "text"], ["voiceNote", "voice"], ["call", "call"], ["textAndCall", "both"]] as const) {
    const policy = behaviorOverrides({ account: { voiceCall: { output: { mode } } } }, { channelId: "22" });
    assert.equal(policy.liveVoiceOutput, delivery);
  }
});

test("native speech publishes mono PCM, pads the tail and releases only its own track", { timeout: 5000 }, async t => {
  const rtc = await import("@livekit/rtc-node");
  t.after(() => rtc.dispose());
  const { playback } = await import("../src/live-playback.ts");
  const { EventEmitter } = await import("node:events");
  const events: string[] = [];
  let reader;
  const room = Object.assign(new EventEmitter(), { localParticipant: {
    async publishTrack(track, options) {
      assert.equal(options.source, rtc.TrackSource.SOURCE_MICROPHONE);
      reader = new rtc.AudioStream(track, { sampleRate: 24000, numChannels: 1, frameSizeMs: 10 }).getReader();
      return { sid: "speech", async waitForSubscription() {} };
    },
    async unpublishTrack(sid, stop) { events.push(sid); assert.equal(stop, false); await reader.cancel(); },
  } });
  const pcm = Buffer.alloc(482);
  pcm.writeInt16LE(1111, 0);
  pcm.writeInt16LE(-2222, 480);
  const play = playback(room as any, rtc, assert.fail);
  const playing = play(pcm, new AbortController().signal);
  const samples = [];
  while (samples.length < 2) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value.data[0]) samples.push(value.data.slice());
  }
  await playing;
  assert.deepEqual(events, ["speech"]);
  assert.deepEqual(samples.map(data => data[0]), [1111, -2222]);
  assert.deepEqual(samples[1].slice(1), new Int16Array(239));
  assert.equal(room.listenerCount(rtc.RoomEvent.LocalTrackUnpublished), 0);
});

test("revocation drops queued speech and unpublishes before another frame", async () => {
  const { playback } = await import("../src/live-playback.ts");
  const { EventEmitter } = await import("node:events");
  const controller = new AbortController();
  const events: string[] = [];
  const room = Object.assign(new EventEmitter(), { localParticipant: {
    async publishTrack() { return { sid: "speech", async waitForSubscription() {} }; },
    async unpublishTrack(sid) { events.push(sid); },
  } });
  const fake = {
    AudioSource: class {
      clearQueue() { events.push("clear"); }
      async captureFrame() { events.push("frame"); controller.abort(); }
    },
    TrackSource: { SOURCE_MICROPHONE: 2 },
    LocalAudioTrack: { createAudioTrack: () => ({ async close() { events.push("close"); } }) },
    TrackPublishOptions: class {}, AudioFrame: class {}, RoomEvent: { LocalTrackUnpublished: "lost" },
  };
  await assert.rejects(playback(room as any, fake as any, assert.fail)(Buffer.alloc(960), controller.signal), { name: "AbortError" });
  assert.deepEqual(events, ["frame", "clear", "clear", "speech", "close"]);
});

for (const mode of ["subscribe", "cancel", "late event"]) {
  test("speech waits for first subscription: " + mode, async () => {
    const { playback } = await import("../src/live-playback.ts");
    const { EventEmitter } = await import("node:events");
    const gate = Promise.withResolvers<void>();
    const controller = new AbortController();
    const events: string[] = [];
    const room = Object.assign(new EventEmitter(), { localParticipant: {
      async publishTrack() { return { sid: "speech", waitForSubscription: () => gate.promise }; },
      async unpublishTrack(sid) { events.push(sid); },
    } });
    const fake = {
      AudioSource: class {
        clearQueue() {}
        async captureFrame() { events.push("frame"); }
        async waitForPlayout() {}
      },
      TrackSource: { SOURCE_MICROPHONE: 2 },
      LocalAudioTrack: { createAudioTrack: () => ({ async close() { events.push("close"); } }) },
      TrackPublishOptions: class {}, AudioFrame: class {}, RoomEvent: { LocalTrackUnpublished: "lost" },
    };
    const playing = playback(room as any, fake as any, assert.fail)(Buffer.alloc(480), controller.signal);
    await Promise.resolve();
    if (mode === "late event") room.emit("lost", undefined);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, []);
    if (mode === "cancel") {
      controller.abort();
      await assert.rejects(playing, { name: "AbortError" });
      assert.deepEqual(events, ["speech", "close"]);
    } else {
      gate.resolve();
      await playing;
      assert.deepEqual(events, ["frame", "speech", "close"]);
    }
  });
}
