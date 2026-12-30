import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { resolveAccount } from "../src/channel.ts";
import { liveIngress } from "../src/live-ingress.ts";
import { callSettings, speakers } from "../src/share-call.ts";
import { realtimeStart, type RealtimeStart } from "../src/live-realtime.ts";
import { roomStream } from "../src/room-stream.ts";
import type { Stream } from "../src/live-stream.ts";

const channel = "fluxer-for-openclaw";
function account(mode = "stt-tts", allowFrom = ["33", "34"]) {
  return resolveAccount({ channels: { [channel]: { accounts: { demo: {
    enabled: true, origin: "https://fluxer.example", token: "fixture",
    access: { communityIds: ["11"], channelIds: ["22"] },
    behavior: { voiceCall: { mode } },
    voiceCall: { enabled: true, agentId: "demo", communityId: "11", channelId: "22",
      mediaOrigin: "wss://rtc.invalid", microphone: { enabled: true, multiSpeaker: true, allowFrom } },
  } } } } }, {}, "demo");
}

test("multiple speakers require a distinct set of human IDs pinned at join", () => {
  for (const invalid of [[], ["*"], ["1", "1"], ["1", "0"]])
    assert.equal(callSettings(account("stt-tts", invalid), "demo"), undefined);
  const a = account();
  const settings = callSettings(a, "demo")!;
  a.voiceCall!.microphone!.allowFrom!.push("99");
  assert.deepEqual(speakers(settings), ["33", "34"]);
});

function room(ctrl: AbortController, mode = "stt-tts", realtime?: RealtimeStart) {
  const a = account(mode);
  const tracks = new Map<string, any>(), inputs: any[] = [];
  const call = { signal: ctrl.signal, listen(user: string, signal: AbortSignal,
    emit: any, fail: () => void, options: any) {
    options.deferSubscription(() => tracks.set(user, { signal, emit, fail, options }));
  } };
  const bot = { signal: ctrl.signal, botId: "44", async send() { return "11"; } };
  const receive = liveIngress(bot as any, a, () => a, () => call, m => inputs.push(m),
    assert.fail, realtime)!;
  const send = (id: string, senderId: string, cmd = "listen", senderIsBot = false) =>
    receive({ id, guildId: "11", channelId: "22", senderId, senderIsBot,
      mentionedIds: ["44"], text: "<@44> /" + cmd } as any);
  return { send, inputs, tracks };
}

test("stt-tts opt-ins, command ordering, queued speech and disconnects are per person", () => {
  const ctrl = new AbortController();
  try {
    const { send, inputs, tracks } = room(ctrl);
    assert.equal(send("100", "99"), false);
    assert.equal(send("100", "34", "listen", true), false);
    assert.equal(send("99", "33"), true);
    assert.deepEqual([...tracks.keys()], ["33"]);
    assert.equal(send("80", "34"), true);
    const a = tracks.get("33"), b = tracks.get("34");
    const clip = (n: number) => ({ bytes: Buffer.of(n), startedAt: 1, durationMs: 10 });
    a.emit(clip(1)); b.emit(clip(2));
    assert.deepEqual(inputs.map(m => m.senderId), ["33", "34"]);
    send("100", "33", "unlisten");
    a.emit(clip(3));
    assert.equal(inputs.length, 2);
    assert.equal(inputs[0].voiceMessage.live.take(), undefined);
    assert.deepEqual(inputs[1].voiceMessage.live.take(), Buffer.of(2));
    send("101", "33");
    a.fail();
    b.fail();
    assert.equal(b.signal.aborted, true);
    assert.equal(tracks.get("33").signal.aborted, false);
  } finally { ctrl.abort(); }
});

for (const mode of ["agent-proxy", "bidi"]) test(mode + ": inputs and provider loss are independent", async () => {
  const ctrl = new AbortController();
  try {
    const got: string[] = [];
    const { send, tracks } = room(ctrl, mode, async input => {
      assert.equal(input.behavior.liveVoiceMode, mode);
      return { status: mode, frame(data) { got.push(input.userId + ":" + data[0]); } };
    });
    send("20", "33"); send("21", "34");
    await tick();
    const a = tracks.get("33"), b = tracks.get("34");
    a.options.realtimeFrame(Int16Array.of(7));
    a.fail();
    b.options.realtimeFrame(Int16Array.of(8));
    assert.deepEqual(got, ["33:7", "34:8"]);
    assert.equal(a.signal.aborted, true);
    assert.equal(b.signal.aborted, false);
    ctrl.abort();
    assert.equal(b.signal.aborted, true);
  } finally { ctrl.abort(); }
});

