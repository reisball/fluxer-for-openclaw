import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { tagFailure } from "../src/failure.ts";
import { channel } from "../src/identity.ts";
import { resolveChannelAccount } from "../src/channel.ts";
import { microphone, type Clip } from "../src/live-voice.ts";
import { callSettings, createCall } from "../src/share-call.ts";
import { autoJoinRoom } from "../src/auto-voice.ts";
import { meetingRoster } from "../src/meeting-occupancy.ts";
import { liveIngress } from "../src/live-ingress.ts";
import { conversationCall, fluxerMeetings } from "../src/meeting-transcripts.ts";
import { transcribeVoice } from "../src/inbound-voice.ts";
import { meetingQueue } from "../src/meeting-audio.ts";

const source = { providerId: "fluxer-voice", accountId: "demo", guildId: "11", channelId: "22" };
const session = { sessionId: "meeting-1", source, startedAt: "2026-12-01T10:00:00Z" };
const stop = { sessionId: session.sessionId, source };
const noop = () => {};

let sdk = false;
try { import.meta.resolve("openclaw/plugin-sdk/core"); sdk = true; } catch { /* optional peer */ }
test("public SDK channel entry registers the declared transcript provider in discovery and full mode", { skip: !sdk }, async () => {
  const { default: entry } = await import("../src/index.ts");
  const manifest = JSON.parse(await readFile(new URL("../openclaw.plugin.json", import.meta.url), "utf8"));
  for (const registrationMode of ["discovery", "full"]) {
    const providers = [];
    entry.register({ registrationMode, config: {}, runtime: {}, registerChannel: noop, registerTool: noop, on: noop,
      registerTranscriptSourceProvider: provider => providers.push(provider) });
    assert.equal(providers.length, 1);
    const [provider] = providers;
    assert.equal(provider.id, source.providerId);
    assert.deepEqual(manifest.contracts.transcriptSourceProviders, [provider.id]);
    assert.equal(manifest.transcriptSources[provider.id].name, provider.name);
    assert.deepEqual(provider.sourceKinds, ["live-audio"]);
    assert.equal(provider.accessControl.channelId, channel);
    assert.equal(provider.watchOccupancy, undefined);
  }
});

function fixture(t: TestContext, conversation = false, recognize?: typeof transcribeVoice, speakers = ["101"]) {
  const events: string[] = [], utterances: any[] = [], statuses: any[] = [], warnings: string[] = [];
  const lifetime = new AbortController();
  const voiceCall = {
    enabled: true, agentId: "demo", communityId: "11", channelId: "22", mediaOrigin: "wss://rtc.invalid",
    ...(conversation ? { microphone: { enabled: true, allowFrom: speakers, ...(speakers.length > 1 ? { multiSpeaker: true } : {}) } } : {}),
  };
  const cfg = {
    channels: { [channel]: { accounts: { demo: { enabled: true, origin: "https://fluxer.invalid", token: "fixture",
      access: { communityIds: ["11"], channelIds: ["22"], channelAllowFrom: { "22": speakers } }, voiceCall } } } },
    tools: { media: { audio: { enabled: true } } },
  };
  const account = resolveChannelAccount(cfg, "demo");
  const wire = new EventEmitter();
  function dispatch(type, data) {
    wire.emit("dispatch", { shardId: 0, payload: { op: 0, t: type, d: { guild_id: "11", channel_id: "22",
      user_id: "99", self_mute: true, session_id: "one", connection_id: "conn", ...data } } });
  }
  const shard = {
    session: "one",
    send({ d }) {
      assert.equal(d.self_mute, true);
      assert.equal(d.self_stream, false);
      if (!d.connection_id) {
        events.push("join");
        dispatch("VOICE_SERVER_UPDATE", { endpoint: "https://rtc.invalid", token: "fixture" });
      } else {
        assert.equal(d.channel_id, null);
        events.push("leave");
        dispatch("VOICE_STATE_UPDATE", d);
      }
    },
  };
  const gateway = Object.assign(wire, { getShard: () => shard, getShardCount: () => 1 });
  const room = Object.assign(new EventEmitter(), { remoteParticipants: new Map() });
  const readers = new Map();
  const rtc = {
    TrackSource: { SOURCE_MICROPHONE: 2 }, TrackKind: { KIND_AUDIO: 1 },
    AudioStream: class extends ReadableStream {
      constructor(track, options) {
        assert.deepEqual(options, { sampleRate: 48000, numChannels: 1, frameSizeMs: 10 });
        assert.ok(!readers.has(track));
        super({ start(c) { readers.set(track, c); }, cancel() { readers.delete(track); } });
      }
    },
  };
  function join(id: string, identity = "user_" + id + "_device") {
    const person = { identity, trackPublications: new Map() };
    const mic = { sid: identity, source: 2, kind: 1, setSubscribed(on) {
      events.push(identity + ":" + on);
      if (on) room.emit("trackSubscribed", person, mic, person);
    } };
    person.trackPublications.set("mic", mic);
    person.trackPublications.set("screen", { source: 4, kind: 1, setSubscribed: assert.fail });
    room.remoteParticipants.set(identity, person);
    room.emit("participantConnected", person);
    return person;
  }
  const leave = person => {
    room.remoteParticipants.delete(person.identity);
    room.emit("participantDisconnected", person);
  };
  const frame = (person, value) => readers.get(person).enqueue({ sampleRate: 48000, channels: 1,
    data: new Int16Array(480).fill(value) });
  const bridge = {
    capture: assert.fail,
    async media() {
      return {
        listen: microphone(room, rtc),
        async connect() { events.push("connect"); dispatch("VOICE_STATE_UPDATE", { self_stream: false }); },
        async disconnect() { events.push("disconnect"); },
        play: assert.fail, publish: assert.fail, stream: assert.fail,
        watchParticipants(update) {
          const snapshot = () => update(room.remoteParticipants.keys());
          room.on("participantConnected", snapshot).on("participantDisconnected", snapshot);
          snapshot();
          return () => { room.off("participantConnected", snapshot).off("participantDisconnected", snapshot); };
        },
      };
    },
  };
  const transport = {
    signal: lifetime.signal, voiceGateway: () => gateway, botId: "99",
    resolveCommunityChannelMetadata: async () => ({ kind: "voice" }),
    voiceHuman: async (_guild: string, user: string) => user === "888" ? undefined : user !== "777",
    async send(target, text) {
      assert.equal(target, "22");
      events.push(text.includes("starting") ? "notice" : "stopped");
      return "123";
    },
  };
  const run = { account, ready: true, transport };
  let peak = 0, running = 0;
  const provider = fluxerMeetings({
    lookup: id => id === "demo" ? run : undefined, config: () => cfg, warn: event => warnings.push(event),
    bridge, sessionKey: async () => "channel-key",
    transcribe: recognize ?? async function(slot, audio, config, route, kind, signal) {
      assert.match(slot, /^meeting:demo:[0-3]$/);
      assert.equal(config, cfg);
      assert.equal(audio.format, "wav");
      assert.deepEqual(route, { agentId: "demo", sessionKey: "channel-key" });
      assert.equal(kind, "channel");
      peak = Math.max(peak, ++running);
      await tick();
      running--;
      signal.throwIfAborted();
      return "spoken " + audio.bytes.readInt16LE(44);
    },
  });
  const request = { session, onUtterance: u => { utterances.push(u); }, onStatus: s => { statuses.push(s); } };
  async function borrow() {
    const call = createCall(gateway, "99", callSettings(account, "demo"), lifetime.signal, bridge, noop, noop, 500,
      {}, (id, signal) => transport.voiceHuman("11", id, signal));
    run.share = { sessionKey: "conversation", call };
    await call.run("join", noop);
    return call;
  }
  t.after(async () => {
    await run.share?.call.leave();
    lifetime.abort();
    await tick();
  });
  return { provider, request, cfg, run, room, frame, join, leave, borrow, events, readers, statuses, bridge,
    utterances, warnings, peak: () => peak };
}

