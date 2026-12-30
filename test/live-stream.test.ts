import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { streaming } from "../src/live-stream.ts";
import { createCall, type Bridge } from "../src/share-call.ts";

let sdk = false;
try { import.meta.resolve("openclaw/plugin-sdk/realtime-voice-audio-queue"); sdk = true; } catch { /* optional peer */ }

function frames(...values: number[]) {
  const pcm = Buffer.alloc(values.length * 480);
  values.forEach((value, i) => pcm.writeInt16LE(value, i * 480));
  return pcm;
}

test("continuous PCM uses one native 24 kHz mono track until revocation", { skip: !sdk, timeout: 5000 }, async t => {
  const rtc = await import("@livekit/rtc-node");
  const consent = new AbortController();
  t.after(() => rtc.dispose());
  t.after(() => consent.abort());
  let reader;
  const events: string[] = [];
  const room = Object.assign(new EventEmitter(), { localParticipant: {
    async publishTrack(track, options) {
      assert.equal(options.source, rtc.TrackSource.SOURCE_MICROPHONE);
      reader = new rtc.AudioStream(track, { sampleRate: 24000, numChannels: 1, frameSizeMs: 10 }).getReader();
      events.push("publish");
      return { sid: "speech", async waitForSubscription() { events.push("ready"); } };
    },
    async unpublishTrack(sid, stop) { events.push(sid); assert.equal(stop, false); await reader.cancel(); },
  } });
  const output = await streaming(room as any, rtc, assert.fail)(consent.signal, assert.fail);
  for (const value of [1111, -2222]) {
    output.write(frames(value));
    let frame;
    do { frame = (await reader.read()).value; } while (!frame.data[0]);
    assert.equal(frame.data[0], value);
  }
  consent.abort();
  await setImmediate();
  assert.deepEqual(events, ["publish", "ready", "speech"]);
  assert.equal(room.listenerCount(rtc.RoomEvent.LocalTrackUnpublished), 0);
});

function fixture() {
  const consent = new AbortController();
  const events: (string | number)[] = [];
  const gate = Promise.withResolvers<void>();
  const publishing = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const room = Object.assign(new EventEmitter(), { localParticipant: {
    async publishTrack() {
      started.resolve();
      await publishing.promise;
      return { sid: "speech", async waitForSubscription() {} };
    },
    async unpublishTrack(sid) { events.push(sid); },
  } });
  const rtc = {
    AudioSource: class {
      clearQueue() { events.push("clear"); }
      async captureFrame({ data }) { events.push(data[0]); await gate.promise; }
    },
    AudioFrame: class { constructor(data) { this.data = data; } },
    LocalAudioTrack: { createAudioTrack: () => ({ async close() { events.push("close"); } }) },
    TrackSource: { SOURCE_MICROPHONE: 2 }, TrackPublishOptions: class {}, RoomEvent: { LocalTrackUnpublished: "lost" },
  };
  let valid = true;
  const open = streaming(room as any, rtc as any, assert.fail, () => { if (!valid) throw new Error("revoked"); });
  const pending = open(consent.signal, () => events.push("failed"));
  return { consent, events, gate, room, pending, publishing, started, revoke: () => { valid = false; } };
}

test("clear interrupts an in-flight chunk and its backlog before feeding new speech", { skip: !sdk }, async () => {
  const f = fixture();
  f.publishing.resolve();
  const output = await f.pending;
  output.write(frames(1, 2));
  output.write(frames(3));
  output.clear();
  const next = frames(4, 5);
  output.write(next);
  next.fill(0);
  assert.deepEqual(f.events, [1, "clear"]);
  f.gate.resolve();
  await setImmediate();
  assert.deepEqual(f.events, [1, "clear", "clear", 4, 5]);
  f.consent.abort();
  await setImmediate();
  assert.deepEqual(f.events.slice(-3), ["clear", "speech", "close"]);
});

