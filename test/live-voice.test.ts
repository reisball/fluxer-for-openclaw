import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { microphone, segmentSpeech, type Clip } from "../src/live-voice.ts";
import { liveTurns, SpeechDecision } from "../src/live-floor.ts";
import { liveIngress } from "../src/live-ingress.ts";
import type { FluxerMessage } from "../src/transport.ts";
import { resolveAccount } from "../src/channel.ts";

const frame = (value: number) => new Int16Array(480).fill(value);
test("500ms pre-roll, bridged pauses, post-roll and sample-exact 48k mono WAV", t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10000 });
  const clips: Clip[] = [];
  const ctrl = new AbortController();
  const speech = segmentSpeech(c => clips.push(c), ctrl.signal);
  for (let i = 0; i < 80; i++) { t.mock.timers.tick(10); speech.frame(frame(i)); }
  speech.speaking(true);
  speech.frame(frame(-300));
  speech.speaking(false);
  t.mock.timers.tick(1200);
  speech.speaking(true);
  speech.frame(frame(123));
  speech.speaking(false);
  speech.frame(frame(999));
  t.mock.timers.tick(1499);
  assert.equal(clips.length, 0);
  t.mock.timers.tick(1);
  assert.equal(clips.length, 1);
  const { bytes, startedAt, durationMs } = clips[0];
  assert.equal(startedAt, 10300);
  assert.equal(durationMs, 530);
  assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
  assert.equal(bytes.readUInt32LE(24), 48000);
  assert.equal(bytes.readUInt16LE(22), 1);
  assert.equal(bytes.readUInt32LE(40), 53 * 960);
  assert.equal(bytes.readInt16LE(44), 30);
  assert.equal(bytes.readInt16LE(44 + 50 * 960), -300);
  assert.equal(bytes.readInt16LE(bytes.length - 2), 999);
  speech.speaking(true);
  speech.frame(frame(10));
  speech.speaking(false);
  ctrl.abort();
  t.mock.timers.tick(2000);
  assert.equal(clips.length, 1);
});

function fixture() {
  const subs: string[] = [];
  const pub = (sid: string, source = 2) => ({
    sid, source, kind: 1, setSubscribed: (on: boolean) => subs.push(sid + ":" + on),
  });
  const person = (identity: string) => ({ identity, trackPublications: new Map([
    ["mic", pub(identity)], ["screen", pub("screen", 4)],
  ]) });
  const p = person("user_33_foo_1"), other = person("user_333_a"), bot = person("user_44_b");
  const room = Object.assign(new EventEmitter(), { remoteParticipants: new Map([p, other, bot].map(v => [v.identity, v])) });
  let push: (n: number) => void = () => assert.fail();
  const rtc = {
    TrackSource: { SOURCE_MICROPHONE: 2 }, TrackKind: { KIND_AUDIO: 1 },
    AudioStream: class extends ReadableStream {
      constructor(track: string, options: object) {
        assert.equal(track, "right");
        assert.deepEqual(options, { sampleRate: 48000, numChannels: 1, frameSizeMs: 10 });
        super({ start(c) { push = n => c.enqueue({ sampleRate: 48000, channels: 1, data: frame(n) }); } });
      }
    },
  };
  return { room, p, other, person, subs, push: (n: number) => push(n), listen: microphone(room as any, rtc as any) };
}
test("existing and newly published mics use full identity, ignore other speakers, revoke on departure", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const late of [false, true]) {
    const { room, p, other, subs, push, listen } = fixture();
    const ctrl = new AbortController();
    const clips: Clip[] = [];
    const mic = p.trackPublications.get("mic");
    if (late) p.trackPublications.delete("mic");
    listen("33", ctrl.signal, c => clips.push(c), () => ctrl.abort());
    if (late) {
      assert.equal(subs.length, 0);
      room.emit("trackPublished", mic, p);
    }
    assert.deepEqual(subs, ["user_33_foo_1:true"]);
    room.emit("trackSubscribed", "wrong", other.trackPublications.get("mic"), other);
    room.emit("trackSubscribed", "right", mic, p);
    room.emit("activeSpeakersChanged", [other]);
    push(40);
    await tick();
    room.emit("activeSpeakersChanged", []);
    t.mock.timers.tick(400);
    assert.equal(clips.length, 0);
    room.emit("activeSpeakersChanged", [p, other]);
    push(41);
    await tick();
    room.emit("activeSpeakersChanged", [other]);
    t.mock.timers.tick(1500);
    assert.equal(clips.length, 1);
    assert.equal(clips[0].bytes.readInt16LE(clips[0].bytes.length - 2), 41);
    room.emit("participantDisconnected", p);
    assert.equal(ctrl.signal.aborted, true);
    assert.deepEqual(subs, ["user_33_foo_1:true", "user_33_foo_1:false"]);
    assert.deepEqual(room.eventNames(), []);
  }
});
test("no subscription on missing or ambiguous identity", () => {
  const { room, person, subs, listen } = fixture();
  room.remoteParticipants.set("user_33_b", person("user_33_b"));
  for (const id of ["33", "123"]) assert.throws(() => listen(id, new AbortController().signal, assert.fail, assert.fail));
  assert.deepEqual(subs, []);
});

