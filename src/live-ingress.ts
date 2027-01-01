import { addAbortListener } from "node:events";
import { liveTurns, sameRoute, type Scope, type TrackRead, type ReadResult } from "./live-floor.ts";
import type { Play } from "./live-playback.ts";
import { behaviorOverrides } from "./behavior.ts";
import { randomBytes } from "node:crypto";
import type { FluxerMessage, Transport } from "./transport.ts";
import { chunkFluxerMarkdown } from "./markdown-chunks.ts";
import type { RealtimeStart } from "./live-realtime.ts";
import type { CaptureOptions, Listen } from "./live-voice.ts";
import { voiceUserId } from "./live-voice.ts";
import { resolveMeetingMember } from "./meeting-occupancy.ts";
import { callSettings, speakers, type ShareConfig } from "./share-call.ts";
import { roomStream } from "./room-stream.ts";
import { acceptsCommunitySender, isId, type Account } from "./channel.ts";

type Invitation = { linked?: import("./voice-session.ts").VoiceSession };
export type LiveInput = Invitation & {
  signal: AbortSignal; startedAt: number; durationMs: number;
  play?: Play;
  admitted?(track: TrackRead): void;
  watch?: ReturnType<typeof liveTurns>["watch"];
  prepared?(scope: Scope, turn: AbortSignal): Promise<ReadResult> | undefined;
  discard?(): void;
  take(): Buffer | undefined;
};
type Call = Invitation & { signal: AbortSignal; listen: Listen; stream?: import("./live-stream.ts").Stream; play?: Play };

type ConnectedCall = Call & { watchSpeakers(update: (ids: Iterable<string>) => void): void };
export type SpeakerHooks = Set<(call: ConnectedCall) => void>;

// Manual consent only comes from original MESSAGE_CREATE events. Never
// synthesize a user command (or a message ID) for standing room consent.
export function liveIngress(transport: Transport, account: Account, current: () => Account | undefined,
  getCall: () => Call | undefined, enqueue: (msg: FluxerMessage) => void, warn: () => void,
  realtime?: RealtimeStart, hooks?: SpeakerHooks) {
  const settings = callSettings(account, account.voiceCall?.agentId);
  if (!settings || !speakers(settings).length) return;
  // Each consent owns its own command sequence, speech queue, provider and
  // abort signal. Only the bot's outbound audio track belongs to the room.
  const inputs = new Map<string, (msg: FluxerMessage) => boolean>();
  const streams = new WeakMap<Call, Call["stream"]>();
  const outputFor = (call: Call) => {
    if (!call.stream || !settings.liveSpeakerIds) return call.stream;
    if (!streams.has(call)) streams.set(call, roomStream(call.stream));
    return streams.get(call);
  };
  for (const id of speakers(settings)) {
    inputs.set(id, speakerIngress(transport, account, current, getCall, enqueue, warn,
      settings, id, outputFor, realtime, hooks));
  }
  return (msg: FluxerMessage) => inputs.get(msg.senderId)?.(msg) ?? false;
}