for (const reason of ["abort", "revocation", "overflow", "lost", "capture"]) {
  test("no stale capture or duplicate failure after " + reason, { skip: !sdk }, async () => {
    const f = fixture();
    f.publishing.resolve();
    const output = await f.pending;
    f.room.emit("lost", { sid: "other" });
    output.write(frames(1, 2));
    output.write(frames(3));
    if (reason === "abort") f.consent.abort();
    if (reason === "revocation") f.revoke();
    if (reason === "overflow") output.write(Buffer.alloc(2 * 1024 * 1024));
    if (reason === "lost") f.room.emit("lost", { sid: "speech" });
    if (reason === "capture") f.gate.reject(new Error("capture failed"));
    else f.gate.resolve();
    await setImmediate();
    output.write(frames(4));
    output.clear();
    f.consent.abort();
    assert.deepEqual(f.events, [1, "clear", ...(reason === "abort" ? [] : ["failed"]), "speech", "close"]);
    assert.equal(f.room.listenerCount("lost"), 0);
  });
}

test("late publication is released without playing after abort", { skip: !sdk }, async () => {
  const f = fixture();
  await f.started.promise;
  f.consent.abort();
  await assert.rejects(f.pending, { name: "AbortError" });
  f.publishing.resolve();
  await setImmediate();
  assert.deepEqual(f.events, ["clear", "speech", "close"]);
});

const noop = () => {};
function connection(t: TestContext, liveSpeakerId?: string, video = { fault: "", lost: noop }, firstCapture?: Bridge["capture"]) {
  const states: boolean[][] = [];
  const wire = new EventEmitter();
  function dispatch(type: string, data: object) {
    wire.emit("dispatch", { shardId: 0, payload: { op: 0, t: type, d: { guild_id: "11", channel_id: "22",
      user_id: "99", self_mute: true, connection_id: "conn", ...data } } });
  }
  const shard = {
    session: "one",
    send({ d }) {
      if (!d.connection_id) return dispatch("VOICE_SERVER_UPDATE", { endpoint: "wss://rtc.invalid", token: "fixture" });
      states.push([d.self_mute, d.self_stream]);
      dispatch("VOICE_STATE_UPDATE", d);
    },
  };
  const publish = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const gateway = Object.assign(wire, { getShard: () => shard, getShardCount: () => 1 });
  let active: AbortSignal;
  const call = createCall(gateway as any, "99", { guildId: "11", channelId: "22", agentId: "demo",
    mediaOrigin: "wss://rtc.invalid", screenShare: true, liveSpeakerId }, new AbortController().signal, {
    async capture(signal, guard, lost, url) {
      if (firstCapture) {
        const capture = firstCapture;
        firstCapture = undefined;
        return capture(signal, guard, lost, url);
      }
      video.lost = lost;
      if (video.fault === "capture") { lost(); throw new Error("capture denied"); }
      return { targetId: "tab", close: noop, take: () => undefined };
    },
    async media() {
      return {
        async connect() { dispatch("VOICE_STATE_UPDATE", { self_stream: false }); },
        async stream(signal) { active = signal; return { write: noop, clear: noop }; },
        async play() {},
        watchParticipants: () => noop,
        async disconnect() {},
        async publish() {
          publish.resolve();
          await finish.promise;
          if (video.fault === "publish") throw new Error("publication failed");
          return {
            async frame() { if (video.fault === "frame") throw new Error("bad frame"); },
            async close() { if (video.fault === "cleanup") throw new Error("unconfirmed"); },
          };
        },
      };
    },
  }, () => { if (video.fault === "revoked") throw new Error("revoked"); }, noop, 1000, { stopShareWhenAlone: false });
  t.after(() => call.leave());
  return { call, states, publish, finish, active: () => active };
}

test("stream needs mic opt-in and a live call; leaving revokes playback", async t => {
  assert.equal(connection(t).call.stream, undefined);
  assert.equal(connection(t, "99").call.stream, undefined);
  const f = connection(t, "44");
  const consent = new AbortController();
  await assert.rejects(f.call.stream!(consent.signal, assert.fail));
  await f.call.run("join", noop);
  await assert.rejects(f.call.stream!(AbortSignal.abort(), assert.fail));
  await f.call.stream!(consent.signal, assert.fail);
  await assert.rejects(f.call.stream!(consent.signal, assert.fail));
  await assert.rejects(f.call.play(frames(1), consent.signal));
  assert.deepEqual(f.states, [[false, false]]);
  await f.call.leave();
  assert.ok(f.active().aborted);
});