const voiceCall = {
  enabled: true, agentId: "demo", communityId: "11", channelId: "22", mediaOrigin: "wss://rtc.invalid",
  microphone: { enabled: true, allowFrom: ["33"] },
};
function liveAccount(overrides: object = {}) {
  return resolveAccount({ channels: { "fluxer-for-openclaw": { accounts: { demo: {
    enabled: true, origin: "https://fluxer.example", token: "fixture",
    access: { communityIds: ["11"], channelIds: ["22"] }, voiceCall, ...overrides,
  } } } } }, {}, "demo");
}

test("consent requires a direct mention from the configured human in this room and can be revoked", () => {
  const account = liveAccount({ voiceCall: undefined });
  const ctrl = new AbortController();
  const inputs: FluxerMessage[] = [];
  let sink: (c: Clip) => void = assert.fail;
  const call = { signal: ctrl.signal, listen: (id: string, _: AbortSignal, emit: typeof sink) => {
    assert.equal(id, "33"); sink = emit;
  } };
  const notices: string[] = [];
  const bot = { signal: ctrl.signal, botId: "44", send: async (_room: string, text: string) => {
    notices.push(text);
    return "500";
  } } as any;
  const build = () => liveIngress(bot, account, () => account, () => call, m => inputs.push(m), assert.fail);
  assert.equal(build(), undefined);
  for (const microphone of [undefined, { allowFrom: ["33"] }, { enabled: false, allowFrom: ["33"] },
    { enabled: true }, { enabled: true, allowFrom: [] }, { enabled: true, allowFrom: ["33", "34"] },
    { enabled: true, allowFrom: ["*"] }]) {
    account.voiceCall = { ...voiceCall, screenShare: { enabled: true }, microphone };
    assert.equal(build(), undefined);
  }
  account.voiceCall = voiceCall;
  const receive = build()!;
  const msg: FluxerMessage = { id: "80", guildId: "11", channelId: "22", senderId: "33", senderIsBot: false,
    text: "<@44> /listen", mentionedIds: ["44"] };
  try {
    for (const patch of [{ channelId: "23" }, { guildId: "10" }, { senderId: "34" }, { senderIsBot: true },
      { text: "/listen" }, { mentionedIds: [] }, { text: "<@44> /listen 55" }]) assert.equal(receive({ ...msg, ...patch }), false);
    assert.equal(sink, assert.fail);
    assert.equal(receive(msg), true);
    assert.deepEqual(notices, ["🎙️ Live microphone enabled in <#22>."]);
    const clip = { bytes: Buffer.from("audio"), startedAt: 1, durationMs: 10 };
    sink(clip);
    sink(clip);
    assert.equal(inputs[0].senderId, "33");
    assert.equal(inputs[0].channelId, "22");
    assert.notEqual(inputs[0].id, inputs[1].id);
    assert.equal(inputs[0].voiceMessage?.live?.take(), clip.bytes);
    assert.equal(inputs[0].voiceMessage?.live?.take(), undefined);
    receive({ ...msg, id: "81", text: "<@44> /unlisten" });
    assert.equal(inputs[1].voiceMessage?.live?.take(), undefined);
    assert.equal(inputs[1].voiceMessage?.live?.signal.aborted, true);
    receive(msg);
    sink(clip);
    assert.equal(inputs.length, 2);
  } finally { ctrl.abort(); }
});

