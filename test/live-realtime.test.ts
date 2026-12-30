import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { resolveAccount } from "../src/channel.ts";
import { liveIngress } from "../src/live-ingress.ts";
import { realtimeStart } from "../src/live-realtime.ts";

const channel = "fluxer-for-openclaw";
const account = resolveAccount({ channels: { [channel]: { accounts: { demo: {
  enabled: true, origin: "https://fluxer.example", token: "fixture",
  access: { communityIds: ["11"], channelIds: ["22"] },
  behavior: { voiceCall: { mode: "agent-proxy" } },
  voiceCall: { enabled: true, agentId: "demo", communityId: "11", channelId: "22",
    mediaOrigin: "wss://rtc.invalid", microphone: { enabled: true, allowFrom: ["33"] } },
} } } } }, {}, "demo");

test("realtime: only an admitted speaker may opt in; revoke while connecting prevents subscription", async () => {
  const events: string[] = [];
  const ctrl = new AbortController();
  const waiting = Promise.withResolvers<void>();
  let consent: AbortSignal | undefined;
  const call = { signal: ctrl.signal, listen(...args: any[]) {
    args[4].deferSubscription(() => events.push("subscribe"));
  } };
  const bot = { signal: ctrl.signal, botId: "44", async send(_: string, text: string) { events.push(text); } };
  const receive = liveIngress(bot as any, account, () => account, () => call, assert.fail, assert.fail,
    async input => {
      consent = input.signal;
      events.push(input.behavior.liveVoiceMode!);
      await waiting.promise;
      return { status: "demo", frame: assert.fail };
    })!;
  const send = (id: string, cmd: string, senderId = "33") => receive({ id, guildId: "11", channelId: "22",
    senderId, senderIsBot: false, mentionedIds: ["44"], text: "<@44> /" + cmd } as any);
  assert.equal(send("1", "listen", "55"), false);
  assert.equal(send("2", "listen"), true);
  assert.deepEqual(events, ["agent-proxy"]);
  send("3", "unlisten");
  waiting.resolve();
  await tick();
  assert.ok(consent?.aborted);
  assert.ok(!events.includes("subscribe"));
  send("4", "voice status");
  await tick();
  assert.match(events.at(-1)!, /agent-proxy.*off/);
  ctrl.abort();
});

for (const mode of ["agent-proxy", "bidi"] as const) test("native SDK media and routing: " + mode, async t => {
  try { import.meta.resolve("openclaw/plugin-sdk/routing"); }
  catch { return t.skip("Requires the OpenClaw peer SDK"); }
  const cfg: any = { agents: { list: [{ id: "demo" }] }, bindings: [{ agentId: "demo", match: {
    channel, accountId: "demo", peer: { kind: "channel", id: "22" },
  } }], talk: { realtime: { provider: "fixture", providers: { fixture: { model: "test", speakerVoice: "central" } } } } };
  let bridge: any;
  const events: string[] = [];
  const answered = Promise.withResolvers<void>();
  const start = realtimeStart({ config: () => cfg, async run(input) {
    events.push(input.message);
    assert.equal(input.runContext.senderId, "33");
    assert.equal(input.messageChannel, channel);
    assert.match(input.sessionKey, /demo-22$/);
    assert.equal(input.deliver, false);
    return { payloads: [{ text: "answer" }] };
  } }, [{ id: "fixture", isConfiguredAsync: async () => true, createBridge(opts: any) {
    bridge = opts;
    return {
      async connect() { opts.onReady(); }, close() { events.push("close"); },
      setMediaTimestamp(ms: number) { assert.equal(ms, 10); },
      sendAudio(b: Buffer) { assert.equal(b.length, 480); events.push("pcm"); },
      sendUserMessage(text: string) { assert.match(text, /answer/); answered.resolve(); },
      submitToolResult(id: string, result: any) {
        assert.equal(id, "call"); assert.equal(result.text, "answer"); answered.resolve();
      },
    };
  } }]);
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const input = { account, channelId: "22", guildId: "11", userId: "33", agentId: "demo",
    behavior: { liveVoiceMode: mode, showLiveTranscript: true, liveSpeakerVoice: "local", liveVoiceOutput: "both" as const },
    signal: ctrl.signal, failed() { events.push("failed"); ctrl.abort(); },
    post(text: string) { events.push(text); },
    stream: async () => ({ write() { events.push("write"); }, clear() { events.push("clear"); } }),
  };
  const sdk = await import("openclaw/plugin-sdk/realtime-voice" as string).catch(() => undefined);
  if (!sdk?.createRealtimeVoiceSessionHarness || !sdk.resolveRealtimeVoiceSessionPolicy ||
      !sdk.resolveConfiguredRealtimeVoiceProviderAsync) {
    await assert.rejects(start(input));
    assert.deepEqual(events, []);
    return;
  }
  const call = await start(input);
  assert.equal(bridge.providerConfig.speakerVoice, "local");
  assert.equal(bridge.providerConfig.model, "test");
  assert.equal(bridge.autoRespondToAudio, mode === "bidi");
  call.frame(new Int16Array(480));
  bridge.onTranscript("user", "partial", false);
  bridge.onTranscript("user", "question", true);
  if (mode === "bidi") bridge.onToolCall({ callId: "call", name: "openclaw_agent_consult", args: { question: "question" } });
  const timeout = setTimeout(() => answered.reject(new Error("Missing agent result: " + events)), 2000);
  try { await answered.promise; } finally { clearTimeout(timeout); }
  bridge.onTranscript("assistant", "answer", true);
  bridge.onAudio(Buffer.alloc(480));
  bridge.onClearAudio("barge-in");
  ctrl.abort();
  bridge.onTranscript("user", "late", true);
  bridge.onAudio(Buffer.alloc(480));
  assert.deepEqual(events, ["pcm", "question", "question", "answer", "write", "clear", "close"]);
});
