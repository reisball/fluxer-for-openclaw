import { SpeechDecision } from "../../src/live-floor.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { liveIngress } from "../../src/live-ingress.ts";
import { createInboundQueue, dispatchInbound, resolveAccount } from "../../src/channel.ts";
import { liveWav } from "../../src/live-output.ts";
import { nativeToneWav } from "../fixtures/voice.ts";

const wav = nativeToneWav();
const voice = { id: "101", channelId: "22", guildId: "11", senderId: "33",
  senderIsBot: false, text: "", mentionedIds: [] };

function pipeline() {
  const cfg = { channels: { "fluxer-for-openclaw": { accounts: { fixture: {
    enabled: true, origin: "https://fluxer.example", token: "test-hidden",
    access: { communityIds: ["11"], channelIds: ["22"] },
    voiceCall: { enabled: true, communityId: "11", channelId: "22", agentId: "voice-agent",
      mediaOrigin: "wss://rtc.example", microphone: { enabled: true, allowFrom: ["33"] } },
    behavior: { requireMention: false, voiceCall: { input: { showTranscript: true } } },
  } } } } };
  const account = resolveAccount(cfg);
  const controller = new AbortController();
  const sent: unknown[][] = [];
  const transport = {
    botId: "44", signal: controller.signal, typing: async () => {},
    send: async (...args: unknown[]) => { sent.push(args); return "999"; },
  };
  const ctx = { account, cfg, channelRuntime: {
    routing: { resolveAgentRoute: () => ({ agentId: "voice-agent", sessionKey: "agent:voice-agent:fluxer-for-openclaw:channel:22", matchedBy: "binding.peer" }) },
    inbound: { buildContext: facts => facts, dispatch: async () => {} },
    text: { chunkText: text => [text] },
  } };
  return { account, controller, sent, ctx, transport, log: () => {} };
}

test("a live clip cannot follow another agent binding on the same account", async () => {
  const p = pipeline();
  p.ctx.channelRuntime.routing.resolveAgentRoute = () => ({
    agentId: "other", matchedBy: "binding.peer", sessionKey: "other-session",
  });
  let read = false;
  const live = { startedAt: 1, durationMs: 1000, signal: p.controller.signal, take() { read = true; return wav; } };
  await dispatchInbound(p.ctx, p.transport, { ...voice, voiceMessage: { live } }, p.log, undefined, async () => ({ text: "test" }));
  assert.equal(read, false);
  assert.deepEqual(p.sent, []);
});

test("plain final text uses scoped synthesis and cancelled synthesis cannot yield audio", async () => {
  const controller = new AbortController();
  const request = { text: "short", agentId: "demo", accountId: "named", cfg: {} };
  const result = await liveWav(request, controller.signal, {}, 5, undefined, async input => {
    assert.deepEqual(input, { ...request, channel: "fluxer-for-openclaw", timeoutMs: 45000 });
    return { success: true, audioBuffer: wav };
  });
  assert.equal(result.readUInt32LE(24), 24000);
  assert.equal(result.length, 48044);
  assert.ok(result.subarray(44).some(byte => byte));
  await assert.rejects(liveWav(request, controller.signal, {}, 5, undefined, async () => {
    controller.abort();
    return { success: true, audioBuffer: wav };
  }), { name: "AbortError" });
});

async function speechFile(t) {
  const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const root = await mkdtemp(join(tmpdir(), "fluxer-speech-test-"));
  const old = process.env.OPENCLAW_STATE_DIR;
  process.env.OPENCLAW_STATE_DIR = root;
  t.after(async () => {
    if (old === undefined) delete process.env.OPENCLAW_STATE_DIR;
    else process.env.OPENCLAW_STATE_DIR = old;
    await rm(root, { force: true, recursive: true });
  });
  const dir = join(root, "media", "tool-speech-synthesis");
  await mkdir(dir, { recursive: true });
  const mediaUrl = join(dir, "test.wav");
  await writeFile(mediaUrl, wav);
  return mediaUrl;
}