function chatFixture(t: TestContext, view = {}, notices = {}) {
  const f = fixture(t);
  const sent: string[] = [];
  Object.assign(f.cfg.channels[channel].accounts.demo.voiceCall, {
    transcription: view, transcriptionNotices: notices,
  });
  f.run.transport.send = async (target, text, reply, options) => {
    assert.equal(target, "22");
    assert.equal(reply, undefined);
    assert.equal(options.singleAttempt, true);
    assert.equal(options.linkPreview, false);
    assert.equal(options.mentionUsers, undefined);
    sent.push(text);
    return "123";
  };
  return { ...f, sent };
}

test("meeting text is opt-in, notices are short and independently switchable", async t => {
  for (const enabled of [true, false]) {
    const f = chatFixture(t, {}, { start: enabled, stop: !enabled });
    const person = f.join("101");
    assert.ok((await f.provider.start(f.request)).ok);
    await tick();
    f.room.emit("activeSpeakersChanged", [person]);
    f.frame(person, 42);
    await tick();
    assert.ok((await f.provider.stop(stop)).ok);
    assert.equal(f.utterances.length, 1);
    assert.deepEqual(f.sent, [enabled ? "🔴 Transcription starting. Text is saved." : "⏹️ Transcription stopped."]);
  }
});

test("live chat posts verified speaker names and UTC clip times, without changing archive identities", async t => {
  const f = chatFixture(t, { showTranscript: true }, { onJoin: true });
  const a = f.join("101");
  f.run.transport.voiceHuman = async (_guild, id, _signal, display) => {
    if (id === "101") display?.("Alice**\nTest");
    return id !== "777";
  };
  assert.ok((await f.provider.start(f.request)).ok);
  await tick();
  f.join("777");
  f.join("99");
  await tick();
  assert.deepEqual(f.sent, ["🔴 Transcription starting. Text is saved and shared here."]);
  const b = f.join("102");
  await tick();
  assert.equal(f.sent[1], "🔴 Transcribing. Text is saved and shared here.");
  f.room.emit("activeSpeakersChanged", [a, b]);
  f.frame(a, 101);
  f.frame(b, 102);
  await tick();
  f.leave(a);
  await tick(); await tick();
  assert.equal(f.sent.length, 3);
  assert.equal(f.sent[2], "**Alice\\*\\* Test · " + f.utterances[0].startedAt.slice(11, 19) + " UTC**\n> spoken 101");
  assert.ok((await f.provider.stop(stop)).ok);
  assert.match(f.sent[3], /^\*\*Fluxer 102 · \d\d:\d\d:\d\d UTC\*\*\n> spoken 102$/);
  assert.equal(f.sent[4], "⏹️ Transcription stopped.");
  assert.deepEqual(f.utterances.map(u => u.speaker.id), ["101", "102"]);
});

test("a borrowed call can show just text, without notices or changing conversation rights", async t => {
  const f = chatFixture(t, { showTranscript: true, showSpeaker: false, showTimestamp: false },
    { start: false, stop: false, warnings: false, onJoin: false });
  const call = await f.borrow();
  assert.ok((await f.provider.start(f.request)).ok);
  const p = f.join("102");
  await tick();
  f.room.emit("activeSpeakersChanged", [p]);
  f.frame(p, 102);
  await tick();
  assert.ok((await f.provider.stop(stop)).ok);
  assert.deepEqual(f.sent, ["> spoken 102"]);
  assert.equal(call.signal.aborted, false);
  assert.equal(f.run.share.sessionKey, "conversation");
});

test("chat failure cannot lose archive text; user warning can be muted separately from diagnostics", async t => {
  for (const warnings of [true, false]) {
    const f = chatFixture(t, { showTranscript: true }, { start: false, stop: false, warnings });
    const send = f.run.transport.send;
    f.run.transport.send = async (...args) => {
      if (args[1].includes("spoken")) throw new Error("not for the chat");
      return send(...args);
    };
    const a = f.join("101");
    assert.ok((await f.provider.start(f.request)).ok);
    await tick();
    f.room.emit("activeSpeakersChanged", [a]);
    f.frame(a, 11);
    await tick();
    await f.provider.stop(stop);
    assert.equal(f.utterances.length, 1);
    assert.ok(f.warnings.includes("fluxer_meeting_chat_failed reason=unknown"));
    assert.deepEqual(f.sent, warnings ? ["⚠️ Live chat delivery failed. Check the archive."] : []);
  }
});

test("denied notice reports a safe reason to the operator; warning failures retain both causes", async t => {
  const f = chatFixture(t, { showTranscript: true });
  const denied = async () => { throw tagFailure(new Error("secret transport response"), "forbidden"); };
  f.run.transport.send = denied;
  const result = await f.provider.start(f.request);
  assert.equal(result.ok, false);
  assert.equal(result.error, "Could not post the transcription start notice (forbidden). Capture not started.");
  assert.equal(f.readers.size, 0);
  assert.ok(f.warnings.includes("fluxer_meeting_start_notice_failed reason=forbidden"));
  f.run.transport.send = async () => "123";
  assert.ok((await f.provider.start(f.request)).ok);
  const a = f.join("101");
  await tick();
  f.run.transport.send = denied;
  f.room.emit("activeSpeakersChanged", [a]);
  f.frame(a, 1);
  await tick();
  await f.provider.stop(stop);
  assert.equal(f.utterances.length, 1);
  assert.ok(f.warnings.includes("fluxer_meeting_chat_failed reason=forbidden notice=chat-denied"));
  assert.ok(f.warnings.includes("fluxer_meeting_notice_failed reason=forbidden"));
  assert.doesNotMatch(JSON.stringify(f.warnings), /secret/);
});