for (const reason of ["cancel", "leave", "revoked"]) {
  test("cancel initial page load during live audio: " + reason, async t => {
    const loading = Promise.withResolvers<AbortSignal>();
    const late = Promise.withResolvers<void>();
    const video = { fault: "", lost: noop };
    let closed = 0;
    const f = connection(t, "44", video, async (signal, _check, _lost, url) => {
      assert.equal(url, "https://example.org/");
      loading.resolve(signal);
      await late.promise;
      return { targetId: "old", close: () => { closed++; }, take: () => undefined };
    });
    await f.call.run("join", noop);
    await f.call.stream!(new AbortController().signal, assert.fail);
    const audio = f.active();
    const turn = new AbortController();
    const start = f.call.run("start", noop, turn.signal, "https://example.org/");
    const capture = await loading.promise;
    if (reason === "revoked") video.fault = "revoked";
    if (reason === "leave") void f.call.leave();
    turn.abort();
    await assert.rejects(start);
    assert.ok(capture.aborted);
    assert.equal(audio.aborted, reason !== "cancel");
    if (reason === "cancel") {
      assert.equal(f.call.status().phase, "joined");
      assert.deepEqual(f.states, [[false, false]]);
      f.finish.resolve();
      await f.call.run("start", noop);
    }
    late.resolve();
    await setImmediate();
    assert.equal(closed, 1);
    if (reason === "cancel") {
      assert.deepEqual(f.call.status(), { phase: "sharing", targetId: "tab" });
      assert.deepEqual(f.states, [[false, false], [false, true]]);
      assert.equal(audio.aborted, false);
    } else assert.equal(f.call.signal.aborted, true);
  });
}

test("consent revocation during screen publication stops audio now and remutes after the video ACK", async t => {
  const f = connection(t, "44");
  const consent = new AbortController();
  await f.call.run("join", noop);
  await f.call.stream!(consent.signal, assert.fail);
  const sharing = f.call.run("start", noop);
  await f.publish.promise;
  consent.abort();
  assert.ok(f.active().aborted);
  assert.deepEqual(f.states, [[false, false]]);
  f.finish.resolve();
  await sharing;
  assert.deepEqual(f.states, [[false, false], [false, true], [true, true]]);
  assert.equal(f.call.status().phase, "sharing");
});

test("thirty seconds of small deltas can arrive ahead of playback without revoking consent", { skip: !sdk }, async () => {
  const f = fixture();
  f.publishing.resolve();
  const out = await f.pending;
  for (let i = 0; i < 750; i++) out.write(frames(i, i, i, i));
  f.gate.resolve();
  await setImmediate();
  f.consent.abort();
  assert.equal(f.events.includes("failed"), false);
  assert.equal(f.events.filter(value => typeof value === "number").length, 3000);
});

for (const fault of ["capture", "publish", "frame", "lost", "revoked", "cleanup"]) {
  test("video fault during an established audio call: " + fault, async t => {
    const video = { fault: "", lost: noop };
    const f = connection(t, "44", video);
    await f.call.run("join", noop);
    await f.call.stream!(new AbortController().signal, assert.fail);
    const audio = f.active();
    f.finish.resolve();
    if (["capture", "publish", "frame"].includes(fault)) {
      video.fault = fault;
      await assert.rejects(f.call.run("start", noop), /voice call remains connected/i);
    } else {
      await f.call.run("start", noop);
      video.fault = fault;
      video.lost();
      await setImmediate();
    }
    if (fault === "revoked" || fault === "cleanup") {
      assert.equal(audio.aborted, true);
      return;
    }
    assert.equal(f.call.status().phase, "joined");
    assert.equal(f.call.status().targetId, undefined);
    assert.equal(audio.aborted, false);
    assert.deepEqual(f.states.at(-1), [false, false]);
    const stale = video.lost;
    video.fault = "";
    await f.call.run("start", noop);
    stale();
    await setImmediate();
    assert.equal(f.call.status().phase, "sharing");
    assert.equal(audio.aborted, false);
  });
}