test("grant changes revoke pending audio and require renewed personal consent", () => {
  for (const patch of [
    { voiceCall: { ...voiceCall, enabled: false } },
    { voiceCall: { ...voiceCall, agentId: "other" } },
    { voiceCall: { ...voiceCall, microphone: { enabled: false, allowFrom: ["33"] } } },
    { voiceCall: { ...voiceCall, microphone: { enabled: true, allowFrom: ["34"] } } },
    { access: { communityIds: [] } }, { access: { channelIds: [] } }, { access: { channelAllowFrom: { "22": [] } } },
  ]) {
    const account = liveAccount();
    let active = account;
    const ctrl = new AbortController();
    const inputs: FluxerMessage[] = [];
    let emit: (clip: Clip) => void = assert.fail;
    const call = { signal: ctrl.signal, listen(_id, _signal, sink) { emit = sink; } };
    const bot = { signal: ctrl.signal, botId: "44", send: async () => "100" } as any;
    const receive = liveIngress(bot, account, () => active, () => call, msg => inputs.push(msg), assert.fail)!;
    const msg = { guildId: "11", channelId: "22", senderId: "33", senderIsBot: false, mentionedIds: ["44"], text: "<@44> /listen" };
    const clip = { bytes: Buffer.from("audio"), startedAt: 1, durationMs: 10 };
    try {
      receive({ ...msg, id: "80" });
      emit(clip);
      const live = inputs[0].voiceMessage!.live!;
      active = liveAccount(patch);
      assert.equal(live.take(), undefined);
      assert.equal(live.signal.aborted, true);
      receive({ ...msg, id: "81" });
      active = account;
      emit(clip);
      assert.equal(inputs.length, 1);
      receive({ ...msg, id: "82" });
      emit(clip);
      assert.equal(inputs.length, 2);
    } finally { ctrl.abort(); }
  }
});

test("recheck microphone permission before handing queued audio to transcription lookahead", async () => {
  const account = liveAccount();
  let active = account;
  const ctrl = new AbortController();
  const inputs: FluxerMessage[] = [];
  let emit: (clip: Clip) => void = assert.fail;
  const call = { signal: ctrl.signal, listen(_id, _signal, sink) { emit = sink; } };
  const bot = { signal: ctrl.signal, botId: "44", send: async () => "100" } as any;
  const receive = liveIngress(bot, account, () => active, () => call, msg => inputs.push(msg), assert.fail)!;
  try {
    receive({ id: "80", guildId: "11", channelId: "22", senderId: "33", senderIsBot: false,
      mentionedIds: ["44"], text: "<@44> /listen" });
    emit({ bytes: Buffer.from("audio"), startedAt: 1, durationMs: 10 });
    const live = inputs[0].voiceMessage!.live!;
    const tracked: Promise<unknown>[] = [];
    live.admitted!(read => tracked.push(read));
    let reads = 0;
    live.watch!({ agentId: "demo", sessionKey: "session" }, async () => {
      reads++;
      return "private";
    }, ctrl.signal, new SpeechDecision());
    active = liveAccount({ voiceCall: { ...voiceCall, microphone: undefined } });
    assert.equal(tracked.length, 1);
    await Promise.all(tracked);
    assert.equal(reads, 0);
    assert.equal(live.signal.aborted, true);
  } finally { ctrl.abort(); }
});

test("native LiveKit reader preserves 10ms mono PCM from a local audio source", { timeout: 5000 }, async () => {
  const rtc = await import("@livekit/rtc-node");
  const source = new rtc.AudioSource(48000, 1);
  const track = rtc.LocalAudioTrack.createAudioTrack("fixture", source);
  const reader = new rtc.AudioStream(track, { sampleRate: 48000, numChannels: 1, frameSizeMs: 10 }).getReader();
  try {
    // Feed the fixture in one capture: eight separate async writes can
    // underrun the real-time source when the test worker is descheduled.
    const input = new Int16Array(8 * 480);
    for (let i = 0; i < 8; i++) input.set(frame(1234 + i), i * 480);
    await source.captureFrame(new rtc.AudioFrame(input, 48000, 1, input.length));
    // The local source clocks silence between reader creation and first capture.
    for (let received = 0, count = 0; received < 8; count++) {
      assert.ok(count < 108, "missing PCM sequence");
      const { value } = await reader.read();
      assert.equal(value?.channels, 1);
      assert.equal(value?.sampleRate, 48000);
      assert.equal(value?.data.length, 480);
      if (!received && value.data.every(sample => sample === 0)) continue;
      assert.deepEqual(value.data, frame(1234 + received));
      received++;
    }
  } finally {
    await reader.cancel();
    await track.close();
    await rtc.dispose();
  }
});