test("regular departure with shared microphone or early track removal does not consume the gap warning", async t => {
  for (const borrowed of [true, false]) {
    const f = fixture(t, borrowed);
    const sent: string[] = [];
    f.run.transport.send = async (_, text) => { sent.push(text); return "123"; };
    const person = f.join("101");
    if (borrowed) {
      const call = await f.borrow();
      const consent = new AbortController();
      call.listen("101", consent.signal, noop, () => consent.abort());
    }
    assert.ok((await f.provider.start(f.request)).ok);
    await tick();
    if (!borrowed) f.room.emit("trackUnsubscribed", person, person.trackPublications.get("mic"), person);
    f.leave(person);
    await tick();
    assert.deepEqual(sent, ["🔴 Transcription starting. Text is saved."]);
    f.join("888"); // unverifiable after the built-in second lookup
    await t.waitFor(() => assert.equal(sent.length, 2), { timeout: 4000 });
    assert.deepEqual(sent.slice(1), ["⚠️ Could not verify a participant. Microphone skipped."]);
    await f.provider.stop(stop);
  }
});

test("disabling audio ends capture but still posts the configured fixed stop to the original room", async t => {
  const f = chatFixture(t, { showTranscript: true });
  const call = await f.borrow();
  f.join("101");
  assert.ok((await f.provider.start(f.request)).ok);
  await tick();
  f.cfg.tools.media.audio.enabled = false;
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("capture did not stop")), 4000);
    const status = f.request.onStatus;
    f.request.onStatus = s => { status(s); clearTimeout(timeout); resolve(); };
  });
  assert.equal(f.readers.size, 0);
  assert.equal(call.status().phase, "joined");
  assert.deepEqual(f.sent, ["🔴 Transcription starting. Text is saved and shared here.", "⏹️ Transcription stopped."]);
});

test("no speech and a missing-text STT response keep diagnostics but not a public gap; an outage still warns", async () => {
  const announced: string[] = [];
  let diagnostics = 0;
  const queue = meetingQueue({ session, onUtterance: assert.fail }, async (_slot, clip) => {
    if (clip.startedAt === 0) return undefined;
    if (clip.startedAt === 1) throw new Error("Audio transcription response missing text");
    throw new Error("provider unavailable");
  }, reason => {
    diagnostics++;
    if (reason !== "no-speech") announced.push(reason);
  });
  const submit = (startedAt: number) => queue.submit("101", { bytes: Buffer.of(1), startedAt, durationMs: 10 });
  submit(0); submit(1);
  await tick();
  assert.equal(diagnostics, 2);
  assert.deepEqual(announced, []);
  submit(2);
  await queue.stop(true);
  assert.deepEqual(announced, ["recognition"]);
});

test("SDK skips, timeout and archive failure have distinct messages without disclosing raw diagnostics", async t => {
  const decisions = [
    { outcome: "scope-deny" },
    { outcome: "skipped", attachmentDispositions: { 0: { kind: "no-model" } } },
    { outcome: "disabled" },
    { outcome: "skipped", attachments: [{ attempts: [{ outcome: "skipped", reason: "empty output" }] }],
      attachmentDispositions: { 0: { kind: "no-model" } } },
    { outcome: "skipped", attachments: [{ attempts: [{ outcome: "skipped", reason: "private diagnostic" }] }] },
  ];
  let index = 0;
  const f = fixture(t, false, (slot, audio, cfg, route, kind, signal, _, lines, check, onEmpty) =>
    transcribeVoice(slot, audio, cfg, route, kind, signal, async () => {
      const n = index++;
      if (n === decisions.length) throw new DOMException("private diagnostic", "TimeoutError");
      return n < decisions.length ? { text: undefined, decision: decisions[n] } : { text: "private speech" };
    }, lines, check, onEmpty));
  const sent: string[] = [];
  f.run.transport.send = async (_, text) => { sent.push(text); return "123"; };
  f.request.onUtterance = () => { throw new Error("private archive error"); };
  assert.ok((await f.provider.start(f.request)).ok);
  for (let i = 0; i < decisions.length + 2; i++) {
    const p = f.join(String(101 + i));
    await tick();
    f.room.emit("activeSpeakersChanged", [p]);
    f.frame(p, i + 1);
    await tick();
    f.leave(p);
    await t.waitFor(() => assert.equal(index, i + 1));
  }
  assert.ok((await f.provider.stop(stop)).ok);
  assert.deepEqual(sent, [
    "🔴 Transcription starting. Text is saved.",
    "⚠️ Transcription blocked by OpenClaw policy.",
    "⚠️ No transcription model available.",
    "⚠️ Audio transcription is disabled.",
    "⚠️ OpenClaw skipped an audio segment.",
    "⚠️ Transcription timed out. Segment missing.",
    "⚠️ Could not save a transcript segment.",
    "⏹️ Transcription stopped.",
  ]);
  assert.doesNotMatch(JSON.stringify(f.warnings), /private/);
});

test("explicit listen-only capture handles 20 overlapping microphones, speaker timestamps and room changes", async t => {
  const f = fixture(t);
  const people = Array.from({ length: 20 }, (_, i) => f.join(String(101 + i)));
  f.join("777"); f.join("888"); f.join("99"); f.join("666", "anonymous");
  assert.deepEqual(f.events, []);
  assert.equal((await f.provider.start(f.request)).ok, true);
  await tick();
  assert.equal(f.run.share.sessionKey, undefined);
  assert.deepEqual(f.events.slice(0, 3), ["join", "connect", "notice"]);
  assert.equal(f.readers.size, 20);
  assert.equal(f.room.listenerCount("trackPublished"), 1);
  assert.equal((await f.provider.start(f.request)).ok, false);
  assert.equal((await f.provider.stop({ ...stop, sessionId: "another" })).ok, false);
  assert.equal((await f.provider.stop({ ...stop, source: { ...source, channelId: "33" } })).ok, false);
  assert.equal((await f.provider.status(source))[0].sessionId, session.sessionId);
  f.room.emit("activeSpeakersChanged", people);
  for (const [i, person] of people.entries()) f.frame(person, i + 101);
  await tick();
  f.leave(people.shift());
  const newcomer = f.join("121");
  await tick();
  assert.equal(f.readers.size, 20);
  f.room.emit("activeSpeakersChanged", [...people, newcomer]);
  f.frame(newcomer, 121);
  await tick();
  assert.equal((await f.provider.stop(stop)).ok, true);
  assert.equal(f.peak(), 4);
  assert.equal(f.utterances.length, 21);
  assert.equal(new Set(f.utterances.map(u => u.speaker.id)).size, 21);
  for (const u of f.utterances) {
    assert.equal(u.speaker.label, "Fluxer " + u.speaker.id);
    assert.equal(u.text, "spoken " + u.speaker.id);
    assert.equal(Date.parse(u.endedAt) - Date.parse(u.startedAt), 10);
    assert.equal(u.final, true);
    assert.equal(u.sessionId, session.sessionId);
  }
  assert.deepEqual(f.events.slice(-3), ["leave", "disconnect", "stopped"]);
  assert.equal(f.readers.size, 0);
  assert.deepEqual(f.room.eventNames(), []);
  assert.deepEqual(await f.provider.status(source), []);
  assert.equal(f.run.share, undefined);
  assert.equal(f.run.meeting, undefined);
});

