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

for (const invited of [false, true])
for (const mode of ["agent-proxy", "bidi"] as const) test("native SDK media and routing: " + mode + (invited ? " invited" : ""), async t => {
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
    assert.match(input.sessionKey, invited ? /demo-23$/ : /demo-22$/);
    assert.equal(input.runContext.groupId, "22");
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
    linked: invited ? { channelId: "23", sessionKey: "agent:demo:fluxer-for-openclaw:channel:demo-23", check() {}, async verify() {} } : undefined,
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

test("a silent turn, yield or temporary agent error does not disconnect the speaker", async t => {
  try { import.meta.resolve("openclaw/plugin-sdk/routing"); }
  catch { return t.skip("Requires the OpenClaw peer SDK"); }
  const sdk = await import("openclaw/plugin-sdk/realtime-voice" as string).catch(() => undefined);
  if (!sdk?.createRealtimeVoiceSessionHarness || !sdk.resolveRealtimeVoiceSessionPolicy ||
      !sdk.resolveConfiguredRealtimeVoiceProviderAsync) return;
  for (const mode of ["agent-proxy", "bidi"] as const) {
    const ctrl = new AbortController();
    t.after(() => ctrl.abort());
    let bridge: any;
    const replies: string[] = [];
    let complete = Promise.withResolvers<void>();
    let turn = 0;
    const start = realtimeStart({
      config: () => ({ agents: { list: [{ id: "demo" }] }, bindings: [
        { agentId: "demo", match: { channel, accountId: "demo" } },
      ], talk: { realtime: { provider: "fixture" } } } as any),
      async run() {
        if (++turn === 1) return { payloads: [] };
        if (turn === 2) return { payloads: [], meta: { yielded: true } };
        if (turn === 3) throw new Error("private diagnostic");
        return { payloads: [{ text: "recovered" }] };
      },
    }, [{ id: "fixture", isConfiguredAsync: async () => true, createBridge(opts: any) {
      bridge = opts;
      return { async connect() { opts.onReady(); }, close() {},
        submitToolResult(_: string, result: any) { replies.push(result.text); complete.resolve(); } };
    } }]);
    await start({ account, channelId: "22", guildId: "11", userId: "33", agentId: "demo",
      signal: ctrl.signal, behavior: { liveVoiceMode: mode, liveVoiceOutput: "text" },
      failed() { ctrl.abort(); complete.resolve(); }, post(text) { replies.push(text); complete.resolve(); } });
    for (let i = 0; i < 4; i++) {
      complete = Promise.withResolvers<void>();
      const timer = setTimeout(() => complete.reject(new Error("Missing turn")), 2500);
      if (mode === "agent-proxy") bridge.onTranscript("user", "question " + i, true);
      else bridge.onToolCall({ callId: String(i), name: "openclaw_agent_consult", args: { question: "question " + i } });
      try { await complete.promise; } finally { clearTimeout(timer); }
      assert.equal(ctrl.signal.aborted, false, mode + " turn " + i);
    }
    assert.equal(replies.length, 4);
    assert.match(replies[1], /working|background/i);
    assert.ok(!replies.join(" ").includes("private diagnostic"));
    assert.equal(replies[3], "recovered");
  }
});

for (const [mode, brain] of [
  ["agent-proxy", undefined], ["bidi", undefined], ["bidi", "none"], ["agent-proxy", "none"],
] as const) test("gateway relay: native delegation in " + mode + " / " + (brain ?? "default"), async t => {
  const sdk = await import("openclaw/plugin-sdk/realtime-voice" as string).catch(() => undefined);
  const capabilities = { handlesAgentConsult: true };
  const expected = sdk?.resolveRealtimeVoiceSessionPolicy?.({
    cfg: {}, capabilities, configuredToolPolicy: brain === "none" ? "none" : undefined, agentId: "demo", isAgentProxy: mode === "agent-proxy", requireWakeName: false,
  });
  if (!expected?.handlesAgentConsult || !sdk.createRealtimeVoiceSessionHarness ||
      !sdk.resolveConfiguredRealtimeVoiceProviderAsync) return; // older hosts: batch or non-native providers only
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const model = "gpt-live-1.1-codex";
  const config = { agents: { list: [{ id: "demo" }] }, bindings: [
    { agentId: "demo", match: { channel, accountId: "demo" } },
  ], talk: { realtime: { provider: "fixture", model, brain } } };
  let bridge: any;
  let runs = 0;
  const posts: string[] = [];
  const start = realtimeStart({ config: () => config as any, async run(input) {
    runs++;
    assert.equal(input.runContext.senderId, "33");
    assert.equal(input.runContext.groupId, "22");
    assert.equal(input.message, "delegated");
    assert.deepEqual(input.toolsAllow, expected.consultToolsAllow);
    assert.equal(input.deliver, false);
    return { payloads: [{ text: "result" }] };
  } }, [{ id: "fixture", capabilities, defaultModel: "other",
    async resolveConfigAsync({ rawConfig, surface }: any) {
      assert.equal(surface, "gateway-relay");
      return rawConfig;
    },
    isConfiguredAsync: async () => true,
    createBridge(opts: any) {
      bridge = opts;
      return { async connect() { opts.onReady(); }, close() {} };
    },
  }]);
  await start({ account, channelId: "22", guildId: "11", userId: "33", agentId: "demo",
    signal: ctrl.signal, behavior: { liveVoiceMode: mode, liveVoiceOutput: "text" },
    failed: assert.fail, post(text) { posts.push(text); } });
  assert.equal(bridge.providerConfig.model, model);
  assert.equal(bridge.autoRespondToAudio, true);
  assert.doesNotMatch(bridge.instructions, /openclaw_agent_consult/);
  assert.deepEqual(bridge.tools, []);
  bridge.onTranscript("user", "hello", true);
  await new Promise(resolve => setTimeout(resolve, 180)); // past the forced talkback debounce
  assert.equal(runs, 0);
  const answer = await bridge.runAgentConsult({ prompt: "delegated" });
  if (brain === "none") assert.match(answer.text, /disabled/);
  else assert.deepEqual(answer, { text: "result" });
  bridge.onTranscript("assistant", "spoken", true);
  assert.deepEqual(posts, ["spoken"]);
  ctrl.abort();
  await assert.rejects(bridge.runAgentConsult({ prompt: "late" }));
  assert.equal(runs, brain === "none" ? 0 : 1);
});

test("brain none prevents forced agent routing before opening audio", async () => {
  const sdk = await import("openclaw/plugin-sdk/realtime-voice" as string).catch(() => undefined);
  if (!sdk?.createRealtimeVoiceSessionHarness || !sdk.resolveRealtimeVoiceSessionPolicy ||
      !sdk.resolveConfiguredRealtimeVoiceProviderAsync) return;
  const start = realtimeStart({
    config: () => ({ agents: { list: [{ id: "demo" }] }, bindings: [
      { agentId: "demo", match: { channel, accountId: "demo" } },
    ], talk: { realtime: { provider: "fixture", brain: "none" } } } as any),
    run: assert.fail,
  }, [{ id: "fixture", isConfiguredAsync: async () => true, createBridge: assert.fail }]);
  await assert.rejects(start({ account, channelId: "22", guildId: "11", userId: "33", agentId: "demo",
    signal: new AbortController().signal, behavior: { liveVoiceMode: "agent-proxy" },
    failed: assert.fail, post: assert.fail, stream: assert.fail }), /requires agent delegation/);
});

for (const scenario of ["switch", "failed", "abort", "cancel", "tool", "text"] as const) {
  test("talk_voice: " + scenario, async t => {
    const sdk = await import("openclaw/plugin-sdk/realtime-voice" as string).catch(() => undefined);
    if (!sdk?.registerRealtimeVoiceSelection || !sdk.createRealtimeVoiceSessionHarness ||
        !sdk.resolveRealtimeVoiceSessionPolicy || !sdk.resolveConfiguredRealtimeVoiceProviderAsync) return;
    const ctrl = new AbortController();
    t.after(() => ctrl.abort());
    const cancel = new AbortController();
    const bridges: any[] = [];
    const events: string[] = [];
    let owner: any, bound: any;
    const calls: string[] = [];
    const started = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    const start = realtimeStart({
      config: () => ({ agents: { list: [{ id: "demo" }] }, bindings: [
        { agentId: "demo", match: { channel, accountId: "demo" } },
      ], talk: { realtime: { provider: "fixture", model: "test", speakerVoice: "a" } } } as any),
      registerSelection(input) {
        owner = input;
        const handle = sdk.registerRealtimeVoiceSelection(input);
        return {
          bindRun(binding) {
            bound = binding;
            const release = handle.bindRun(binding);
            return () => { bound = undefined; release(); };
          },
          unregister() { events.push("unregistered"); handle.unregister(); },
        };
      },
      async run(input) {
        calls.push(input.runId);
        assert.equal(input.runId, bound.runId);
        assert.equal(input.sessionKey, owner.sessionKey);
        assert.equal(input.agentId, owner.agentId);
        assert.equal(input.runContext.senderId, "33");
        assert.notEqual(input.runId, owner.voiceSessionId);
        assert.deepEqual(owner.read().voices, ["a", "b"]);
        try {
          await owner.changeVoice("b", { assertCurrent: bound.assertCurrent, signal: input.abortSignal });
          assert.equal(owner.read().voice, "b");
          events.push("switched");
        } catch {
          events.push("rejected");
        }
        return { payloads: [{ text: "answer" }] };
      },
    }, [{ id: "fixture", isConfiguredAsync: async () => true,
      capabilities: { handlesAgentConsult: scenario !== "tool", voicesByModel: { test: ["a", "b"] } },
      createBridge(opts: any) {
        const voice = opts.providerConfig.speakerVoice;
        bridges.push(opts);
        return {
          async connect() {
            if (voice === "a") return opts.onReady();
            assert.equal(opts.providerConfig.voice, "b");
            started.resolve();
            if (scenario === "failed") return opts.onError(new Error("provider offline"));
            if (scenario === "switch" || scenario === "tool" || scenario === "text") opts.onReady();
          },
          close(options: any) { events.push(voice + ":" + (options?.disposition ?? "closed")); },
          setMediaTimestamp() {}, sendAudio() { events.push("audio:" + voice); },
          sendUserMessage(text: string) { assert.match(text, /answer/); events.push("spoken:" + voice); finished.resolve(); },
          submitToolResult() { events.push("stale result"); },
        };
      },
    }]);
    const call = await start({ account, channelId: "22", guildId: "11", userId: "33", agentId: "demo",
      signal: ctrl.signal, behavior: { liveVoiceMode: scenario === "tool" ? "bidi" : "agent-proxy", liveVoiceOutput: scenario === "text" ? "text" : "call" },
      failed() { events.push("failed"); }, post(text) { events.push("post:" + text); },
      stream: async () => ({ write() { events.push("write"); }, clear() { events.push("clear"); } }),
    });
    assert.match(call.status, / · a$/);
    const timeout = setTimeout(() => started.reject(new Error("No replacement")), 2000);
    const result = scenario === "tool"
      ? bridges[0].onToolCall({ name: "openclaw_agent_consult", callId: "c", args: { question: "switch" } })
      : bridges[0].runAgentConsult({ prompt: "switch", signal: cancel.signal });
    try { await started.promise; } finally { clearTimeout(timeout); }
    if (scenario === "abort" || scenario === "cancel") {
      (scenario === "abort" ? ctrl : cancel).abort();
      await assert.rejects(result);
      bridges[1].onReady();
      await tick();
      assert.ok(events.includes("rejected"));
      assert.ok(events.includes("b:closed"));
      assert.ok(!events.includes("switched"));
    } else if (scenario === "failed") {
      await result;
      assert.deepEqual(events, ["b:closed", "rejected"]);
      assert.match(call.status, / · a$/);
      call.frame(new Int16Array(480));
      assert.equal(events.at(-1), "audio:a");
    } else if (scenario === "text") {
      await result;
      assert.deepEqual(events, ["a:detach", "switched", "post:answer"]);
    } else {
      await result;
      await Promise.race([finished.promise, new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new Error("handoff timed out")), 1000);
        t.after(() => clearTimeout(timer));
      })]);
      bridges[0].onAudio(Buffer.alloc(480));
      bridges[0].onClose();
      bridges[1].onTranscript("assistant", "answer", true);
      bridges[1].onAudio(Buffer.alloc(480));
      call.frame(new Int16Array(480));
      assert.deepEqual(events, ["clear", "a:detach", "switched", "spoken:b", "write", "audio:b"]);
      assert.match(call.status, / · b$/);
    }
    if (scenario === "tool") assert.doesNotMatch(bridges[0].instructions, /list or change/);
    else assert.match(bridges[0].instructions, /list or change/);
    assert.equal(bound, undefined);
    assert.equal(calls.length, 1);
    ctrl.abort();
    assert.equal(events.filter(x => x === "unregistered").length, 1);
    assert.throws(owner.assertCurrent);
  });
}