test("microphone notices inherit reply policy and reference each command separately", async () => {
  for (const mode of ["off", "first", "all", "category", "class"] as const) {
    const behavior = (replyToMode: string, endSilenceMs: number) => ({
      behavior: { messages: { replyToMode }, voiceCall: { input: { endSilenceMs } } },
    });
    const account = liveAccount({
      behavior: { messages: { replyToMode: "off" } },
      communities: { "11": {
        channelTypes: { voice: behavior("all", 2000) },
        categories: mode === "class" ? undefined : { "55": behavior("off", 1100) },
        channels: mode === "category" || mode === "class" ? {} : { "22": behavior(mode, 0) },
      } },
    });
    const ctrl = new AbortController();
    const notices: unknown[] = [];
    let tail: number | undefined;
    const call = { signal: ctrl.signal, listen(_id, _signal, _emit, _fail, options) { options.deferSubscription(() => { tail = options.endSilenceMs; }); } };
    const bot = { signal: ctrl.signal, botId: "44",
      resolveCommunityChannelMetadata: async () => ({ kind: "voice", categoryId: "55" }),
      send: async (...args: unknown[]) => { notices.push(args.slice(0, 3)); return "100"; },
    } as any;
    const receive = liveIngress(bot, account, () => account, () => call, assert.fail, assert.fail)!;
    const msg = { guildId: "11", channelId: "22", senderId: "33", senderIsBot: false, mentionedIds: ["44"] };
    try {
      receive({ ...msg, id: "80", text: "<@44> /listen" });
      await Promise.resolve();
      assert.equal(tail, mode === "category" ? 1100 : mode === "class" ? 2000 : 0);
      receive({ ...msg, id: "81", text: "<@44> /unlisten" });
      await Promise.resolve();
      assert.deepEqual(notices, [
        ["22", "🎙️ Live microphone enabled in <#22>.", mode === "off" || mode === "category" ? undefined : "80"],
        ["22", "🔇 Live microphone disabled in <#22>.", mode === "off" || mode === "category" ? undefined : "81"],
      ]);
    } finally { ctrl.abort(); }
  }
});

test("end silence starts over on each stop, including without arriving PCM", t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10000 });
  for (const endSilenceMs of [undefined, 0, 300, 900, 10000]) {
    const ms = endSilenceMs ?? 1500;
    const clips: Clip[] = [];
    const ctrl = new AbortController();
    const speech = segmentSpeech(c => clips.push(c), ctrl.signal, { endSilenceMs });
    for (let i = 0; i < 3; i++) {
      speech.speaking(true);
      speech.frame(frame(i + 1));
      speech.speaking(false);
      if (ms) t.mock.timers.tick(ms - 1);
      assert.equal(clips.length, ms ? 0 : i + 1);
    }
    t.mock.timers.tick(1);
    assert.deepEqual(clips.map(c => c.durationMs), ms ? [30] : [10, 10, 10]);
    speech.speaking(true);
    speech.frame(frame(4));
    speech.speaking(false);
    t.mock.timers.tick(ms);
    assert.equal(clips.at(-1)?.bytes.readInt16LE(44), 4);
    ctrl.abort();
  }
});

