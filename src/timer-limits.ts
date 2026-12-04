// Node timers cannot schedule delays above a signed 32-bit millisecond count.
export const MAX_TIMER_MS = 2 ** 31 - 1;
export const MAX_TIMER_SECONDS = Math.floor(MAX_TIMER_MS / 1_000);
