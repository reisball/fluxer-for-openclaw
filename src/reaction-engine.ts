import type { FluxerReaction, Transport } from "./transport.ts";

type Binding = {
  channelId: string;
  guildId?: string;
  messageId: string;
  emojis: Iterable<string>;
  handle(event: FluxerReaction): Promise<void>;
};
type Lifetime =
  | { kind: "menu"; timeoutSeconds?: number }
  | { kind: "approval" | "question"; expiresAtMs: number; current(): boolean; onRelease(): void };
export type ReactionSlot = {
  active(): boolean;
  release(): void;
  bind(binding: Binding): Promise<void>;
};

export type ReactionEngine = ReturnType<typeof createReactionEngine>;

// One engine per connected account. Reserve before posting, then publish the
// handler before adding the first emoji. Only the handler can consume a click.
export function createReactionEngine(transport: Pick<Transport, "signal" | "botId" | "setOwnReaction">) {
  const { signal } = transport;
  const messages = new Map<string, { slot: ReactionSlot; binding: Binding }>();
  const pools = { menu: new Set<ReactionSlot>(), approval: new Set<ReactionSlot>(), question: new Set<ReactionSlot>() };
  signal.addEventListener("abort", () => {
    for (const pool of Object.values(pools)) for (const slot of pool) slot.release();
  }, { once: true });

  function reserve(lifetime: Lifetime): ReactionSlot | undefined {
    if (signal.aborted) return;
    const pool = pools[lifetime.kind];
    // Independent limits include in-flight sends. A menu flood must not
    // displace approvals or prevent their delivery.
    for (const entry of pool) if (!entry.active()) entry.release();
    if (pool.size >= 256) return;
    // Menu TTL starts at delivery. Other deadlines are fixed by the host;
    // moving the wall clock back must not extend it.
    let expiresAt = lifetime.kind === "menu" ? Infinity : lifetime.expiresAtMs;
    const deadline = performance.now() + (expiresAt - Date.now());
    let boundId: string | undefined;
    const slot: ReactionSlot = {
      active: () => pool.has(slot) && !signal.aborted && Date.now() < expiresAt && performance.now() < deadline,
      release() {
        if (!pool.delete(slot)) return;
        if (boundId !== undefined) messages.delete(boundId);
        if (lifetime.kind !== "menu") lifetime.onRelease();
      },
      async bind(binding) {
        if (boundId !== undefined) return;
        const { channelId, messageId, emojis } = binding;
        const previous = messages.get(messageId);
        if (previous && !previous.slot.active()) previous.slot.release();
        if (!slot.active() || messages.has(messageId)) return slot.release();
        if (lifetime.kind === "menu") expiresAt = Date.now() + (lifetime.timeoutSeconds ?? 120) * 1000;
        boundId = messageId;
        messages.set(messageId, { slot, binding });
        for (const emoji of emojis) {
          if (!slot.active() || (lifetime.kind !== "menu" && !lifetime.current())) return;
          try { await transport.setOwnReaction(channelId, messageId, emoji, false); }
          catch { /* Missing permissions must not disable manual reactions or text fallback. */ }
        }
      },
    };
    pool.add(slot);
    return slot;
  }

  async function react(event: FluxerReaction) {
    if (signal.aborted || event.userId === transport.botId) return;
    const entry = messages.get(event.messageId);
    if (!entry) return;
    const { slot, binding } = entry;
    if (!slot.active()) return slot.release();
    if (event.channelId !== binding.channelId ||
        (event.guildId !== undefined && event.guildId !== binding.guildId)) return;
    // Fluxer may omit guild_id. Use the original, verified destination.
    await binding.handle({ ...event, guildId: binding.guildId });
  }
  return { reserve, react };
}
