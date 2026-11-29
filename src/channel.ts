import type { FluxerMessage, Transport } from "./transport.ts";

export const channel = "fluxer";
export const accountId = "default";
export const textChunkLimit = 1900;
const levels = ["debug", "info", "warn", "error"] as const;
const maxPending = 32;
const recentLimit = 2048;

export const isId = (value: unknown): value is string =>
  typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value);

export function resolveAccount(cfg: any, env = process.env) {
  const raw = cfg.channels?.fluxer;
  return {
    accountId,
    enabled: raw?.enabled === true,
    origin: raw?.origin,
    guildId: raw?.guildId,
    channelId: raw?.channelId,
    agentId: raw?.agentId,
    logLevel: levels.includes(raw?.logLevel) ? raw.logLevel : "info",
    token: env.FLUXER_BOT_TOKEN?.trim(),
  };
}

// OpenClaw passes accountId as the second positional argument, never an environment.
export function resolveChannelAccount(cfg: unknown, _accountId?: string) {
  return resolveAccount(cfg);
}

export type Account = ReturnType<typeof resolveAccount>;

export function configurationError(account: Account) {
  try {
    const parsed = new URL(account.origin);
    if (!/^https:\/\/[^/?#@]+\/?$/i.test(account.origin) ||
        parsed.protocol !== "https:" || parsed.username || parsed.password ||
        parsed.pathname !== "/" || parsed.search || parsed.hash) throw new Error();
  } catch {
    return "origin must be an HTTPS origin without credentials or path";
  }
  if (!isId(account.guildId) || !isId(account.channelId)) return "guildId and channelId are required";
  if (typeof account.agentId !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(account.agentId)) {
    return "agentId must name the intended OpenClaw agent";
  }
  if (!account.token) return "FLUXER_BOT_TOKEN is required in the Gateway environment";
}

export function createLogger(ctx: any) {
  return (level: typeof levels[number], event: string) => {
    if (levels.indexOf(level) < levels.indexOf(ctx.account.logLevel)) return;
    const line = JSON.stringify({ timestamp: new Date().toISOString(), level, service: "openclaw-fluxer", accountId, event });
    ctx.log?.[level]?.(line);
  };
}

export function inboundTrigger(message: FluxerMessage, account: Account, botId: string) {
  if (!isId(botId) || !isId(message.id) || !isId(message.senderId) ||
      message.senderIsBot !== false || message.senderId === botId ||
      message.guildId !== account.guildId || message.channelId !== account.channelId) return;
  const mention = message.mentionedIds.includes(botId);
  const reply = isId(message.referenceId) && message.referencedAuthorId === botId;
  if (!mention && !reply) return;
  const body = message.text.replaceAll(`<@${botId}>`, "").replaceAll(`<@!${botId}>`, "").trim();
  return body ? { body, mention, reply } : undefined;
}

export function createQueue(
  signal: AbortSignal,
  consume: (message: FluxerMessage) => Promise<void>,
  report: (level: "warn" | "error", event: string) => void,
) {
  const waiting: FluxerMessage[] = [];
  const seen = new Set<string>();
  let draining = false;
  async function drain() {
    if (draining) return;
    draining = true;
    try {
      while (!signal.aborted && waiting.length) {
        const message = waiting.shift()!;
        try {
          await consume(message);
        } catch {
          if (!signal.aborted) report("error", "inbound_dispatch_failed");
        }
      }
    } finally {
      if (signal.aborted) waiting.length = 0;
      draining = false;
    }
  }
  return (message: FluxerMessage) => {
    if (signal.aborted || seen.has(message.id)) return;
    if (waiting.length >= maxPending) return report("warn", "inbound_queue_full");
    seen.add(message.id);
    if (seen.size > recentLimit) seen.delete(seen.values().next().value!);
    waiting.push(message);
    void drain();
  };
}

const typingEveryMs = 7000;
export function startTyping(transport: Transport, target: string, log: ReturnType<typeof createLogger>) {
  let pending = false;
  const emit = async () => {
    if (pending) return;
    pending = true;
    try {
      await transport.typing(target);
    } catch {
      log("debug", "typing_failed");
    } finally {
      pending = false;
    }
  };
  void emit();
  const timer = setInterval(emit, typingEveryMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

export async function dispatchInbound(ctx: any, transport: Transport, message: FluxerMessage, log: ReturnType<typeof createLogger>) {
  const { account, channelRuntime: runtime, cfg, abortSignal } = ctx;
  const trigger = inboundTrigger(message, account, transport.botId);
  if (!trigger || abortSignal.aborted) return;
  const peer = { kind: "channel", id: message.channelId };
  const address = `fluxer:${message.channelId}`;
  const route = runtime.routing.resolveAgentRoute({
    cfg, channel, accountId, peer, guildId: message.guildId,
  });
  if (route.agentId !== account.agentId || !route.matchedBy?.startsWith("binding.")) {
    log("warn", "agent_binding_missing_or_mismatched");
    return;
  }
  const ctxPayload = await runtime.inbound.buildContext({
    channel, accountId, messageId: message.id, from: address,
    sender: { id: message.senderId, name: message.senderName, isBot: false, isSelf: false },
    conversation: { ...peer, nativeChannelId: message.channelId, spaceId: message.guildId, routePeer: peer },
    route: { agentId: route.agentId, accountId, routeSessionKey: route.sessionKey },
    reply: { to: address, originatingTo: address, nativeChannelId: message.channelId, replyToId: message.referenceId },
    message: { body: trigger.body, bodyForAgent: trigger.body, rawBody: trigger.body },
    access: {
      commands: { authorized: false },
      mentions: {
        canDetectMention: true, wasMentioned: true, requireMention: true,
        explicitlyMentionedBot: trigger.mention, mentionedUserIds: message.mentionedIds,
        implicitMentionKinds: trigger.reply ? ["reply_to_bot"] : [],
      },
    },
  });
  if (abortSignal.aborted) return;
  const stopTyping = startTyping(transport, message.channelId, log);
  abortSignal.addEventListener("abort", stopTyping, { once: true });
  log("debug", "inbound_dispatched");
  try {
    await runtime.inbound.dispatch({
      cfg, channel, accountId, route: { agentId: route.agentId, sessionKey: route.sessionKey }, ctxPayload,
      delivery: {
        durable: false,
        deliver: async (payload: { text?: string }) => {
          if (abortSignal.aborted || !payload.text?.trim()) return;
          for (const chunk of runtime.text.chunkText(payload.text, textChunkLimit)) {
            if (abortSignal.aborted) return;
            await transport.send(message.channelId, chunk, message.id);
          }
        },
        onError: () => log("error", "reply_delivery_failed"),
      },
      replyPipeline: {},
      record: { onRecordError: () => log("warn", "session_record_failed") },
    });
  } finally {
    abortSignal.removeEventListener("abort", stopTyping);
    stopTyping();
  }
}

export function normalizeTarget(to: unknown): string | undefined {
  const id = typeof to === "string" ? to.replace(/^fluxer:/, "") : undefined;
  return isId(id) ? id : undefined;
}
