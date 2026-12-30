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
  run(input: any): Promise<{ payloads?: { text?: string }[]; meta?: { yielded?: boolean; yieldAcknowledgment?: string } }>;
};
type Start = {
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
      return accountConversationSessionKey(cfg, account, agentId, channelId);
    };
    const cfg = host.config();
    const key = await route(cfg);
    return openRealtime(input, cfg, async (message, toolsAllow, abortSignal) => {
      const current = await route(host.config()).catch(() => undefined);
      if (current !== key) {
        input.failed();
        throw new Error("Voice route changed");
      }
      abortSignal.throwIfAborted();
      const result = await host.run({
        message, sessionKey: key, agentId, messageChannel: channel, messageProvider: channel,
        accountId: account.accountId, allowModelOverride: false, toolsAllow, deliver: false, abortSignal,
        runContext: { senderId: input.userId, groupId: channelId, groupSpace: guildId,
          channelContext: { chat: { voiceChannelId: channelId } } },
        extraSystemPrompt: "Reply briefly for spoken playback in a shared voice channel. Return plain text; do not send or synthesize the reply yourself.",
      }).catch(() => undefined);
      abortSignal.throwIfAborted();
      if (!result) return { text: "I couldn't reach the agent. Please try again." };
      if (result.meta?.yielded) {
        return { text: result.meta.yieldAcknowledgment?.trim() || "I'm working on that in the background." };
      }
      const text = result.payloads?.map(p => p.text?.trim()).filter(Boolean).join("\n");
      return { text: text || "No spoken answer available." };
    }, providers);
  };
}

type Consult = (message: string, tools: string[] | undefined, signal: AbortSignal) => Promise<{ text: string }>;
export async function openRealtime(input: Start, cfg: Config, consult: Consult, providers?: unknown[]) {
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
  const voice = behavior.liveSpeakerVoice ?? settings.speakerVoice;
  // Like Discord, resolve both authentication and model capabilities for the
  // Gateway-hosted audio path. The default bridge cannot use ChatGPT OAuth.
  const selected = await sdk.resolveConfiguredRealtimeVoiceProviderAsync({
    cfg, agentId, providers, surface: "gateway-relay", configuredProviderId: settings.provider,
    providerConfigs: settings.providers, useProviderDefaultModel: true, autoRespondToAudio: !isAgentProxy,
    providerConfigOverrides: { ...(settings.model && { model: settings.model }), ...(voice && { speakerVoice: voice }) },
  });
  const { provider, providerConfig, capabilities } = selected;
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
  const ready = Promise.withResolvers<void>();
  const request = async (message: string, cancel?: AbortSignal) => {
    const active = cancel ? AbortSignal.any([signal, cancel]) : signal;
    active.throwIfAborted();
    return consult(message, policy.consultToolsAllow, active);
  };
  const meta = () => ({ channel });
  const delta = (audio: Buffer) => ({ bytes: audio.length });
  // Only metadata goes to Talk observability. The harness owns turn tracking,
  // transcript state and serialization of forced agent consultations.
  const harness = sdk.createRealtimeVoiceSessionHarness({
    talk: { sessionId: crypto.randomUUID(), provider: provider.id, mode: "realtime" },
    talkPayloads: { turnStarted: meta, turnEnded: meta, inputAudioDelta: delta,
      outputAudioStarted: meta, outputAudioDelta: delta, outputAudioDone: meta },
    ...(forced && { talkback: {
      debounceMs: 120, logger: { info() {}, warn() {} }, logPrefix: channel,
      responseStyle: "Brief spoken answer", fallbackText: "No spoken answer available.",
      consult: ({ question, signal: cancel }: { question: string; signal: AbortSignal }) => request(question, cancel),
      deliver(text: string) {
        if (signal.aborted) return;
        if (output !== "call") post(text, false);
        if (sink) session.sendUserMessage(sdk.buildRealtimeVoiceSpeakExactMessage({ text, surfaceLabel: "Fluxer" }));
      },
    } }),
  });
  let session: any;
  const close = () => {
    harness.close();
    try { void Promise.resolve(session?.close()).catch(() => {}); } catch { /* already stopped */ }
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    session = harness.createBridge({
      ...selected, cfg, agentId, audioFormat: sdk.REALTIME_VOICE_AUDIO_FORMAT_PCM16_24KHZ,
      instructions: sdk.buildRealtimeVoiceSessionInstructions({
        ...policy, base: settings.instructions || "Speak naturally in the speaker's language.", isAgentProxy: forced,
      }),
      autoRespondToAudio: policy.autoRespondToAudio, interruptResponseOnInputAudio: interrupt,
      triggerGreetingOnReady: false, markStrategy: "ack-immediately",
      tools: forced || policy.handlesAgentConsult ? [] : sdk.resolveRealtimeVoiceAgentConsultTools(policy.toolPolicy),
      audioSink: {
        isOpen: () => !signal.aborted,
        sendAudio(audio: Buffer) {
          if (!signal.aborted && sink) {
            harness.recordOutputAudio(audio);
            sink.write(audio);
          }
        },
        clearAudio: () => sink?.clear(),
      },
      onReady: () => ready.resolve(), onClose: failed, onError: failed,
      onResponseDone({ status }: { status: string }) {
        if (status === "failed" || status === "incomplete") failed();
      },
      onTranscript(role: string, text: string, final: boolean) {
        if (!final || signal.aborted || !text.trim()) return;
        if (role === "user") {
          if (behavior.showLiveTranscript) post(text, true);
          if (forced) harness.talkback.enqueue(text);
        } else if (role === "assistant" && !forced && output !== "call") post(text, false);
      },
      ...(policy.handlesAgentConsult && {
        // Native delegation does not go through onToolCall.
        runAgentConsult: async ({ prompt, signal }: { prompt: string; signal?: AbortSignal }) =>
          policy.toolPolicy === "none" ? { text: "Agent delegation is disabled for this voice session." }
            : request(prompt, signal),
      }),
      async onToolCall(event: { name: string; callId: string; args: unknown }) {
        if (forced || policy.handlesAgentConsult || policy.toolPolicy === "none" ||
            event.name !== sdk.REALTIME_VOICE_AGENT_CONSULT_TOOL_NAME) return failed();
        const result = await request(sdk.buildRealtimeVoiceAgentConsultChatMessage(event.args));
        if (!signal.aborted) await session.submitToolResult(event.callId, result);
      },
    });
    if (signal.aborted) close();
    if (forced && sink && !session.bridge.sendUserMessage) throw new Error("Provider cannot speak agent results");
    await untilAborted(AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      () => Promise.all([session.connect(), ready.promise]));
  } catch (error) {
    if (!signal.aborted) { signal.removeEventListener("abort", close); close(); }
    throw error;
  }
  let timestamp = 0;
  return {
    status: [behavior.liveVoiceMode, provider.id, providerConfig.model, providerConfig.speakerVoice].filter(Boolean).join(" · "),
    frame(data: Int16Array) {
      if (signal.aborted) return;
      const pcm = sdk.resamplePcm(Buffer.from(data.buffer, data.byteOffset, data.byteLength), 48000, 24000);
      if (harness.recordInputAudio(pcm)) {
        timestamp += 10;
        session.setMediaTimestamp(timestamp);
        session.sendAudio(pcm);
      }
    },
  };
}
