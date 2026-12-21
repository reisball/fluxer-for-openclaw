import { createHash } from "node:crypto";
import type { PluginRuntime } from "openclaw/plugin-sdk/channel-core";
import type { Account } from "./channel.ts";
import type { FluxerMessage, Transport } from "./transport.ts";

export type IngressState = Pick<PluginRuntime["state"], "openChannelIngressQueue" | "openChannelIngressDrain">;

type Envelope = {
  v: 1;
  identity: string;
  channelId: string;
  guildId?: string;
  senderId: string;
  digest: string;
  binding: string;
};
type Row = { id: string; receivedAt: number; payload: Envelope };
type MayRead = (message: FluxerMessage, binding: string, signal: AbortSignal) => Promise<boolean>;
type Pass = {
  id: string;
  mayRead: MayRead;
  live?: FluxerMessage;
  committed?: { message: FluxerMessage; binding: string };
};

export function resolveRecovery(value: unknown = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !["enabled", "maxAgeMinutes", "maxEntries"].includes(key))) return;
  const { enabled = false, maxAgeMinutes = 15, maxEntries = 32 } = value as Record<string, unknown>;
  if (typeof enabled !== "boolean" ||
      typeof maxAgeMinutes !== "number" || !Number.isSafeInteger(maxAgeMinutes * 60_000) ||
      !Number.isInteger(maxAgeMinutes) || maxAgeMinutes < 0 ||
      typeof maxEntries !== "number" || !Number.isSafeInteger(maxEntries) || maxEntries < 0) return;
  return { enabled, maxAgeMinutes, maxEntries };
}