function liveCommands(f: ReturnType<typeof fixture>, inputs: any[], realtime?, hooks?) {
  const receive = liveIngress(f.run.transport, f.run.account, () => f.run.account,
    () => conversationCall(f.run), msg => inputs.push(msg), assert.fail, realtime, hooks)!;
  let id = 100;
  return (command: string, senderId = "101") => receive({
    id: String(++id), guildId: "11", channelId: "22", senderId, senderIsBot: false,
    mentionedIds: ["99"], text: "<@99> /" + command,
  });
}

test("a meeting-first call accepts only a fresh speaker opt-in without granting tool ownership", async t => {
  const archived: number[] = [];
  const f = fixture(t, true, async (_slot, audio) => {
    for (let offset = 44; offset < audio.bytes.length; offset += 960) archived.push(audio.bytes.readInt16LE(offset));
    return "meeting";
  });
  f.run.account.behaviorConfig.account = { voiceCall: { input: { endSilenceMs: 0 } } };
  const person = f.join("101");
  f.join("102");
  const notices: string[] = [], inputs: any[] = [];
  f.run.transport.send = async (_, text) => { notices.push(text); return "123"; };
  const command = liveCommands(f, inputs);
  assert.ok((await f.provider.start(f.request)).ok);
  await tick();
  const call = f.run.share.call;
  assert.equal(f.run.share.sessionKey, undefined);
  await assert.rejects(call.run("start", noop), /Screen sharing disabled/);
  assert.equal(command("listen", "102"), false);
  f.room.emit("activeSpeakersChanged", [person]);
  f.frame(person, 111);
  await tick();
  assert.equal(inputs.length, 0);
  assert.ok(command("listen"));
  await tick();
  assert.match(notices.at(-1)!, /Live microphone enabled/);
  assert.equal(f.events.filter(e => e === "join").length, 1);
  assert.equal(f.events.filter(e => e === "user_101_device:true").length, 1);
  f.frame(person, 222);
  await tick();
  f.room.emit("activeSpeakersChanged", []);
  await tick();
  assert.equal(inputs.length, 1);
  const clip = inputs[0].voiceMessage.live.take();
  assert.equal(clip.readInt16LE(44), 222);
  assert.equal(clip.length, 44 + 960);
  assert.ok(command("unlisten"));
  assert.equal(inputs[0].voiceMessage.live.signal.aborted, true);
  assert.equal(call.signal.aborted, false);
  assert.equal(f.readers.size, 2);
  f.room.emit("activeSpeakersChanged", [person]);
  f.frame(person, 333);
  await tick();
  assert.ok(command("listen"));
  await tick();
  assert.match(notices.at(-1)!, /Live microphone enabled/);
  assert.ok((await f.provider.stop(stop)).ok);
  assert.deepEqual(archived, [111, 222, 333]);
  assert.ok(f.utterances.some(u => u.text === "meeting"));
  assert.equal(call.signal.aborted, true);
  assert.equal(conversationCall(f.run), undefined);
  assert.equal(inputs.length, 1);
});

test("meeting-first realtime receives only opted-in frames and stops on connection loss", async t => {
  const f = fixture(t, true);
  f.run.account.behaviorConfig.account = { voiceCall: { mode: "agent-proxy" } };
  const person = f.join("101");
  const frames: number[] = [];
  const ready = Promise.withResolvers<void>();
  let consent: AbortSignal | undefined;
  const command = liveCommands(f, [], async ({ signal, stream, userId }) => {
    assert.equal(typeof stream, "function");
    assert.equal(userId, "101");
    consent = signal;
    await ready.promise;
    return { status: "agent-proxy", frame: data => frames.push(data[0]) };
  });
  assert.ok((await f.provider.start(f.request)).ok);
  await tick();
  assert.ok(command("listen"));
  f.frame(person, 444);
  await tick();
  assert.deepEqual(frames, []);
  ready.resolve();
  await tick();
  f.frame(person, 555);
  await tick();
  assert.deepEqual(frames, [555]);
  f.room.emit("participantDisconnected", person);
  await tick();
  assert.equal(consent?.aborted, true);
  assert.equal(f.run.share.call.signal.aborted, false);
  assert.ok((await f.provider.stop(stop)).ok);
});

test("a pending or failed meeting notice cannot enable conversation", async t => {
  const f = fixture(t, true);
  f.join("101");
  const gate = Promise.withResolvers<string>();
  const entered = Promise.withResolvers<void>();
  const replies: string[] = [];
  f.run.transport.send = async (_, text) => {
    if (text.includes("starting")) { entered.resolve(); return gate.promise; }
    replies.push(text);
    return "123";
  };
  const command = liveCommands(f, []);
  const starting = f.provider.start(f.request);
  await entered.promise;
  assert.equal(conversationCall(f.run), undefined);
  assert.ok(command("listen"));
  await tick();
  assert.match(replies.at(-1)!, /Join the configured voice room/);
  assert.equal(f.readers.size, 0);
  gate.reject(new Error("unavailable"));
  assert.equal((await starting).ok, false);
  assert.equal(conversationCall(f.run), undefined);
  assert.equal(f.readers.size, 0);
});

test("sharing a microphone never grants conversation rights and stopping a meeting leaves conversation connected", async t => {
  const f = fixture(t, true);
  const speaker = f.join("101");
  f.join("102");
  const call = await f.borrow();
  assert.equal(f.readers.size, 0);
  const consent = new AbortController();
  const clips: Clip[] = [];
  const listen = id => call.listen(id, consent.signal, clip => clips.push(clip), assert.fail, { endSilenceMs: 0 });
  listen("101");
  assert.equal((await f.provider.start(f.request)).ok, true);
  await tick();
  assert.throws(() => listen("102"), /unavailable/);
  assert.equal(f.events.filter(e => e === "user_101_device:true").length, 1);
  f.room.emit("activeSpeakersChanged", [speaker]);
  f.frame(speaker, 123);
  await tick();
  assert.equal((await f.provider.stop(stop)).ok, true);
  assert.equal(f.utterances[0].text, "spoken 123");
  assert.equal(f.readers.size, 1);
  assert.equal(call.status().phase, "joined");
  f.frame(speaker, 456);
  await tick();
  f.room.emit("activeSpeakersChanged", []);
  assert.equal(clips[0].durationMs, 20);
  assert.equal(clips[0].bytes.readInt16LE(44 + 960), 456);
  assert.equal(f.utterances.length, 1);
  consent.abort();
  assert.equal(f.readers.size, 0);
  assert.equal(f.events.includes("leave"), false);
});

