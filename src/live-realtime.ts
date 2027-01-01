import type { Behavior } from "./behavior.ts";
import type { Stream } from "./live-stream.ts";
import { untilAborted } from "./abortable-wait.ts";
import { channel } from "./identity.ts";
import { acceptsAgentBinding, accountConversationSessionKey, type Account } from "./channel.ts";

type Config = Parameters<typeof accountConversationSessionKey>[0];
type ProviderSettings = {
  provider?: string; providers?: Record<string, Record<string, unknown>>;
  instructions?: string; model?: string; speakerVoice?: string; brain?: string;
};
type Host = {
  config(): Config;
  registerSelection?: (owner: SelectionOwner) => Selection;
  run(input: any): Promise<{ payloads?: { text?: string }[]; meta?: { yielded?: boolean; yieldAcknowledgment?: string } }>;
};
type Start = {
  linked?: import("./voice-session.ts").VoiceSession;
  account: Account; behavior: Behavior; guildId: string; channelId: string; userId: string;
  agentId: string; signal: AbortSignal; stream?: Stream; failed(): void;
  post(text: string, transcript: boolean): void;
};
export type RealtimeStart = (input: Start) => Promise<{
  frame(data: Int16Array): void; status: string;
}>;

export function realtimeSettings(cfg: Config): ProviderSettings {
  return (cfg.talk?.realtime ?? {}) as ProviderSettings;
}

// Loaded only on explicit opt-in: older hosts can still run the batch pipeline.
// The public realtime-voice entry point currently ships without declarations.
export function realtimeStart(host: Host, providers?: unknown[]): RealtimeStart {
  return async input => {
    const { account, channelId, guildId, agentId } = input;
    const { resolveAgentRoute } = await import("openclaw/plugin-sdk/routing");
    const route = async (cfg: Config) => {
      const resolved = resolveAgentRoute({ cfg, channel, accountId: account.accountId,
        peer: { kind: "channel", id: channelId }, guildId });
      if (!acceptsAgentBinding(account, resolved) || resolved.agentId !== agentId) throw new Error("Unbound voice room");
      if (input.linked) {
        await input.linked.verify();
        return input.linked.sessionKey;
      }
      return accountConversationSessionKey(cfg, account, agentId, channelId);
    };
    const cfg = host.config();
    const key = await route(cfg);
    return openRealtime(input, cfg, key, async (message, toolsAllow, abortSignal, runId) => {
      const current = await route(host.config()).catch(() => undefined);
      if (current !== key) {
        input.failed();
        throw new Error("Voice route changed");
      }
      abortSignal.throwIfAborted();
      const result = await host.run({
        message, runId, sessionKey: key, agentId, messageChannel: channel, messageProvider: channel,
        accountId: account.accountId, allowModelOverride: false, toolsAllow, deliver: false, abortSignal,
        runContext: { senderId: input.userId, groupId: channelId, groupSpace: guildId,
          channelContext: { chat: { voiceChannelId: channelId } } },
        extraSystemPrompt: "Reply briefly for spoken playback in a shared voice channel. Return plain text; do not send or synthesize the reply yourself.",
      }).catch(() => undefined);
      abortSignal.throwIfAborted();
      if (input.linked) {
        try { await input.linked.verify(); } catch { input.failed(); throw new Error("Voice invitation expired"); }
        abortSignal.throwIfAborted();
      }
      if (!result) return { text: "I couldn't reach the agent. Please try again." };
      if (result.meta?.yielded) {
        return { text: result.meta.yieldAcknowledgment?.trim() || "I'm working on that in the background." };
      }
      const text = result.payloads?.map(p => p.text?.trim()).filter(Boolean).join("\n");
      return { text: text || "No spoken answer available." };
    }, providers, host.registerSelection);
  };
}

type Consult = (message: string, tools: string[] | undefined, signal: AbortSignal, runId: string) => Promise<{ text: string }>;
type Current = { assertCurrent(): void };
type Selection = { bindRun(input: Current & { runId: string }): () => void; unregister(): void };
type Voice = { provider: string; model?: string; voice?: string; voices: string[]; canChange: boolean };
type SelectionOwner = Current & {
  agentId: string; sessionKey: string; voiceSessionId: string;
  read(): Voice;
  changeVoice(voice: string, context: Current & { signal: AbortSignal }): Promise<void>;
};

