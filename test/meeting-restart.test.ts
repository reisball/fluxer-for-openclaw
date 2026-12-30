import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { resolveChannelAccount } from "../src/channel.ts";
import { channel } from "../src/identity.ts";
import { microphone, type CaptureOptions } from "../src/live-voice.ts";
import { meetingQueue } from "../src/meeting-audio.ts";
import { meetingRoster } from "../src/meeting-occupancy.ts";
import { fluxerMeetings } from "../src/meeting-transcripts.ts";

const source = { providerId: "fluxer-voice", accountId: "demo", guildId: "11", channelId: "22" };
const config = {
  transcripts: { autoStart: [{ ...source, whenOccupied: true }] },
  channels: { [channel]: { accounts: { demo: {
    origin: "https://example.test", token: "fixture", enabled: true,
    access: { communityIds: ["11"], channelIds: ["22"] },
    voiceCall: { enabled: true, agentId: "demo", communityId: "11", channelId: "22", mediaOrigin: "wss://rtc.invalid" },
  } } } },
};
function account() {
  const life = new AbortController();
  const roster = meetingRoster(source);
  roster.ready(true);
  return { account: resolveChannelAccount(config, "demo"), ready: true, roster, life,
    transport: { signal: life.signal, botId: "44", voiceHuman: async (): Promise<boolean | undefined> => true },
    occupied(yes: boolean) {
      roster.dispatch("VOICE_STATE_UPDATE", { guild_id: "11", user_id: "33", channel_id: yes ? "22" : null });
    } };
}
for (const initial of [true, false]) test("watch survives account restart, previously occupied: " + initial, async () => {
  const available = new EventEmitter();
  const edges: boolean[] = [];
  let run = account();
  const watch = new AbortController();
  const provider = fluxerMeetings({ config: () => config, lookup: () => run as any, warn: assert.fail, available });
  run.occupied(initial);
  const started = await provider.watchOccupancy!({ source, abortSignal: watch.signal,
    onOccupied: () => edges.push(true), onEmpty: () => edges.push(false) });
  assert.ok(started.ok);
  await tick();
  assert.equal(edges.at(-1), initial);
  run.life.abort();
  run.roster.ready(false);
  assert.equal(edges.at(-1), false);
  const old = run;
  run = account();
  run.occupied(true);
  available.emit("demo");
  old.occupied(true);
  await tick();
  assert.equal(edges.at(-1), true);
  run.occupied(false);
  assert.equal(edges.at(-1), false);
  if (initial) watch.abort();
  else await started.value.stop();
  assert.equal(available.listenerCount("demo"), 0);
  run.occupied(true);
  await tick();
  assert.equal(edges.at(-1), false);
  run.life.abort();
});

test("unknown membership can recover without a new connection", async () => {
  const run = account();
  const seen: boolean[] = [];
  let attempts = 0;
  run.transport.voiceHuman = async () => ++attempts > 1 ? true : undefined;
  const provider = fluxerMeetings({ config: () => config, lookup: () => run as any, warn: assert.fail });
  const result = await provider.watchOccupancy!({ source,
    onOccupied: () => seen.push(true), onEmpty: () => seen.push(false) });
  assert.ok(result.ok);
  run.occupied(true);
  await tick();
  assert.deepEqual(seen, [false]);
  await new Promise(resolve => setTimeout(resolve, 1200));
  assert.deepEqual(seen, [false, true]);
  await result.value.stop();
  run.life.abort();
});

test("a local meeting unsubscribe doesn't cancel a still pending conversation", async () => {
  const sub = new AbortController(), meeting = new AbortController();
  const pub = { sid: "1", source: 2, kind: 1, setSubscribed() {} };
  const person = { identity: "user_33_one", trackPublications: new Map([["mic", pub]]) };
  const room = Object.assign(new EventEmitter(), { remoteParticipants: new Map([[person.identity, person]]) });
  const rtc = { TrackSource: { SOURCE_MICROPHONE: 2 }, TrackKind: { KIND_AUDIO: 1 } };
  let activate!: () => void;
  const options: CaptureOptions = { deferSubscription: subscribe => { activate = subscribe; } };
  const listen = microphone(room as any, rtc as any);
  try {
    listen("33", meeting.signal, assert.fail, assert.fail, { meeting: true });
    listen("33", sub.signal, assert.fail, () => sub.abort(), options);
    meeting.abort();
    room.emit("trackUnsubscribed", {}, pub, person);
    activate();
    assert.equal(sub.signal.aborted, false);
    room.emit("trackUnsubscribed", {}, pub, person);
    assert.equal(sub.signal.aborted, true);
  } finally { sub.abort(); meeting.abort(); }
});

test("faster STT does not reorder submitted clips; a failed clip does not block the rest", async () => {
  const pending = Promise.withResolvers<string>();
  const session = { sessionId: "meeting", source, startedAt: new Date().toISOString() };
  const words: string[] = [];
  let warnings = 0;
  const queue = meetingQueue({ session, onUtterance: item => { words.push(item.text); } },
    async slot => { if (!slot) return pending.promise; if (slot === 1) throw Error(); return "third"; }, () => warnings++);
  for (let i = 0; i < 3; i++) queue.submit(String(i + 10), { startedAt: i * 10, durationMs: 10, bytes: Buffer.of(0) });
  await tick();
  assert.deepEqual(words, []);
  pending.resolve("first");
  await queue.stop(true);
  assert.deepEqual(words, ["first", "third"]);
  assert.equal(warnings, 1);
});