test("capture tail hands pending playback to question detection before releasing the floor", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10000 });
  const ctrl = new AbortController();
  const turns = liveTurns(ctrl.signal);
  const speech = segmentSpeech(clip => {
    turns.clips.set("next", { bytes: clip.bytes });
    turns.admitted("next", () => {});
  }, ctrl.signal, { finishing: turns.finishing });
  speech.speaking(true);
  speech.frame(frame(1));
  speech.speaking(false);
  const decision = new SpeechDecision();
  const text = Promise.withResolvers<string>();
  const unwatch = turns.watch({ agentId: "a", sessionKey: "s" }, () => text.promise, ctrl.signal, decision);
  assert.equal(decision.finishing, true);
  decision.changed = () => assert.ok(decision.finishing || decision.pending || decision.superseded);
  t.mock.timers.tick(1500);
  assert.equal(decision.finishing, false);
  assert.equal(decision.pending, 1);
  text.resolve("What happened?");
  await tick();
  assert.equal(decision.superseded, true);
  unwatch();
  ctrl.abort();
});

test("category lookup pins the current connection and cannot subscribe after revoke or reconnect", async () => {
  for (const scenario of ["ready", "revoked", "reconfigured", "replaced", "new-track"]) {
    const { listen, room, subs, p, person } = fixture();
    const ctrl = new AbortController();
    const lookup = Promise.withResolvers<{ categoryId: string }>();
    const account = liveAccount({
      communities: { "11": { categories: { "55": { behavior: { voiceCall: { input: { endSilenceMs: 1000 } } } } } } },
    });
    let active = account;
    const call = { signal: ctrl.signal, listen };
    const bot = { signal: ctrl.signal, botId: "44", resolveCommunityChannelMetadata: () => lookup.promise,
      send: async () => "100" } as any;
    const receive = liveIngress(bot, account, () => active, () => call, assert.fail, assert.fail)!;
    const msg = { guildId: "11", channelId: "22", senderId: "33", senderIsBot: false, mentionedIds: ["44"] };
    try {
      receive({ ...msg, id: "80", text: "<@44> /listen" });
      assert.deepEqual(subs, []);
      if (scenario === "revoked") receive({ ...msg, id: "81", text: "<@44> /unlisten" });
      if (scenario === "reconfigured") active = liveAccount({ voiceCall: { ...voiceCall, microphone: undefined } });
      if (scenario === "replaced") room.remoteParticipants.set(p.identity, person(p.identity));
      if (scenario === "new-track") {
        const original = p.trackPublications.get("mic");
        p.trackPublications.delete("mic");
        room.emit("trackUnpublished", original, p);
        const replacement = person("replacement").trackPublications.get("mic")!;
        p.trackPublications.set("mic", replacement);
        room.emit("trackPublished", replacement, p);
      }
      lookup.resolve({ categoryId: "55" });
      await tick();
      assert.deepEqual(subs, scenario === "ready" ? ["user_33_foo_1:true"] : []);
    } finally { ctrl.abort(); }
  }
});

test("the call invitation travels only on consented microphone clips, not the next call", async () => {
  const account = liveAccount();
  const ctrl = new AbortController();
  const inputs: FluxerMessage[] = [];
  const linked = { channelId: "23", sessionKey: "text", check() {}, async verify() {} };
  let sink: (c: Clip) => void = assert.fail;
  const call = { signal: ctrl.signal, listen: (_id: string, _: AbortSignal, emit: typeof sink) => { sink = emit; } };
  let current = { ...call, linked } as typeof call & { linked?: typeof linked };
  const notices: string[] = [];
  const bot = { signal: ctrl.signal, botId: "44", send: async (_room: string, text: string) => {
    notices.push(text);
    return "500";
  } } as any;
  const receive = liveIngress(bot, account, () => account, () => current, m => inputs.push(m), assert.fail)!;
  const request = (id: string, cmd: string) => receive({ id, guildId: "11", channelId: "22", senderId: "33",
    senderIsBot: false, text: "<@44> /" + cmd, mentionedIds: ["44"] });
  try {
    assert.equal(sink, assert.fail);
    for (const id of ["1", "3"]) {
      request(id, "listen");
      await tick();
      sink({ bytes: Buffer.from("audio"), startedAt: 1, durationMs: 200 });
      const clip = inputs.at(-1)!;
      assert.equal(clip.channelId, "22");
      assert.equal(clip.voiceMessage?.live?.linked, id === "1" ? linked : undefined);
      assert.equal(notices.at(-1)?.includes("<#23>"), id === "1");
      request(String(Number(id) + 1), "unlisten");
      assert.ok(clip.voiceMessage?.live?.signal.aborted);
      current = call;
    }
  } finally { ctrl.abort(); }
});