test("late lookup, duplicate device and revoked conversation consent cannot leak audio between consumers", async t => {
  const f = fixture(t, true);
  const person = f.join("101");
  const stale = f.join("102");
  const pending = Promise.withResolvers<boolean>();
  f.run.transport.voiceHuman = async (_guild, id) => id === "102" ? pending.promise : true;
  const call = await f.borrow();
  await f.provider.start(f.request);
  f.leave(stale);
  pending.resolve(true);
  await tick();
  assert.deepEqual([...f.readers.keys()], [person]);
  const duplicate = f.join("101", "user_101_tablet");
  assert.equal(f.readers.size, 0);
  f.leave(duplicate);
  await tick();
  const consent = new AbortController();
  call.listen("101", consent.signal, assert.fail, assert.fail);
  consent.abort();
  f.room.emit("activeSpeakersChanged", [person]);
  f.frame(person, 42);
  await tick();
  await f.provider.stop(stop);
  assert.equal(f.utterances[0].text, "spoken 42");
  assert.equal(call.signal.aborted, false);
});

test("operator-only control, pinned account and room, notice before subscription, clean failure", async t => {
  const f = fixture(t);
  const { accessControl } = f.provider;
  assert.equal((await accessControl.authorize({ caller: { kind: "channel", senderId: "101" } })).ok, false);
  assert.equal((await accessControl.authorize({ caller: { kind: "operator", source: "local" } })).ok, true);
  assert.deepEqual(accessControl.resolveAccountId({ source: { providerId: source.providerId } }), { ok: true, value: "demo" });
  assert.equal(accessControl.resolveAccountId({ source: { ...source, accountId: "missing" } }).ok, false);
  const start = () => f.provider.start(f.request);
  f.join("101");
  assert.equal((await f.provider.start({ ...f.request, session: { ...session, source: { ...source, guildId: "88" } } })).ok, false);
  f.cfg.tools.media.audio.enabled = false;
  assert.equal((await start()).ok, false);
  f.cfg.tools.media.audio.enabled = true;
  assert.deepEqual(f.events, []);
  f.run.transport.send = async () => { throw new Error("private diagnostic"); };
  const result = await start();
  assert.equal(result.ok, false);
  assert.doesNotMatch(result.error, /private diagnostic/);
  assert.deepEqual(f.events, ["join", "connect", "leave", "disconnect"]);
  assert.equal(f.readers.size, 0);
  assert.equal(f.run.meeting, undefined);
});

test("room loss detaches all microphones, discards unsubmitted audio and reports terminal status", async t => {
  const f = fixture(t);
  const p = f.join("101");
  await f.provider.start(f.request);
  await tick();
  f.room.emit("activeSpeakersChanged", [p]);
  f.frame(p, 42);
  await tick();
  await f.run.share.call.leave();
  await tick();
  assert.deepEqual(f.statuses.map(s => [s.active, s.sessionId]), [[false, session.sessionId]]);
  assert.equal(f.readers.size, 0);
  assert.deepEqual(f.utterances, []);
  assert.deepEqual(f.room.eventNames(), []);
});

test("backlog is bounded; cancelled STT never publishes late results", async () => {
  const pending = Promise.withResolvers<string>();
  const warnings = [], utterances = [];
  const queue = meetingQueue({ session, onUtterance: u => utterances.push(u) }, () => pending.promise, () => warnings.push("gap"));
  const clip = { bytes: Buffer.alloc(1024 * 1024), startedAt: 0, durationMs: 10 };
  for (let i = 0; i < 65; i++) queue.submit("101", clip);
  assert.equal(warnings.length, 1);
  await queue.stop(false);
  pending.resolve("private");
  await tick();
  assert.deepEqual(utterances, []);
});

function automatic(t: TestContext, autoJoin = true, autoListenFrom = ["101"], realtime?, speakers = ["101"]) {
  const f = fixture(t, true, undefined, speakers);
  const { run } = f;
  run.account.behaviorConfig.account = { voiceCall: { aloneTimeoutSeconds: 0,
    mode: realtime ? "agent-proxy" : "stt-tts", input: { endSilenceMs: 0 } } };
  run.account.voiceCall.autoJoin = autoJoin;
  run.account.voiceCall.microphone.autoListenFrom = autoListenFrom;
  const inputs: any[] = [], notices: string[] = [];
  run.transport.send = async (_, text) => { notices.push(text); return "123"; };
  const hooks = new Set();
  const command = liveCommands(f, inputs, realtime, hooks);
  run.voiceConnected = call => { for (const hook of hooks) hook(call); };
  const roster = meetingRoster(source);
  run.autoJoin = autoJoinRoom(run, run.transport, roster, () => run.account, e => f.warnings.push(e), f.bridge);
  roster.ready(true);
  const state = (user_id = "101", channel_id: string | null = "22") =>
    roster.dispatch("VOICE_STATE_UPDATE", { guild_id: "11", channel_id, user_id, connection_id: "one" });
  run.roster = roster;
  return { ...f, inputs, notices, command, state, roster };
}

test("auto-join and prior consent deliver a live turn without a meeting and leave the empty room", async t => {
  const f = automatic(t);
  f.state("777");
  f.state("99");
  f.state("101", "23");
  await tick();
  assert.deepEqual(f.events, []);
  const p = f.join("101");
  f.state();
  await tick();
  assert.deepEqual(f.events, ["join", "connect", "user_101_device:true"]);
  assert.match(f.notices[0], /Auto-listening.*101.*unlisten/);
  assert.equal(f.run.meeting, undefined);
  assert.equal(f.run.share.sessionKey, undefined);
  await assert.rejects(f.run.share.call.run("start", noop), /Screen sharing disabled/);
  f.room.emit("activeSpeakersChanged", [p]);
  f.frame(p, 123);
  await tick();
  f.room.emit("activeSpeakersChanged", []);
  await tick();
  assert.equal(f.inputs.length, 1);
  assert.equal(f.inputs[0].senderId, "101");
  assert.equal(f.inputs[0].voiceMessage.live.take().readInt16LE(44), 123);
  f.leave(p);
  assert.ok(f.inputs[0].voiceMessage.live.signal.aborted);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(f.events.slice(-2), ["leave", "disconnect"]);
  assert.equal(f.run.share, undefined);
  assert.equal(f.room.listenerCount("participantConnected"), 0);
  assert.deepEqual(f.utterances, []);
});