test("one publication serializes replies, independent clear and last-consent teardown", async () => {
  const events: number[] = [];
  const a = new AbortController(), b = new AbortController();
  let opens = 0, closed = 0;
  const drain = Promise.withResolvers<void>();
  const open = roomStream(async signal => {
    opens++;
    signal.addEventListener("abort", () => closed++);
    return { write: pcm => { events.push(pcm[0]); }, clear: () => { events.push(-1); },
      drain: () => drain.promise };
  });
  const [x, y] = await Promise.all([open(a.signal, assert.fail), open(b.signal, assert.fail)]);
  assert.equal(opens, 1);
  x.write(Buffer.of(1, 0)); y.write(Buffer.of(2, 0)); y.clear();
  y.write(Buffer.of(3, 0)); x.write(Buffer.of(4, 0));
  x.endTurn!(); y.endTurn!();
  assert.deepEqual(events, [1, 4]);
  drain.resolve();
  await tick();
  assert.deepEqual(events, [1, 4, 3]);
  x.write(Buffer.of(5, 0)); y.write(Buffer.of(6, 0));
  a.abort(); x.write(Buffer.of(7, 0));
  assert.deepEqual(events, [1, 4, 3, 5, -1, 6]);
  assert.equal(closed, 0);
  b.abort();
  assert.equal(closed, 1);
});

test("revoking a speaker during publication startup keeps the other speaker", async () => {
  const ready = Promise.withResolvers<Awaited<ReturnType<Stream>>>();
  const open = roomStream(() => ready.promise);
  const a = new AbortController(), b = new AbortController();
  const first = open(a.signal, assert.fail), second = open(b.signal, assert.fail);
  a.abort();
  await assert.rejects(first);
  ready.resolve({ write() {}, clear() {} });
  await second;
  b.abort();
});

test("native realtime consult routes each speaker to the same room with distinct sender IDs", async t => {
  const sdk = await import("openclaw/plugin-sdk/realtime-voice" as string).catch(() => undefined);
  if (!sdk) return t.skip("Requires the OpenClaw peer SDK");
  if (!sdk.createRealtimeVoiceSessionHarness || !sdk.resolveRealtimeVoiceSessionPolicy ||
      !sdk.resolveConfiguredRealtimeVoiceProviderAsync) return;
  const cfg: any = { agents: { list: [{ id: "demo" }] }, bindings: [{ agentId: "demo", match: {
    channel, accountId: "demo", peer: { kind: "channel", id: "22" },
  } }], talk: { realtime: { provider: "fixture", providers: { fixture: { model: "test" } } } } };
  const runs: any[] = [], bridges: any[] = [];
  const start = realtimeStart({ config: () => cfg, async run(input) {
    runs.push(input);
    return { payloads: [{ text: "answer" }] };
  } }, [{ id: "fixture", isConfiguredAsync: async () => true, createBridge(opts: any) {
    bridges.push(opts);
    return { async connect() { opts.onReady(); }, close() {}, sendUserMessage() {},
      sendAudio() {}, setMediaTimestamp() {}, submitToolResult() {} };
  } }]);
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const a = account("bidi");
  for (const userId of ["33", "34"]) {
    await start({ account: a, channelId: "22", guildId: "11", userId, agentId: "demo",
      signal: ctrl.signal, behavior: { liveVoiceMode: "bidi", liveVoiceOutput: "text" },
      failed: assert.fail, post() {} });
  }
  await Promise.all(bridges.map((b, i) => b.onToolCall({ callId: "c" + i,
    name: "openclaw_agent_consult", args: { question: "question" + i } })));
  await tick();
  assert.deepEqual(runs.map(r => [r.runContext.senderId, r.message]).sort(),
    [["33", "question0"], ["34", "question1"]]);
  assert.equal(runs[0].sessionKey, runs[1].sessionKey);
});