async function openRealtime(input: Start, cfg: Config, sessionKey: string, consult: Consult,
  providers?: unknown[], registerSelection?: Host["registerSelection"]) {
  const { signal, failed, behavior, agentId, post } = input;
  const sdk = await import("openclaw/plugin-sdk/realtime-voice" as string);
  const settings = realtimeSettings(cfg);
  const isAgentProxy = behavior.liveVoiceMode === "agent-proxy";
  const output = behavior.liveVoiceOutput ?? "call";
  const interrupt = behavior.liveVoiceInterruption !== "ignore";
  if (output === "voice" || !settings.provider || !sdk.createRealtimeVoiceSessionHarness || !sdk.resolveRealtimeVoiceSessionPolicy) {
    throw new Error("Realtime voice configuration or SDK unavailable");
  }
  signal.throwIfAborted();
  const resolve = (override?: string) => {
    const voice = override ?? behavior.liveSpeakerVoice ?? settings.speakerVoice;
    return sdk.resolveConfiguredRealtimeVoiceProviderAsync({
      cfg, agentId, providers, surface: "gateway-relay", configuredProviderId: settings.provider,
      providerConfigs: settings.providers, useProviderDefaultModel: true, autoRespondToAudio: !isAgentProxy,
      providerConfigOverrides: { ...(settings.model && { model: settings.model }),
        ...(voice && { speakerVoice: voice }), ...(override && { voice: override }) },
    });
  };
  const describe = ({ provider, providerConfig, capabilities }: any): Voice => {
    const model = providerConfig.model ?? provider.defaultModel;
    const config = { model, voice: providerConfig.speakerVoice ?? providerConfig.voice };
    const projected = sdk.projectInternalRealtimeVoicePublicConfig?.({ provider, providerConfig, config }) ?? config;
    const voices = capabilities?.voices ?? capabilities?.voicesByModel?.[model] ?? provider.voices ?? [];
    return { provider: provider.id, model: projected.model, voice: projected.voice, voices, canChange: voices.length > 0 };
  };
  const selected = await resolve();
  const { provider, capabilities } = selected;
  const policy = sdk.resolveRealtimeVoiceSessionPolicy({
    cfg, agentId, capabilities, isAgentProxy, requireWakeName: false,
    configuredToolPolicy: settings.brain === "none" ? "none" : undefined,
  });
  const forced = isAgentProxy && !policy.handlesAgentConsult;
  if (forced && policy.toolPolicy === "none") throw new Error("Agent proxy requires agent delegation");
  signal.throwIfAborted();
  const sink = output === "text" ? undefined : await input.stream?.(signal, failed);
  signal.throwIfAborted();
  if (!sink && output !== "text") throw new Error("Missing LiveKit output");
  const voiceSessionId = crypto.randomUUID();
  let selection: Selection | undefined;
  let info = describe(selected);
  let current: any;
  let timestamp = 0;
  const assertCurrent = () => signal.throwIfAborted();
  const request = async (message: string, cancel?: AbortSignal) => {
    const active = cancel ? AbortSignal.any([signal, cancel]) : signal;
    active.throwIfAborted();
    const runId = crypto.randomUUID();
    const release = selection?.bindRun({ runId, assertCurrent: () => active.throwIfAborted() });
    try {
      return await consult(message, policy.consultToolsAllow, active, runId);
    } finally {
      release?.();
    }
  };
  const speak = (text: string) => {
    if (sink) current.sendUserMessage(sdk.buildRealtimeVoiceSpeakExactMessage({ text, surfaceLabel: "Fluxer" }));
    else if (!forced) post(text, false); // forced talkback already posts its own answer
  };
  const meta = () => ({ channel });
  const delta = (audio: Buffer) => ({ bytes: audio.length });
  // Only metadata goes to Talk observability. The harness owns turn tracking,
  // transcript state and serialization of forced agent consultations.
  const harness = sdk.createRealtimeVoiceSessionHarness({
    talk: { sessionId: voiceSessionId, provider: provider.id, mode: "realtime" },
    talkPayloads: { turnStarted: meta, turnEnded: meta, inputAudioDelta: delta,
      outputAudioStarted: meta, outputAudioDelta: delta, outputAudioDone: meta },
    ...(forced && { talkback: {
      debounceMs: 120, logger: { info() {}, warn() {} }, logPrefix: channel,
      responseStyle: "Brief spoken answer", fallbackText: "No spoken answer available.",
      consult: ({ question, signal: cancel }: { question: string; signal: AbortSignal }) => request(question, cancel),
      deliver(text: string) {
        if (signal.aborted) return;
        if (output !== "call") post(text, false);
        speak(text);
      },
    } }),
  });
  const retire = (session: any, detach = false) => {
    try {
      void Promise.resolve(session?.close(detach ? { disposition: "detach" } : undefined)).catch(() => {});
    } catch { /* already stopped */ }
  };
  const close = () => {
    selection?.unregister();
    harness.close();
    retire(current);
  };
  // Each consent has its own sink, possibly sharing the room track. Prepare a replacement
  // with no audio routed to it, then switch only after readiness and a fresh
  // SDK ownership check. Late callbacks from retired bridges are inert.
  const activate = async (resolved: any, next: Voice, context: Current & { signal: AbortSignal }) => {
    const ready = Promise.withResolvers<void>();
    let session: any;
    const live = () => !!session && current === session && !signal.aborted;
    const unavailable = new AbortController();
    const fault = () => {
      unavailable.abort(new Error("Realtime connection failed"));
      if (live()) failed();
    };
    const connecting = AbortSignal.any([signal, context.signal, unavailable.signal, AbortSignal.timeout(20000)]);
    try {
      connecting.throwIfAborted();
      session = harness.createBridge({
        ...resolved, cfg, agentId, audioFormat: sdk.REALTIME_VOICE_AUDIO_FORMAT_PCM16_24KHZ,
        instructions: sdk.buildRealtimeVoiceSessionInstructions({
          ...policy, isAgentProxy: forced,
          base: [
            settings.instructions || "Speak naturally in the speaker's language.",
            ...(isAgentProxy && policy.toolPolicy !== "none" && next.canChange &&
                (registerSelection || sdk.registerRealtimeVoiceSelection)
              ? ["Ask the OpenClaw agent to list or change your speaking voice for this call. Only confirm a change after the agent confirms it."]
              : []),
          ].join("\n"),
        }),
        autoRespondToAudio: policy.autoRespondToAudio, interruptResponseOnInputAudio: interrupt,
        triggerGreetingOnReady: false, markStrategy: "ack-immediately",
        tools: forced || policy.handlesAgentConsult ? [] : sdk.resolveRealtimeVoiceAgentConsultTools(policy.toolPolicy),
        audioSink: {
          isOpen: live,
          sendAudio(audio: Buffer) {
            if (live() && sink) {
              harness.recordOutputAudio(audio);
              // GPT-Live sends continuous PCM rather than discrete responses.
              // Tell the room scheduler about silence without cutting pauses
              // out of the samples delivered to a single speaker.
              const continuous = session.bridge.outputAudioMode === "continuous";
              const audible = continuous && sink.endTurn
                ? sdk.isRealtimeVoiceAudioAudible?.(audio, sdk.REALTIME_VOICE_AUDIO_FORMAT_PCM16_24KHZ)
                : undefined;
              sink.write(audio, audible);
            }
          },
          clearAudio: () => { if (live()) sink?.clear(); },
        },
        onReady: () => ready.resolve(), onClose: fault, onError: fault,
        onResponseDone({ status }: { status: string }) {
          if (status === "failed" || status === "incomplete") fault();
          else if (live()) sink?.endTurn?.();
        },
        onTranscript(role: string, text: string, final: boolean) {
          if (!live() || !final || !text.trim()) return;
          if (role === "user") {
            if (behavior.showLiveTranscript) post(text, true);
            if (forced) harness.talkback.enqueue(text);
          } else if (role === "assistant" && !forced && output !== "call") post(text, false);
        },
        ...(policy.handlesAgentConsult && {
          async runAgentConsult({ prompt, signal: cancel }: { prompt: string; signal?: AbortSignal }) {
            if (!live()) throw new Error("Inactive voice session");
            if (policy.toolPolicy === "none") return { text: "Agent delegation is disabled for this voice session." };
            const result = await request(prompt, cancel);
            cancel?.throwIfAborted();
            if (!live() && !signal.aborted) speak(result.text);
            return result;
          },
        }),
        async onToolCall(event: { name: string; callId: string; args: unknown }) {
          if (!live()) return;
          if (forced || policy.handlesAgentConsult || policy.toolPolicy === "none" ||
              event.name !== sdk.REALTIME_VOICE_AGENT_CONSULT_TOOL_NAME) return fault();
          const result = await request(sdk.buildRealtimeVoiceAgentConsultChatMessage(event.args));
          if (live()) await session.submitToolResult(event.callId, result);
          else if (!signal.aborted) speak(result.text);
        },
      });
      if ((forced || current) && sink && !session.bridge.sendUserMessage) {
        throw new Error("Provider cannot speak agent results");
      }
      await untilAborted(connecting, () => Promise.all([session.connect(), ready.promise]));
      connecting.throwIfAborted();
      context.assertCurrent();
      const old = current;
      if (old) sink?.clear();
      current = session;
      info = next;
      timestamp = 0;
      if (old) retire(old, true);
    } catch (error) {
      retire(session);
      throw error;
    }
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    await activate(selected, info, { signal, assertCurrent });
    assertCurrent();
    const register = registerSelection ?? sdk.registerRealtimeVoiceSelection;
    if (register) selection = register({
      agentId, sessionKey, voiceSessionId, assertCurrent, read: () => info,
      async changeVoice(voice: string, context: Current & { signal: AbortSignal }) {
        const resolved = await untilAborted(AbortSignal.any([signal, context.signal]), () => resolve(voice));
        const next = describe(resolved);
        if (next.provider !== info.provider || next.model !== info.model || next.voice !== voice) {
          throw new Error("Provider did not resolve the requested voice for this model");
        }
        await activate(resolved, next, context);
      },
    });
  } catch (error) {
    if (!signal.aborted) { signal.removeEventListener("abort", close); close(); }
    throw error;
  }
  return {
    get status() { return [behavior.liveVoiceMode, provider.id, info.model, info.voice].filter(Boolean).join(" · "); },
    frame(data: Int16Array) {
      if (signal.aborted) return;
      const pcm = sdk.resamplePcm(Buffer.from(data.buffer, data.byteOffset, data.byteLength), 48000, 24000);
      if (harness.recordInputAudio(pcm)) {
        timestamp += 10;
        current.setMediaTimestamp(timestamp);
        current.sendAudio(pcm);
      }
    },
  };
}
