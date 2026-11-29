type BotLoopOptions = {
  maxEvents?: number;
  windowSeconds?: number;
  cooldownSeconds?: number;
};

type PairState = {
  expiresAt: number;
  // Null means the pair is cooling down. Blocked events never extend expiry.
  timestamps: number[] | null;
};

const MAX_KEYS = 4096;

/** Create one guard per target bot account. The clock returns monotonic milliseconds. */
export function createBotLoopGuard(
  { maxEvents = 12, windowSeconds = 60, cooldownSeconds = 60 }: BotLoopOptions = {},
  now: () => number = () => performance.now(),
): (channelId: string, senderBotId: string) => boolean {
  const windowMs = windowSeconds * 1000;
  const cooldownMs = cooldownSeconds * 1000;
  const pairs = new Map<string, PairState>();
  // A lower bound: avoid scanning on every novel pair while all slots are live.
  let nextExpiry = Infinity;

  return (channelId, senderBotId) => {
    const time = now();
    const key = JSON.stringify([channelId, senderBotId]);
    let state = pairs.get(key);
    if (state && state.expiresAt <= time) {
      pairs.delete(key);
      state = undefined;
    }
    if (!state) {
      if (pairs.size >= MAX_KEYS && time >= nextExpiry) {
        nextExpiry = Infinity;
        for (const [otherKey, other] of pairs) {
          if (other.expiresAt <= time) pairs.delete(otherKey);
          else nextExpiry = Math.min(nextExpiry, other.expiresAt);
        }
      }
      // Do not evict live history: a new pair cannot displace a cooling pair.
      if (pairs.size >= MAX_KEYS) return false;
      state = { expiresAt: time, timestamps: [] };
      pairs.set(key, state);
    }

    const { timestamps } = state;
    if (timestamps === null) return false;
    let expired = 0;
    while (expired < timestamps.length && timestamps[expired] + windowMs <= time) expired++;
    if (expired) timestamps.splice(0, expired);

    const allow = timestamps.length + 1 <= maxEvents;
    if (allow) {
      timestamps.push(time);
      state.expiresAt = time + windowMs;
    } else {
      state.timestamps = null;
      state.expiresAt = time + cooldownMs;
    }
    nextExpiry = Math.min(nextExpiry, state.expiresAt);
    return allow;
  };
}