test("live output routes a Core-generated speech reply once, without sending its media twice", async t => {
  const mediaUrl = await speechFile(t);
  for (const mode of ["text", "voiceNote", "call", "textAndCall"] as const) {
    const p = pipeline();
    p.account.behaviorConfig.account = { voiceCall: { output: { mode } }, messages: { replyToMode: "all" } };
    const events: string[] = [];
    const live = { startedAt: 1, durationMs: 1000, signal: p.controller.signal, take: () => wav,
      async play(pcm: Buffer) { assert.equal(pcm.length, 48000); events.push("play"); } };
    Object.assign(p.transport, { voiceLimits: { maxBytes: 100000, maxSeconds: 3 },
      async sendVoice(room, bytes, meta, reply) {
        assert.equal(room, "22");
        assert.equal(reply, "999");
        assert.equal(bytes.length, 48044);
        assert.equal(meta.duration, 1);
        events.push("voice");
        return "501";
      } });
    p.ctx.channelRuntime.inbound.dispatch = async params => {
      if (mode !== "text") assert.equal(params.replyOptions.disableBlockStreaming, true);
      const result = await params.delivery.deliver({ text: "answer", mediaUrl, audioAsVoice: true,
        ttsSupplement: { spokenText: "answer" } }, { kind: "final" });
      if (mode === "call") assert.deepEqual(result, { visibleReplySent: true });
      events.push("done");
    };
    await dispatchInbound(p.ctx, p.transport, { ...voice, voiceMessage: { live } },
      p.log, undefined, async () => ({ text: "hello" }));
    assert.deepEqual(events, [...(mode === "text" ? [] : [mode === "voiceNote" ? "voice" : "play"]), "done"], mode);
    assert.deepEqual(p.sent.slice(1).map(a => a.slice(1, 3)),
      mode === "text" || mode === "textAndCall" ? [["answer", "999"]] : []);
  }
});

test("bound speech before invoking the provider even for very long replies", async () => {
  const request = { text: "a".repeat(5000), cfg: { tts: { maxTextLength: 900 } } };
  await liveWav(request, new AbortController().signal, {}, 5, undefined, async input => {
    assert.equal(input.text.length, 900);
    assert.ok(input.text.endsWith("..."));
    return { success: true, audioBuffer: wav };
  });
});

test("speech failure reports a neutral notice, never the private answer", async () => {
  for (const mode of ["call", "voiceNote"] as const) {
    const p = pipeline();
    p.account.behaviorConfig.account = { voiceCall: { output: { mode } }, messages: { replyToMode: "all" } };
    const live = { startedAt: 1, durationMs: 1000, signal: p.controller.signal, take: () => wav };
    p.ctx.channelRuntime.inbound.dispatch = async params => {
      await assert.rejects(params.delivery.deliver({ text: "not for chat", mediaUrl: "/missing/audio.wav",
        audioAsVoice: true, ttsSupplement: { spokenText: "not for chat" } }, { kind: "final" }));
    };
    await dispatchInbound(p.ctx, p.transport, { ...voice, voiceMessage: { live } },
      p.log, undefined, async () => ({ text: "hello" }));
    assert.deepEqual(p.sent.slice(1).map(a => a.slice(1, 3)), [["Could not deliver the spoken reply.", "999"]]);
  }
});

for (const scenario of ["normal", "queued", "slow", "changed", "reroute", "staging", "submitted"] as const)
test("a new question interrupts a live reply: " + scenario, { timeout: 10000 }, async t => {
  const mediaUrl = await speechFile(t);
  const p = pipeline();
  t.after(() => p.controller.abort());
  p.account.behaviorConfig.account = { voiceCall: { output: { mode: "call" } } };
  const events: string[] = [];
  const done = Promise.withResolvers<void>();
  let config = p.ctx.cfg;
  const reload = ["changed", "reroute", "staging", "submitted"].includes(scenario);
  if (scenario === "reroute") {
    const resolve = p.ctx.channelRuntime.routing.resolveAgentRoute;
    p.ctx.channelRuntime.routing.resolveAgentRoute = () => config === p.ctx.cfg
      ? resolve() : { ...resolve(), agentId: "another" };
  }
  const mixed = scenario === "queued" || scenario === "slow";
  const release = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  Object.assign(p.transport, { async downloadVoice() { return { bytes: wav, format: "wav" }; } });
  let emit;
  const clip = { startedAt: 1, durationMs: 1000, bytes: wav };
  const call = {
    signal: p.controller.signal,
    listen(_id, _signal, send) { emit = send; },
    async play(_pcm, _signal, policy) {
      events.push("play");
      const check = Promise.withResolvers<void>();
      policy.decision.changed = () => {
        if (!policy.decision.pending) check.resolve();
      };
      if (mixed) enqueue({ ...voice, id: "102", voiceMessage: { attachment: {} } } as any);
      if (reload && scenario !== "staging" && scenario !== "submitted") config = { ...config };
      emit(clip);
      if (scenario === "staging") queueMicrotask(() => { config = { ...config }; });
      assert.ok(policy.decision.pending || policy.decision.superseded);
      if (scenario === "slow") {
        await started.promise;
        // Playback timed out before the provider returned.
        setTimeout(() => release.resolve(), 30);
        return false;
      }
      await check.promise;
      if (scenario !== "submitted") assert.equal(policy.decision.superseded, true);
      events.push("discard");
      return false;
    },
  };
  let turns = 0, reads = 0;
  p.ctx.channelRuntime.inbound.dispatch = async params => {
    events.push("turn " + ++turns);
    if (turns === 1) {
      const result = await params.delivery.deliver({ text: "answer", mediaUrl,
        audioAsVoice: true, ttsSupplement: { spokenText: "answer" } }, { kind: "final" });
      assert.deepEqual(result, { visibleReplySent: false });
    } else if (turns === (mixed ? 3 : 2)) done.resolve();
  };
  const enqueue = createInboundQueue(p.ctx, p.transport, (_level, event) => {
    if (scenario === "reroute" && event === "agent_binding_missing_or_mismatched") return done.resolve();
    if (scenario === "submitted" && event === "inbound_voice_unavailable") return done.resolve();
    if (event === "inbound_dispatch_failed" || event === "inbound_voice_unavailable") done.reject(new Error(event));
  }, () => false, undefined, undefined, { readConfig: () => config }, async (_params, execution) => {
    events.push("read " + ++reads);
    if (scenario === "submitted" && reads === 2) {
      config = { ...config };
      execution.assertCurrent(); // SDK post-provider check
    }
    if (scenario === "slow" && reads === 2) { started.resolve(); await release.promise; }
    return { text: reads === 1 ? "Hi" : "Neue Frage?" };
  });
  const receive = liveIngress(p.transport, p.account, () => p.account, () => call, enqueue, assert.fail)!;
  receive({ ...voice, mentionedIds: ["44"], text: "<@44> /listen" });
  emit(clip);
  await done.promise;
  if (scenario === "reroute") {
    assert.equal(reads, 1);
    assert.equal(turns, 1);
    return;
  }
  if (scenario === "submitted") {
    assert.equal(reads, 2);
    return;
  }
  assert.deepEqual(events, ["read 1", "turn 1", "play",
    ...(reload ? ["discard", "read 2"] : scenario === "slow" ? ["read 2"] : ["read 2", "discard"]),
    ...(mixed ? ["read 3", "turn 2", "turn 3"] : ["turn 2"]) ]);
});