test("a verified return during disconnect waits for cleanup and triggers one new automatic call", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = automatic(t);
  const gate = Promise.withResolvers<void>();
  const media = f.bridge.media;
  f.bridge.media = async () => {
    const room = await media();
    return { ...room, async disconnect() { await gate.promise; await room.disconnect(); } };
  };
  const person = f.join("101");
  f.state();
  await tick();
  const original = f.run.share.call;
  f.state("101", null);
  f.leave(person);
  t.mock.timers.tick(1);
  await tick();
  assert.equal(original.status().phase, "leaving");
  f.state();
  f.join("101");
  await tick();
  assert.equal(f.events.filter(e => e === "join").length, 1);
  gate.resolve();
  await tick();
  assert.deepEqual(f.events.filter(e => ["join", "leave", "disconnect"].includes(e)),
    ["join", "leave", "disconnect", "join"]);
  assert.equal(f.run.share.call.status().phase, "joined");
  assert.equal(f.readers.size, 1);
  assert.equal(f.notices.filter(text => text.includes("Auto-listening")).length, 2);
});

test("a verified return before expiry survives a late LiveKit arrival without looping", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const f = automatic(t);
  f.run.account.behaviorConfig.account.voiceCall.aloneTimeoutSeconds = 10;
  const person = f.join("101");
  f.state();
  await tick();
  f.state("101", null);
  f.leave(person);
  t.mock.timers.tick(9800);
  f.state();
  await tick();
  assert.equal(f.events.includes("leave"), false);
  t.mock.timers.tick(200);
  await tick();
  assert.equal(f.events.filter(e => e === "join").length, 2);
  assert.equal(f.readers.size, 0);
  const next = f.join("101");
  await tick();
  assert.equal(f.readers.size, 1);
  f.leave(next); // No further gateway transition: do not replay this one twice.
  t.mock.timers.tick(10000);
  await tick();
  assert.equal(f.run.share, undefined);
  assert.equal(f.events.filter(e => e === "join").length, 2);
});

test("a return before expiry cannot trigger a second join on unconfirmed cleanup", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = automatic(t);
  const media = f.bridge.media;
  f.bridge.media = async () => ({ ...await media(), async disconnect() { throw new Error("failed"); } });
  const person = f.join("101");
  f.state();
  await tick();
  f.state("101", null);
  f.leave(person);
  f.state();
  await tick();
  t.mock.timers.tick(1);
  await tick();
  assert.equal(f.run.share, undefined);
  assert.deepEqual(f.warnings, ["fluxer_voice_cleanup_unconfirmed"]);
  assert.equal(f.events.filter(e => e === "join").length, 1);
});

test("owner leave after a return during the grace period stays in effect", async t => {
  const f = automatic(t);
  const person = f.join("101");
  f.state();
  await tick();
  f.state("101", null);
  f.leave(person);
  f.state();
  f.join("101");
  await tick();
  assert.equal(await f.run.share.call.leave(), true);
  await tick();
  assert.equal(f.run.share, undefined);
  assert.equal(f.events.filter(e => e === "join").length, 1);
});

test("auto-join alone is silent and still allows manual opt-in", async t => {
  const f = automatic(t, true, []);
  f.join("101");
  f.state();
  await tick();
  assert.deepEqual(f.events, ["join", "connect"]);
  assert.deepEqual(f.notices, []);
  assert.ok(f.command("listen"));
  await tick();
  assert.equal(f.readers.size, 1);
});

test("late speaker waits for a successful notice; unlisten overrides standing consent across arrivals", async t => {
  const f = automatic(t);
  f.join("102");
  f.state("102");
  await tick();
  assert.equal(f.readers.size, 0);
  const gate = Promise.withResolvers<string>();
  f.run.transport.send = async (_, text) => text.includes("Auto-listening") ? gate.promise : "123";
  const first = f.join("101");
  await tick();
  assert.equal(f.readers.size, 0);
  assert.ok(f.command("unlisten"));
  gate.resolve("123");
  await tick();
  f.leave(first);
  f.join("101", "user_101_next");
  await tick();
  assert.equal(f.readers.size, 0);
  assert.ok(f.command("listen"));
  await tick();
  assert.equal(f.readers.size, 1);
  assert.ok(f.command("unlisten"));
  assert.equal(f.readers.size, 0);
});

test("a missing automatic notice or multiple devices cannot start capture", async t => {
  const f = automatic(t);
  f.join("101");
  const extra = f.join("101", "user_101_next");
  f.state();
  await tick();
  assert.equal(f.notices.length, 0);
  f.run.transport.send = async (_, text) => {
    f.notices.push(text);
    if (text.includes("Auto-listening")) throw new Error("forbidden");
    return "123";
  };
  f.leave(extra);
  await tick();
  assert.match(f.notices[0], /Auto-listening/);
  assert.equal(f.readers.size, 0);
  assert.equal(f.events.includes("user_101_device:true"), false);
});

test("auto-listen is independent of auto-join and starts on a meeting-owned call", async t => {
  const f = automatic(t, false);
  f.join("101");
  f.state();
  await tick();
  assert.equal(f.run.autoJoin, undefined);
  assert.deepEqual(f.events, []);
  assert.ok((await f.provider.start(f.request)).ok);
  await tick();
  assert.ok(f.notices.some(text => text.includes("Auto-listening")));
  assert.ok((await f.provider.stop(stop)).ok);
  assert.equal(f.readers.size, 0);
});

test("concurrent meeting and auto-join share one connection; meeting stop leaves realtime active", async t => {
  const frames: number[] = [];
  const f = automatic(t, true, ["101"], async ({ userId, signal, stream }) => {
    assert.equal(userId, "101");
    assert.equal(typeof stream, "function");
    return { status: "agent-proxy", frame: data => { if (!signal.aborted) frames.push(data[0]); } };
  });
  const p = f.join("101");
  f.state();
  assert.ok((await f.provider.start(f.request)).ok);
  await tick();
  assert.equal(f.events.filter(e => e === "join").length, 1);
  assert.ok((await f.provider.stop(stop)).ok);
  f.frame(p, 85);
  await tick();
  assert.deepEqual(frames, [85]);
  assert.ok(f.command("unlisten"));
  assert.equal(f.readers.size, 0);
  assert.equal(f.run.share.call.signal.aborted, false);
});

