import { addAbortListener } from "node:events";
import { liveTurns, sameRoute, type Scope, type TrackRead, type ReadResult } from "./live-floor.ts";
import type { Play } from "./live-playback.ts";
import { behaviorOverrides } from "./behavior.ts";
import { randomBytes } from "node:crypto";
import type { FluxerMessage, Transport } from "./transport.ts";
import type { Listen } from "./live-voice.ts";
import { callSettings } from "./share-call.ts";
import { acceptsCommunitySender, isId, type Account } from "./channel.ts";

export type LiveInput = {
  signal: AbortSignal; startedAt: number; durationMs: number;
  play?: Play;
  admitted?(track: TrackRead): void;
  watch?: ReturnType<typeof liveTurns>["watch"];
  prepared?(scope: Scope, turn: AbortSignal): Promise<ReadResult> | undefined;
  discard?(): void;
  take(): Buffer | undefined;
};
type Call = { signal: AbortSignal; listen: Listen; play?: Play };

// Only consume original MESSAGE_CREATE events. A model/tool invocation cannot
// manufacture the speaker's opt-in. The bot must already be in this room.
export function liveIngress(transport: Transport, account: Account, current: () => Account | undefined,
  getCall: () => Call | undefined, enqueue: (msg: FluxerMessage) => void, warn: () => void) {
  const settings = callSettings(account, account.voiceCall?.agentId);
  if (!settings?.liveSpeakerId) return;
  const { guildId, channelId, liveSpeakerId: userId } = settings;
  const bot = transport.botId;
  let listening: AbortController | undefined;
  let latest = 0n;
  const allowed = () => {
    const active = current();
    if (!active || active.token !== account.token || active.origin !== account.origin) return false;
    const policy = callSettings(active, settings.agentId);
    return policy?.channelId === channelId && policy.guildId === guildId &&
      policy.mediaOrigin === settings.mediaOrigin && policy.liveSpeakerId === userId &&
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
  return (msg: FluxerMessage) => {
    if (msg.scope === "direct" || msg.guildId !== guildId || msg.channelId !== channelId ||
        msg.senderId !== userId || msg.senderIsBot || userId === bot || !msg.mentionedIds.includes(bot) ||
        !isId(msg.id)) return false;
    const match = /^<@!?([0-9]+)>\s+\/(listen|unlisten)$/.exec(msg.text.trim());
    if (!match || match[1] !== bot) return false;
    if (BigInt(msg.id) <= latest) return true;
    latest = BigInt(msg.id);
    if (match[2] === "unlisten") {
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
    if (listening) return true;
    const controller = new AbortController();
    listening = controller;
    const signal = AbortSignal.any([controller.signal, call.signal, transport.signal]);
    const turns = liveTurns(signal);
    const pending = turns.clips;
    const fail = () => {
      if (signal.aborted) return;
      controller.abort();
      void announce("Live voice stopped or unavailable. Check your connection before opting in again.").catch(warn);
    };
    const check = () => {
      try { if (getCall() === call && allowed()) return true; } catch { /* stop below */ }
      fail();
      return false;
    };
    const watch = setInterval(check, 1000);
    signal.addEventListener("abort", () => {
      clearInterval(watch);
      pending.clear();
      listening = undefined;
    }, { once: true });
    const start = async () => {
      const lookup = categoryLookup();
      // Pin the participant synchronously; never transfer an opt-in to a
      // reconnection while resolving the category. Subscribe only once ready.
      let subscribe: (() => void) | undefined;
      const options = {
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
          signal, startedAt: clip.startedAt, durationMs: clip.durationMs,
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
        enqueue({ id, guildId, channelId, senderId: userId, senderName: msg.senderName, senderIsBot: false,
          text: "", mentionedIds: [bot], voiceMessage: { live } });
      }, fail, options);
      const categoryId = lookup ? (await lookup)?.categoryId : undefined;
      if (signal.aborted || !check()) return;
      options.endSilenceMs = behaviorOverrides(current()?.behaviorConfig, {
        guildId, channelId, metadata: { kind: "voice", categoryId },
      }).liveVoiceEndSilenceMs;
      subscribe?.();
      void announce(`🎙️ Live microphone enabled in <#${channelId}>.`, msg.id, signal, categoryId).catch(warn);
    };
    void start().catch(fail);
    return true;
  };
}

function takeOnce(pending: ReturnType<typeof liveTurns>["clips"], id: string, check: () => boolean) {
  return () => {
    const bytes = pending.get(id)?.bytes;
    pending.delete(id);
    return bytes && check() ? bytes : undefined;
  };
}