for (const scenario of ["reload", "stop"] as const) {
  test("prepared transcript follows the active clip across " + scenario, async t => {
    const p = pipeline();
    t.after(() => p.controller.abort());
    let emit, live;
    const call = { signal: p.controller.signal, listen(_id, _signal, send) { emit = send; } };
    const receive = liveIngress(p.transport, p.account, () => p.account, () => call,
      msg => { live = msg.voiceMessage!.live!; }, assert.fail)!;
    receive({ ...voice, mentionedIds: ["44"], text: "<@44> /listen" });
    emit({ startedAt: 1, durationMs: 1000, bytes: wav });
    live.admitted(() => {});
    const scope = { agentId: "voice-agent", sessionKey: "channel:22", cfg: {} };
    const read = Promise.withResolvers<string>();
    const started = Promise.withResolvers<AbortSignal>();
    const previous = new AbortController();
    const unwatch = live.watch(scope, (_bytes, signal) => {
      started.resolve(signal);
      return read.promise;
    }, previous.signal, new SpeechDecision());
    const provider = await started.promise;
    unwatch();
    previous.abort();
    const current = new AbortController();
    if (scenario === "reload") read.resolve("hello");
    const prepared = live.prepared(scenario === "reload" ? { ...scope, cfg: {} } : scope, current.signal);
    assert.ok(prepared);
    assert.equal(provider.aborted, false);
    if (scenario === "stop") {
      current.abort();
      assert.equal(provider.aborted, true);
      assert.equal(p.controller.signal.aborted, false);
      read.resolve("hello");
    }
    await prepared;
  });
}

test("rejected live clips cannot interrupt a later reply", { timeout: 5000 }, async t => {
  const p = pipeline();
  t.after(() => p.controller.abort());
  const rejected = Promise.withResolvers<void>();
  p.ctx.channelRuntime.routing.resolveAgentRoute = () => ({ matchedBy: "default", sessionKey: "22", agentId: "voice-agent" });
  const enqueue = createInboundQueue(p.ctx, p.transport, (_level, event) => {
    if (event === "agent_binding_missing_or_mismatched") rejected.resolve();
  }, () => false);
  let emit, live;
  const call = { signal: p.controller.signal, listen(_id, _signal, send) { emit = send; } };
  const receive = liveIngress(p.transport, p.account, () => p.account, () => call,
    msg => { live = msg.voiceMessage!.live!; enqueue(msg); }, assert.fail)!;
  receive({ ...voice, mentionedIds: ["44"], text: "<@44> /listen" });
  emit({ startedAt: 1, durationMs: 1000, bytes: wav });
  await rejected.promise;
  await new Promise(resolve => setImmediate(resolve));
  const decision = new SpeechDecision();
  const close = live.watch({ sessionKey: "22", agentId: "voice-agent" },
    async () => "Neue Frage?", p.controller.signal, decision);
  assert.equal(decision.pending, 0);
  close();
});