test("standing consent cannot override a room sender denial; withdrawal blocks queued audio", async t => {
  const f = automatic(t);
  f.run.account.channelAllowFrom["22"] = ["102"];
  const first = f.join("101");
  f.join("102");
  f.state("102");
  await tick();
  assert.deepEqual(f.events, ["join", "connect"]);
  f.leave(first);
  f.run.account.channelAllowFrom["22"] = ["101"];
  const next = f.join("101", "user_101_new");
  await tick();
  f.room.emit("activeSpeakersChanged", [next]);
  f.frame(next, 111);
  await tick();
  f.room.emit("activeSpeakersChanged", []);
  await tick();
  assert.equal(f.inputs.length, 1);
  f.run.account.voiceCall.microphone.autoListenFrom = [];
  assert.equal(f.inputs[0].voiceMessage.live.take(), undefined);
  assert.equal(f.inputs[0].voiceMessage.live.signal.aborted, true);
});

test("an empty room cancels a late metadata lookup; a new arrival can try again", async t => {
  const f = automatic(t);
  const gate = Promise.withResolvers<{ kind: string }>();
  f.run.transport.resolveCommunityChannelMetadata = () => gate.promise;
  f.state();
  await tick();
  f.state("101", null);
  gate.resolve({ kind: "voice" });
  await tick();
  assert.deepEqual(f.events, []);
  f.join("101");
  f.state();
  await tick();
  assert.equal(f.events.filter(e => e === "join").length, 1);
});

async function ownerLeave(f: ReturnType<typeof automatic>) {
  const { registerBrowserShare } = await import("../src/share-tool.ts");
  let factory;
  registerBrowserShare({ config: f.cfg, registerCommand: noop, registerTool(value) { factory = value; } }, () => f.run, () => f.bridge);
  const tool = factory.create({ agentId: "demo", sessionKey: "agent:demo:main", senderIsOwner: true,
    assertInvocationCurrent: noop });
  return () => tool.execute("leave", { action: "leave", accountId: "demo" });
}

for (const timing of ["before expiry", "during disconnect", "pending verification"]) {
  test("owner leave cancels a returning speaker: " + timing, { skip: !sdk }, async t => {
    const f = automatic(t);
    const leave = await ownerLeave(f);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const gate = Promise.withResolvers<void>();
    const verify = Promise.withResolvers<boolean>();
    const media = f.bridge.media;
    f.bridge.media = async () => {
      const room = await media();
      return { ...room, async disconnect() { await gate.promise; await room.disconnect(); } };
    };
    try {
      const person = f.join("101");
      f.state();
      await tick();
      assert.equal(f.readers.size, 1);
      f.state("101", null);
      f.leave(person);
      if (timing === "before expiry") { f.state(); await tick(); }
      t.mock.timers.tick(1);
      await tick();
      assert.equal(f.run.share.call.status().phase, "leaving");
      if (timing === "pending verification") f.run.transport.voiceHuman = () => verify.promise;
      if (timing !== "before expiry") f.state();
      const next = f.join("101", "user_101_new");
      await tick();
      const done = leave();
      gate.resolve();
      assert.equal((await done).details.phase, "idle");
      verify.resolve(true);
      await tick();
      assert.equal(f.events.filter(e => e === "join").length, 1);
      assert.equal(f.readers.size, 0);
      assert.equal(f.run.share, undefined);
      // A new visit after genuine vacancy is not suppressed.
      f.leave(next);
      f.state("101", null);
      f.join("101");
      f.state();
      await tick();
      assert.equal(f.events.filter(e => e === "join").length, 2);
      assert.equal(f.readers.size, 1);
    } finally { gate.resolve(); verify.resolve(true); }
  });
}

test("owner leave cancels automatic join while metadata is pending", { skip: !sdk }, async t => {
  const f = automatic(t);
  const leave = await ownerLeave(f);
  const gate = Promise.withResolvers<{ kind: string }>();
  f.run.transport.resolveCommunityChannelMetadata = () => gate.promise;
  f.join("101");
  f.state();
  await tick();
  assert.equal((await leave()).details.phase, "idle");
  gate.resolve({ kind: "voice" });
  await tick();
  assert.deepEqual(f.events, []);
  assert.deepEqual(f.warnings, []);
});

for (const policy of ["standing", "manual only", "revoked"]) {
  test("overlapping device handover after manual listen: " + policy, async t => {
    const f = automatic(t, true, policy === "manual only" ? [] : ["101"]);
    const first = f.join("101");
    f.state();
    await tick();
    assert.ok(f.command("unlisten"));
    assert.ok(f.command("listen"));
    await tick();
    assert.equal(f.readers.has(first), true);
    const second = f.join("101", "user_101_second");
    await tick();
    assert.equal(f.readers.has(second), false);
    if (policy === "revoked") assert.ok(f.command("unlisten"));
    f.leave(first);
    await tick();
    assert.equal(f.readers.has(first), false);
    assert.equal(f.readers.has(second), policy === "standing");
    if (policy === "standing") {
      assert.equal(f.notices.filter(text => text.includes("Auto-listening")).length, 2);
      f.room.emit("activeSpeakersChanged", [second]);
      f.frame(second, 321);
      await tick();
      f.room.emit("activeSpeakersChanged", []);
      await tick();
      assert.equal(f.inputs[0].voiceMessage.live.take().readInt16LE(44), 321);
    }
  });
}

test("realtime handover rechecks consent and waits for a fresh notice on a shared meeting call", async t => {
  const frames: number[] = [];
  const sessions: AbortSignal[] = [];
  const f = automatic(t, true, ["101"], async ({ signal }) => {
    sessions.push(signal);
    return { status: "agent-proxy", frame: data => frames.push(data[0]) };
  });
  const first = f.join("101");
  f.state();
  await tick();
  assert.ok((await f.provider.start(f.request)).ok);
  await tick();
  assert.ok(f.command("unlisten"));
  assert.ok(f.command("listen"));
  await tick();
  f.frame(first, 111);
  await tick();
  assert.deepEqual(frames, [111]);
  const notice = Promise.withResolvers<string>();
  f.run.transport.send = async (_, text) => text.includes("Auto-listening") ? notice.promise : "123";
  const second = f.join("101", "user_101_second");
  assert.ok(sessions.at(-1)?.aborted);
  f.leave(first);
  await tick();
  // Only the archive has subscribed to the new device so far.
  f.frame(second, 222);
  await tick();
  assert.deepEqual(frames, [111]);
  notice.resolve("123");
  await tick();
  f.frame(second, 333);
  await tick();
  assert.deepEqual(frames, [111, 333]);
  assert.ok(f.command("unlisten"));
  assert.equal(f.readers.size, 1);
  assert.ok((await f.provider.stop(stop)).ok);
  assert.equal(f.readers.size, 0);
});