const terminalRetention = {
  completedTtlMs: 24 * 60 * 60_000, completedMaxEntries: 2048,
  failedTtlMs: 15 * 60_000, failedMaxEntries: 32,
};
const hash = (values: unknown[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
const id = (value: unknown) => typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value);
function digest(identity: string, message: FluxerMessage, botId: string) {
  return hash([identity, message.id, message.channelId, message.guildId, message.scope,
    message.senderId, message.senderIsBot, message.mentionedIds.includes(botId), message.text]);
}

export function bindingDigest(route: { agentId: string; sessionKey: string }) {
  return hash([route.agentId, route.sessionKey]);
}

export function plainText(message: FluxerMessage) {
  return message.senderIsBot === false && !message.referenceId && !message.referencedAuthorId &&
    !message.inboundAttachments && !message.stickers?.length && !message.voiceMessage;
}

// The keyed RAM queue owns ordering across text,
// commands and media. Each durable slot drives at most one SDK claim.
export async function openIngressRecovery(state: IngressState | undefined, account: Account, transport: Transport,
  warn: (event: string) => void) {
  const { signal, botId } = transport;
  const identity = hash([account.accountId, new URL(account.origin).origin, botId]);
  if (!state) throw new Error("Missing Fluxer ingress runtime");
  if (!account.inboundRecovery?.enabled) throw new Error("Missing Fluxer recovery opt-in");
  const { maxAgeMinutes, maxEntries } = account.inboundRecovery;
  const maxAgeMs = maxAgeMinutes * 60_000;
  const startedAt = Date.now();
  const queue = state.openChannelIngressQueue<Envelope>({ accountId: account.accountId });
  if (!queue.enqueueAuthorized) throw new Error("Fluxer requires guarded ingress");
  let pass: Pass | undefined;

  async function resolve(row: Row, abortSignal: AbortSignal, current: Pass) {
    const p = row.payload;
    if (p?.v !== 1 || p.identity !== identity || transport.botId !== botId ||
        !id(row.id) || !id(p.channelId) || !id(p.senderId) || (p.guildId !== undefined && !id(p.guildId)) ||
        typeof p.digest !== "string" || !/^[0-9a-f]{64}$/.test(p.digest) ||
        typeof p.binding !== "string" || !/^[0-9a-f]{64}$/.test(p.binding) ||
        !Number.isFinite(row.receivedAt)) return;
    let message = current.live;
    if (!message) {
      // SDK pruning uses last update, not receipt. Freeze eligibility at startup:
      // waiting behind an earlier turn cannot age a recovered message out.
      if (maxAgeMs && startedAt - row.receivedAt >= maxAgeMs) return;
      // ID-only preflight, never a dispatchable reconstruction of the text.
      const allowed = await current.mayRead({
        id: row.id, channelId: p.channelId, ...(p.guildId ? { guildId: p.guildId } : { scope: "direct" }),
        senderId: p.senderId, senderIsBot: false, text: "", mentionedIds: [],
      }, p.binding, abortSignal);
      if (!allowed || abortSignal.aborted) return;
      message = await transport.readIngressMessage(p.channelId, row.id, p.guildId, p.senderId, abortSignal);
    }
    if (!message || !plainText(message) || message.id !== row.id || message.senderId !== p.senderId ||
        message.channelId !== p.channelId || message.guildId !== p.guildId ||
        (message.scope === "direct") !== (p.guildId === undefined) ||
        digest(identity, message, botId) !== p.digest) return;
    return message;
  }

  const drain = state.openChannelIngressDrain<Envelope>({
    queue, abortSignal: signal, startLimit: 1,
    // A previous slot can leave an orphan pending. Prefer this slot and
    // isolate retry backoff by ID; the caller serializes drain passes.
    prioritizePending: row => row.id === pass?.id,
    formatError: () => "fluxer_ingress_failed", onLog: () => warn("ingress_drain_failed"),
    async dispatchClaimedEvent(claim, lifecycle) {
      const current = pass;
      if (!current || current.id !== claim.id) {
        warn("ingress_slot_unavailable");
        return { kind: "pending" } as const;
      }
      const active = AbortSignal.any([signal, lifecycle.abortSignal]);
      const message = await resolve(claim, active, current).catch(() => undefined);
      if (active.aborted) return { kind: "pending" } as const;
      // Terminal rejection or irreversible dequeue. Do not start *any*
      // effects unless this precise claim won a confirmed tombstone.
      if (await queue.complete(claim)) {
        if (!message) warn("ingress_message_unavailable");
        else if (!active.aborted && transport.botId === botId) current.committed = { message, binding: claim.payload.binding };
      } else warn("ingress_claim_lost");
      return { kind: "transferred" } as const;
    },
  });
  const dispose = () => drain.dispose();
  signal.addEventListener("abort", dispose, { once: true });
  let pending: Row[];
  try {
    signal.throwIfAborted();
    await drain.recoverStaleClaims();
    // Zero disables a limit; passing zero to the SDK would delete all pending rows.
    await queue.prune({
      ...terminalRetention,
      ...(maxAgeMs ? { pendingTtlMs: maxAgeMs } : {}),
      ...(maxEntries ? { pendingMaxEntries: maxEntries } : {}),
    });
    pending = await queue.listPending({ limit: "all", orderBy: "received" });
    signal.throwIfAborted();
  } catch (error) {
    signal.removeEventListener("abort", dispose);
    dispose();
    throw error;
  }

  let receivedAt = pending.reduce((last, row) => Math.max(last, row.receivedAt), 0);
  return {
    ...recoveryWindow(pending),
    // Persist while earlier turns are still running, not at dequeue.
    async persist(message: FluxerMessage, binding: string, assertCurrent: () => void) {
      signal.throwIfAborted();
      receivedAt = Math.max(Date.now(), receivedAt + 1);
      const result = await queue.enqueueAuthorized!(message.id, {
        v: 1, identity, binding, channelId: message.channelId, senderId: message.senderId,
        ...(message.guildId ? { guildId: message.guildId } : {}), digest: digest(identity, message, botId),
      }, {
        laneKey: message.id, receivedAt,
        assertCurrent() {
          signal.throwIfAborted();
          if (transport.botId !== botId) throw new Error("Fluxer identity changed");
          assertCurrent();
        },
      });
      return result.kind === "accepted";
    },
    // Called serially by the account dispatch queue. Never let a turn
    // exception reach the SDK retry policy after irreversible dequeue.
    async take(id: string, mayRead: MayRead, message?: FluxerMessage) {
      signal.throwIfAborted();
      const current: Pass = { id, mayRead, live: message };
      pass = current;
      try {
        if ((await drain.drainOnce()).started) await drain.waitForIdle();
        else if (!signal.aborted) warn("ingress_slot_unavailable");
        await queue.prune(terminalRetention).catch(() => warn("ingress_prune_failed"));
        return current.committed;
      } finally {
        pass = undefined;
      }
    },
  };
}

export type IngressRecovery = Awaited<ReturnType<typeof openIngressRecovery>>;

// Index only existing durable IDs, never new overflow. An older installation
// can have more records than fit in the dispatch window. A row is eligible
// when it heads both queues: different DMs can share a session, and a native
// conversation can change bindings. Neither key authorizes a read or a turn.
function recoveryWindow(rows: Row[]) {
  const pending = new Set<string>();
  const hints = new Map<string, Envelope>();
  const lanes = new Map<string, Set<string>>();
  const heads = new Set<string>();
  for (const { id: mid, payload: p } of rows) {
    pending.add(mid);
    if (!p || typeof p.binding !== "string" || !/^[0-9a-f]{64}$/.test(p.binding) ||
        !id(p.channelId) || !id(p.senderId) || (p.guildId !== undefined && !id(p.guildId))) continue;
    hints.set(mid, p);
    for (const key of [p.channelId, p.binding]) {
      const lane = lanes.get(key) ?? new Set<string>();
      lane.add(mid);
      lanes.set(key, lane);
    }
    if (first(p.channelId) === mid && first(p.binding) === mid) heads.add(mid);
  }
  function first(key: string) { return lanes.get(key)?.values().next().value; }
  return {
    pending,
    precedes(channelId: string, binding?: string) {
      return lanes.has(channelId) || (binding !== undefined && lanes.has(binding));
    },
    refill(full: () => boolean, schedule: (hint: FluxerMessage) => boolean) {
      for (const mid of heads) {
        if (full()) break;
        const p = hints.get(mid)!;
        if (!schedule({
          id: mid, channelId: p.channelId, ...(p.guildId ? { guildId: p.guildId } : { scope: "direct" }),
          senderId: p.senderId, senderIsBot: false, text: "", mentionedIds: [],
        })) continue;
        heads.delete(mid);
        hints.delete(mid);
        for (const key of [p.channelId, p.binding]) {
          const lane = lanes.get(key)!;
          lane.delete(mid);
          if (!lane.size) lanes.delete(key);
          const next = first(key);
          if (next) {
            const row = hints.get(next)!;
            if (first(row.channelId) === next && first(row.binding) === next) heads.add(next);
          }
        }
      }
    },
  };
}
