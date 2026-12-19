import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test, { type TestContext } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { interruptionSettings, SpeechDecision, isNewQuestion } from "../src/live-floor.ts";
import { behaviorOverrides } from "../src/behavior.ts";
import { playback } from "../src/live-playback.ts";

const bot = { identity: "user_3_bot" }, a = { identity: "user_1_a" }, b = { identity: "user_2_b" };
function setup(t: TestContext, mode: "pause" | "ignore" | "cancel" = "pause") {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10000 });
  const control = new AbortController();
  const decision = new SpeechDecision();
  const events: number[] = [];
  let unpublishes = 0;
  let hold = true;
  const room = Object.assign(new EventEmitter(), { localParticipant: Object.assign({}, bot, {
    async publishTrack() { return { sid: "speech", async waitForSubscription() {} }; },
    async unpublishTrack() { unpublishes++; },
  }) });
  const speak = (...list: typeof a[]) => room.emit("activeSpeakersChanged", list);
  const rtc = {
    AudioSource: class {
      queuedDuration = 0;
      clearQueue() { this.queuedDuration = 0; }
      async captureFrame(frame) {
        events.push(frame.data[0]);
        if (events.length === 2 && hold) {
          this.queuedDuration = 10;
          speak(a, bot);
        }
      }
      async waitForPlayout() {}
    },
    TrackSource: { SOURCE_MICROPHONE: 2 },
    LocalAudioTrack: { createAudioTrack: () => ({ async close() {} }) },
    TrackPublishOptions: class {}, AudioFrame: class { data; constructor(data) { this.data = data; } },
    RoomEvent: { LocalTrackUnpublished: "lost" },
  };
  const play = playback(room as any, rtc as any, assert.fail);
  const pcm = Buffer.alloc(480 * 4);
  for (let i = 0; i < 4; i++) pcm.writeInt16LE(i + 1, i * 480);
  return { speak, events, decision, control, room, closed: () => unpublishes,
    start(interrupt = true) {
      hold = interrupt;
      const policy = behaviorOverrides({ account: { voiceCall: { output: { interruption: mode } } } }, { channelId: "22" });
      return play(pcm, control.signal, { ...interruptionSettings(policy), decision });
    } };
}

test("output resumption settings inherit independently of the microphone tail", () => {
  const resolved = behaviorOverrides({
    defaults: { voiceCall: { input: { endSilenceMs: 1200 }, output: { resumeTimeoutSeconds: 8 } } },
    account: { voiceCall: { output: { resumeSilenceMs: 700 } } },
  }, { channelId: "22" });
  assert.deepEqual(interruptionSettings(resolved), { mode: "pause", quietMs: 700, timeoutMs: 8000 });
});

test("a speaker already active before playout delays start; all must fall quiet, excluding self", async t => {
  const f = setup(t, "cancel");
  f.speak(a, b);
  const done = f.start(false);
  await tick();
  f.speak(b);
  t.mock.timers.tick(2000);
  await tick();
  assert.deepEqual(f.events, []);
  f.room.emit("participantDisconnected", b);
  t.mock.timers.tick(1499);
  await tick();
  assert.deepEqual(f.events, []);
  f.speak(bot);
  t.mock.timers.tick(1);
  await tick();
  t.mock.timers.tick(60);
  await done;
  assert.deepEqual(f.events, [1, 2, 3, 4]);
});

test("pause rewinds only the queued frame and needs continuous quiet after overlap", async t => {
  const f = setup(t);
  const done = f.start();
  await tick();
  f.speak();
  t.mock.timers.tick(1300);
  f.speak(a, b);
  f.speak(b);
  t.mock.timers.tick(2000);
  await tick();
  f.speak(bot);
  t.mock.timers.tick(1499);
  await tick();
  assert.deepEqual(f.events, [1, 2]);
  t.mock.timers.tick(1);
  await tick();
  t.mock.timers.tick(60);
  await done;
  assert.deepEqual(f.events, [1, 2, 2, 3, 4]);
  assert.equal(f.closed(), 1);
});

for (const mode of ["ignore", "cancel", "pause"] as const) {
  test("interruption policy: " + mode, async t => {
    const f = setup(t, mode);
    const done = f.start();
    await tick();
    if (mode === "pause") {
      t.mock.timers.tick(14999);
      await tick();
      assert.equal(f.closed(), 0);
      t.mock.timers.tick(1);
    }
    if (mode === "ignore") t.mock.timers.tick(60);
    assert.equal(await done, mode === "ignore" ? undefined : false);
    assert.deepEqual(f.events, mode === "ignore" ? [1, 2, 3, 4] : [1, 2]);
    assert.equal(f.closed(), 1);
  });
}

for (const revoke of [true, false]) {
  test("normal playout allows 60 ms to drain unless revoked: revoke=" + revoke, async t => {
    const f = setup(t);
    const done = f.start(false);
    await tick();
    assert.deepEqual(f.events, [1, 2, 3, 4]);
    t.mock.timers.tick(59);
    await tick();
    assert.equal(f.closed(), 0);
    if (revoke) {
      f.control.abort();
      await assert.rejects(done, error => error === f.control.signal.reason);
    } else {
      t.mock.timers.tick(1);
      await tick();
      assert.equal(f.closed(), 1);
      await done;
    }
    assert.equal(f.closed(), 1);
  });
}

test("revoking consent while paused wins over resume", async t => {
  const f = setup(t);
  const done = f.start();
  await tick();
  f.control.abort();
  f.speak();
  await assert.rejects(done, { name: "AbortError" });
  assert.equal(f.closed(), 1);
  assert.deepEqual(f.events, [1, 2]);
});

for (const question of [true, false]) {
  test("wait for a pending transcript before resuming; question=" + question, async t => {
    const f = setup(t);
    const done = f.start();
    await tick();
    const stt = Promise.withResolvers<string>();
    f.decision.inspect(stt.promise);
    f.speak();
    t.mock.timers.tick(2000);
    await tick();
    assert.deepEqual(f.events, [1, 2]);
    stt.resolve(question ? "Kannst du das erklären" : "Ach so.");
    await tick();
    if (!question) t.mock.timers.tick(60);
    assert.equal(await done, question ? false : undefined);
    assert.equal(f.events.length, question ? 2 : 5);
  });
}

test("common question starts or question punctuation, not a short acknowledgment", () => {
  for (const text of ["Wieso denn", "Saturday, geht das?", "Why is that", "Noch mal？"]) assert.ok(isNewQuestion(text));
  for (const text of ["Ja", "Okay.", "Stimmt!", "Whatever"]) assert.ok(!isNewQuestion(text));
});
