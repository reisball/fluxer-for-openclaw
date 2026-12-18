import { randomBytes } from "node:crypto";
import type { FluxerMessage, Transport } from "./transport.ts";
import type { Listen } from "./live-voice.ts";
import type { ShareConfig } from "./share-call.ts";
import { acceptsChannel, acceptsCommunity, acceptsCommunitySender, isId, type Account } from "./channel.ts";

export type LiveInput = {
  anchor: string; signal: AbortSignal; startedAt: number; durationMs: number;
  take(): Buffer | undefined;
};
type Call = { signal: AbortSignal; listen: Listen };

// Only consume original MESSAGE_CREATE events. A model/tool invocation cannot
// manufacture the speaker's opt-in. The bot must already be in this room.
export function liveIngress(transport: Transport, account: Account, current: () => Account | undefined,
  getCall: () => Call | undefined, enqueue: (msg: FluxerMessage) => void, warn: () => void) {
  const settings = account.browserShare as ShareConfig | undefined;
  if (!settings?.enabled || !isId(settings.liveSpeakerId)) return;
  const { guildId, channelId, liveSpeakerId: userId } = settings;
  const bot = transport.botId;
  let listening: AbortController | undefined;
  let latest = 0n;
  const allowed = () => {
    const active = current();
    const policy = active?.browserShare as ShareConfig | undefined;
    return active?.enabled && active.token === account.token && active.origin === account.origin &&
      policy?.enabled === true && policy.channelId === channelId && policy.guildId === guildId &&
      policy.liveSpeakerId === userId && acceptsCommunity(active, guildId) && acceptsChannel(active, channelId) &&
      acceptsCommunitySender(active, channelId, userId);
  };
  const announce = (text: string) => {
    void transport.send(channelId, text, undefined, { signal: transport.signal, singleAttempt: true }).catch(warn);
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
      if (allowed()) announce("Live voice stopped.");
      return true;
    }
    const call = getCall();
    if (!allowed()) return true;
    if (!call || call.signal.aborted) {
      announce("Join the configured voice room with the bot first.");
      return true;
    }
    if (listening) return true;
    const controller = new AbortController();
    listening = controller;
    const signal = AbortSignal.any([controller.signal, call.signal, transport.signal]);
    const pending = new Map<string, Buffer>();
    const fail = () => {
      if (signal.aborted) return;
      controller.abort();
      announce("Live voice stopped or unavailable. Check your connection before opting in again.");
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
    try {
      call.listen(userId, signal, clip => {
        if (signal.aborted || !check()) return;
        if (pending.size >= 3) return fail();
        const id = (randomBytes(8).readBigUInt64LE() || 1n).toString();
        pending.set(id, clip.bytes);
        // Keep only a key in the inbound queue, so revocation frees waiting audio.
        const live: LiveInput = {
          anchor: msg.id, signal, startedAt: clip.startedAt, durationMs: clip.durationMs,
          take: takeOnce(pending, id, check),
        };
        enqueue({ id, guildId, channelId, senderId: userId, senderName: msg.senderName, senderIsBot: false,
          text: "", mentionedIds: [bot], voiceMessage: { live } });
      }, fail);
      if (!signal.aborted) announce("Live microphone reception enabled for your connection. Audio goes to OpenClaw for transcription. Mention me with /unlisten to stop.");
    } catch { fail(); }
    return true;
  };
}

function takeOnce(pending: Map<string, Buffer>, id: string, check: () => boolean) {
  return () => {
    const bytes = pending.get(id);
    pending.delete(id);
    return bytes && check() ? bytes : undefined;
  };
}