function speakerIngress(transport: Transport, account: Account, current: () => Account | undefined,
  getCall: () => Call | undefined, enqueue: (msg: FluxerMessage) => void, warn: () => void,
  settings: ShareConfig, userId: string, outputFor: (call: Call) => Call["stream"], realtime?: RealtimeStart, hooks?: SpeakerHooks) {
  const { guildId, channelId } = settings;
  const bot = transport.botId;
  let listening: AbortController | undefined;
  let latest = 0n;
  let revoked = false;
  const optedIn = (a?: Account) => {
    const ids = a?.voiceCall?.microphone?.autoListenFrom;
    return Array.isArray(ids) && ids.includes(userId);
  };
  let status: (() => string) | undefined;
  const allowed = () => {
    const active = current();
    if (!active || active.token !== account.token || active.origin !== account.origin) return false;
    const policy = callSettings(active, settings.agentId);
    return policy?.channelId === channelId && policy.guildId === guildId &&
      policy.mediaOrigin === settings.mediaOrigin && speakers(policy).includes(userId) &&
      acceptsCommunitySender(active, channelId, userId);
  };
  const categoryLookup = () => current()?.behaviorConfig.communities?.[guildId]?.categories
    ? transport.resolveCommunityChannelMetadata?.(channelId, guildId) : undefined;
  // Resolve the category once per command, never delaying revocation.
  const announce = async (text: string, commandId?: string, enabled?: AbortSignal, categoryId?: string) => {
    const lookup = commandId && !enabled && categoryLookup();
    if (lookup) categoryId = (await lookup)?.categoryId;
    if (transport.signal.aborted || enabled?.aborted || (commandId && BigInt(commandId) !== latest)) return;
    const active = current();
    if (!active || !allowed()) return;
    const mode = behaviorOverrides(active.behaviorConfig, {
      guildId, channelId, metadata: { kind: "voice", categoryId },
    }).replyToMode ?? active.replyToMode;
    await transport.send(channelId, text, mode === "off" ? undefined : commandId,
      { signal: transport.signal, singleAttempt: true });
  };
  if (optedIn(account) && transport.voiceHuman && userId !== bot) {
    hooks?.add(call => {
      // Only a new, unique LiveKit connection can initiate a start. A
      // microphone replacement or an unrelated arrival cannot re-arm it.
      let identity: string | undefined;
      let presence: AbortController | undefined;
      call.watchSpeakers(ids => {
        const matches = [...ids].filter(id => voiceUserId(id) === userId);
        const next = matches.length === 1 ? matches[0] : undefined;
        if (next === identity) return;
        presence?.abort();
        identity = next;
        // A manual /listen is pinned to one device, not to the automatic
        // presence signal. End it on overlap before the old device's late
        // disconnect can hide the next unique arrival. Never transfer it.
        if (matches.length > 1) listening?.abort();
        if (!next || revoked || listening) return;
        presence = new AbortController();
        const active = AbortSignal.any([presence.signal, call.signal, transport.signal]);
        void resolveMeetingMember((id, signal) => transport.voiceHuman!(guildId, id, signal), userId, active)
          .then(human => {
            if (human && !active.aborted && !revoked && !listening && optedIn(current()) &&
                allowed() && getCall() === call) enable(call, undefined, active);
          }).catch(() => { if (!active.aborted) warn(); });
      });
    });
  }

  return (msg: FluxerMessage) => {
    if (msg.scope === "direct" || msg.guildId !== guildId || msg.channelId !== channelId ||
        msg.senderId !== userId || msg.senderIsBot || userId === bot || !msg.mentionedIds.includes(bot) ||
        !isId(msg.id)) return false;
    const match = /^<@!?([0-9]+)>\s+\/(listen|unlisten|voice status)$/.exec(msg.text.trim());
    if (!match || match[1] !== bot) return false;
    if (BigInt(msg.id) <= latest) return true;
    if (match[2] === "voice status") {
      if (!allowed()) return true;
      void (async () => {
        const categoryId = (await categoryLookup())?.categoryId;
        const mode = behaviorOverrides(current()?.behaviorConfig, {
          guildId, channelId, metadata: { kind: "voice", categoryId },
        }).liveVoiceMode ?? "stt-tts";
        await announce(`🎙️ ${status?.() ?? mode} · ${settings.agentId} · microphone: ${listening ? status ? "on" : "starting" : "off"}`);
      })().catch(warn);
      return true;
    }
    latest = BigInt(msg.id);
    if (match[2] === "unlisten") {
      revoked = true;
      listening?.abort();
      void announce(`🔇 Live microphone disabled in <#${channelId}>.`, msg.id).catch(warn);
      return true;
    }
    const call = getCall();
    if (!allowed()) return true;
    if (!call || call.signal.aborted) {
      void announce("Join the configured voice room with the bot first.", msg.id).catch(warn);
      return true;
    }
    revoked = false;
    if (!listening) enable(call, msg);
    return true;
  };

  function enable(call: Call, msg?: FluxerMessage, presence?: AbortSignal) {
    const controller = new AbortController();
    listening = controller;
    const signal = AbortSignal.any([controller.signal, call.signal, transport.signal, ...(presence ? [presence] : [])]);
    const turns = liveTurns(signal);
    const pending = turns.clips;
    const fail = () => {
      if (signal.aborted) return;
      controller.abort();
      void announce("Live voice stopped or unavailable. Check your connection before opting in again.").catch(warn);
    };
    const check = () => {
      try { if (getCall() === call && allowed() && (msg || (!revoked && optedIn(current())))) return true; } catch { /* stop below */ }
      fail();
      return false;
    };
    const watch = setInterval(check, 1000);
    signal.addEventListener("abort", () => {
      clearInterval(watch);
      pending.clear();
      listening = undefined;
      status = undefined;
    }, { once: true });
    const start = async () => {
      const lookup = categoryLookup();
      // Pin the participant synchronously; never transfer an opt-in to a
      // reconnection while resolving the category. Subscribe only once ready.
      let subscribe: (() => void) | undefined;
      const options: CaptureOptions = {
        endSilenceMs: undefined as number | undefined, finishing: turns.finishing,
        deferSubscription: (activate: () => void) => { subscribe = activate; },
      };
      call.listen(userId, signal, clip => {
        if (signal.aborted || !check()) return;
        if (pending.size >= 3) return fail();
        const id = (randomBytes(8).readBigUInt64LE() || 1n).toString();
        pending.set(id, { bytes: clip.bytes });
        // Keep only a key in the inbound queue, so revocation frees waiting audio.
        const live: LiveInput = {
          linked: call.linked, signal, startedAt: clip.startedAt, durationMs: clip.durationMs,
          admitted: track => turns.admitted(id, track),
          watch: (scope, read, turn, decision) => turns.watch(scope,
            async (bytes, lifetime) => check() ? read(bytes, lifetime) : undefined, turn, decision),
          prepared(scope, turn) {
            const item = pending.get(id)?.prepared;
            if (!item) return;
            // Bind to this clip's stop signal only once its own turn starts.
            // A new config snapshot alone does not invalidate the transcript.
            if (turn.aborted) {
              item.controller.abort();
              return Promise.resolve(undefined);
            }
            const listener = addAbortListener(turn, () => item.controller.abort());
            void item.text.then(() => listener[Symbol.dispose]());
            // Never forward an earlier session's text to a new route. A
            // deferred read (null) carries no text and still needs admission.
            return sameRoute(scope, item) ? item.text : item.text.then(value => value === null ? null : undefined);
          },
          async play(pcm, turn, policy) {
            const active = AbortSignal.any([signal, turn]);
            active.throwIfAborted();
            if (!check() || !call.play) throw new Error("Inactive voice connection");
            return call.play(pcm, active, policy);
          },
          discard() {
            pending.get(id)?.prepared?.controller.abort();
            pending.delete(id);
          },
          take: takeOnce(pending, id, check),
        };
        enqueue({ id, guildId, channelId, senderId: userId, senderName: msg?.senderName, senderIsBot: false,
          text: "", mentionedIds: [bot], voiceMessage: { live } });
      }, fail, options);
      const categoryId = lookup ? (await lookup)?.categoryId : undefined;
      if (call.linked) await call.linked.verify();
      if (signal.aborted || !check()) return;
      const behavior = behaviorOverrides(current()?.behaviorConfig, {
        guildId, channelId, metadata: { kind: "voice", categoryId },
      });
      const mode = behavior.liveVoiceMode ?? "stt-tts";
      if (mode === "stt-tts") {
        options.endSilenceMs = behavior.liveVoiceEndSilenceMs;
        status = () => mode;
      } else {
        let messages = Promise.resolve();
        const post = (text: string, transcript: boolean) => {
          messages = messages.then(async () => {
            const style = behavior.liveTranscriptStyle ?? "quote";
            const quote = transcript && style === "quote";
            for (const chunk of chunkFluxerMarkdown(text, quote ? 600 : 1900)) {
              if (signal.aborted || !check()) return;
              const body = transcript ? "🎙️ " + userId + ": " + chunk : chunk;
              await transport.send(channelId, quote ? "> " + body.replaceAll("\n", "\n> ") : body, undefined,
                { signal, singleAttempt: true, transcriptEmbed: transcript && style === "embed" });
            }
          }).catch(warn);
        };
        try {
          if (!realtime) throw new Error("Missing voice runtime");
          const session = await realtime({ linked: call.linked, behavior, guildId, channelId, userId, agentId: settings.agentId,
            signal, account, failed: fail, stream: outputFor(call), post });
          if (signal.aborted || !check()) return;
          options.realtimeFrame = session.frame;
          status = () => session.status;
        } catch {
          if (signal.aborted) return;
          controller.abort();
          void announce("Realtime unavailable. Check talk.realtime.provider, credentials, audio output, SDK and agent binding.", msg?.id).catch(warn);
          return;
        }
      }
      if (!msg) {
        // Never feed automatic audio to a provider before the room can see
        // the notice. Revocation cancels the pending subscription as well.
        const context = call.linked ? ` Continuing <#${call.linked.channelId}>.` : "";
        await transport.send(channelId, `🎙️ Auto-listening to ${userId}.${context} Mention me with /unlisten to stop.`,
          undefined, { signal, singleAttempt: true });
        if (signal.aborted || !check()) return;
      }
      subscribe?.();
      if (msg) void announce(`🎙️ Live microphone enabled in <#${channelId}>.` +
        (call.linked ? ` Continuing <#${call.linked.channelId}>.` : ""), msg.id, signal, categoryId).catch(warn);
    };
    void start().catch(fail);
  }
}

function takeOnce(pending: ReturnType<typeof liveTurns>["clips"], id: string, check: () => boolean) {
  return () => {
    const bytes = pending.get(id)?.bytes;
    pending.delete(id);
    return bytes && check() ? bytes : undefined;
  };
}