for (const reconnect of ["resume", "fresh session", "missing snapshot", "pending identity"]) {
  test("owner leave survives unknown occupancy: " + reconnect, { skip: !sdk }, async t => {
    const f = automatic(t);
    const leave = await ownerLeave(f);
    f.join("101");
    f.state();
    await tick();
    await leave();
    const pending = Promise.withResolvers<boolean>();
    if (reconnect === "pending identity") f.run.transport.voiceHuman = () => pending.promise;
    f.roster.ready(false);
    if (reconnect === "fresh session" || reconnect === "missing snapshot") {
      const row = { user_id: "101", channel_id: "22", connection_id: "one" };
      f.roster.dispatch("READY", { guilds: [reconnect === "fresh session"
        ? { id: "11", voice_states: [row] } : { id: "11", unavailable: true }] });
    }
    f.roster.ready(true);
    await tick();
    f.state();
    pending.resolve(true);
    await tick();
    assert.equal(f.run.share, undefined);
    assert.equal(f.readers.size, 0);
    assert.equal(f.notices.length, 1);
    f.roster.dispatch("GUILD_CREATE", { id: "11", voice_states: [] });
    f.state();
    await tick();
    assert.equal(f.readers.size, 1);
  });
}

test("owner leave suspends occupancy auto-start but a new operator capture stays independent", { skip: !sdk }, async t => {
  const f = automatic(t);
  const leave = await ownerLeave(f);
  f.cfg.transcripts = { autoStart: [{ ...source, whenOccupied: true }] };
  const provider = fluxerMeetings({ config: () => f.cfg, lookup: () => f.run, warn: assert.fail });
  const edges: boolean[] = [];
  let checks = 0;
  f.run.transport.voiceHuman = async () => { checks++; return true; };
  const watch = await provider.watchOccupancy!({ source, onOccupied: () => edges.push(true), onEmpty: () => edges.push(false) });
  assert.ok(watch.ok);
  f.state();
  assert.equal(checks, 1);
  const person = f.join("101");
  await tick();
  assert.ok((await f.provider.start(f.request)).ok);
  await leave();
  await tick();
  assert.deepEqual(edges, [false, true, false]);
  assert.ok((await f.provider.start(f.request)).ok);
  await tick();
  assert.equal(f.readers.size, 1);
  assert.equal(f.notices.filter(s => s.includes("Auto-listening")).length, 1);
  assert.equal(f.run.share.sessionKey, undefined);
  assert.ok((await f.provider.stop(stop)).ok);
  assert.equal(f.run.share, undefined);
  f.leave(person);
  f.state("101", null);
  f.join("101");
  f.state();
  await tick();
  assert.deepEqual(edges, [false, true, false, true]);
  await watch.value.stop();
});

test("operator capture can start after owner leave without reviving automatic conversation", { skip: !sdk }, async t => {
  const f = automatic(t);
  const leave = await ownerLeave(f);
  f.join("101");
  f.state();
  await tick();
  await leave();
  assert.ok((await f.provider.start(f.request)).ok);
  await tick();
  assert.equal(f.notices.filter(s => s.includes("Auto-listening")).length, 1);
  assert.ok((await f.provider.stop(stop)).ok);
  assert.equal(f.readers.size, 0);
});

test("owner leave cancels a source start that is still resolving the room", { skip: !sdk }, async t => {
  const f = automatic(t);
  const leave = await ownerLeave(f);
  f.join("101");
  f.state();
  await tick();
  const gate = Promise.withResolvers<{ kind: string }>();
  f.run.transport.resolveCommunityChannelMetadata = () => gate.promise;
  const start = f.provider.start(f.request);
  await tick();
  await leave();
  gate.resolve({ kind: "voice" });
  assert.equal((await start).ok, false);
  assert.equal(f.run.share, undefined);
});

test("failed membership verification after resume is not proof of vacancy", { skip: !sdk }, async t => {
  const f = automatic(t);
  const leave = await ownerLeave(f);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  f.join("101");
  f.state();
  await tick();
  await leave();
  f.roster.ready(false);
  f.run.transport.voiceHuman = async () => undefined;
  f.roster.ready(true);
  await tick();
  t.mock.timers.tick(1000);
  await tick();
  f.run.transport.voiceHuman = async () => true;
  f.state("102");
  await tick();
  assert.equal(f.run.share, undefined);
});

test("owner leave cancels a source start that waited for account registration", { skip: !sdk }, async t => {
  const f = automatic(t);
  const leave = await ownerLeave(f);
  const resolving = Promise.withResolvers<void>();
  const key = Promise.withResolvers<string>();
  let registered = false;
  const provider = fluxerMeetings({
    config: () => f.cfg, lookup: () => registered ? f.run : undefined, bridge: f.bridge, warn: assert.fail,
    sessionKey: () => { resolving.resolve(); return key.promise; },
  });
  const start = provider.start({ ...f.request, startupWaitMs: 5000 });
  registered = true;
  f.join("101");
  await resolving.promise;
  await leave();
  key.resolve("channel-key");
  assert.equal((await start).ok, false);
  assert.equal(f.events.includes("join"), false);
  assert.equal(f.readers.size, 0);
});

for (const borrowed of [false, true]) {
  test("meeting respects the original deadline on a " + (borrowed ? "borrowed" : "meeting-only") + " call", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fixture(t, borrowed);
    Object.assign(f.cfg.channels[channel].accounts.demo.voiceCall, { maxDurationMinutes: 45 });
    f.join("101");
    if (borrowed) {
      await f.borrow();
      t.mock.timers.tick(25 * 60_000);
    }
    assert.equal((await f.provider.start(f.request)).ok, true);
    await tick();
    const call = f.run.share.call;
    t.mock.timers.tick((borrowed ? 20 : 45) * 60_000 - 1);
    assert.equal(call.status().phase, "joined");
    assert.equal(f.readers.size, 1);
    t.mock.timers.tick(1);
    await tick();
    assert.equal(call.signal.aborted, true);
    assert.equal(f.readers.size, 0);
    assert.equal(f.events.filter(event => event === "leave").length, 1);
    assert.equal(f.events.filter(event => event === "stopped").length, 1);
    assert.equal(f.run.meeting, undefined);
  });
}

test("two automatic speakers can opt out independently of a third meeting-only track", { skip: !sdk }, async t => {
  const ids = ["101", "102"];
  const f = automatic(t, true, ids, undefined, ids);
  const a = f.join("101"), b = f.join("102");
  f.join("103");
  f.state();
  await tick();
  assert.ok((await f.provider.start(f.request)).ok);
  await tick();
  assert.equal(f.events.filter(e => e === "join").length, 1);
  assert.equal(f.readers.size, 3);
  assert.equal(f.notices.filter(text => text.includes("Auto-listening")).length, 2);
  assert.ok(f.command("unlisten", "101"));
  assert.equal(f.readers.size, 3);
  assert.ok((await f.provider.stop(stop)).ok);
  assert.equal(f.readers.has(a), false);
  assert.equal(f.readers.has(b), true);
  assert.equal(f.readers.size, 1);
  assert.ok(f.command("unlisten", "102"));
  assert.equal(f.readers.size, 0);
});
