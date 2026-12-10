import { MAX_TIMER_MS, MAX_TIMER_SECONDS } from "./timer-limits.ts";

export const DEFAULT_ATTACHMENT_FILE_BYTES = 50_000_000;
// Bound attachment batches independently of upstream limits.
export const MAX_WIRE_ATTACHMENTS = 50;
// Bound local transfers even when the operator raises defaults.
export const MAX_ATTACHMENT_TRANSFER_BYTES = 500_000_000;
export type AttachmentLimits = Readonly<{ maxCount: number; maxFileBytes: number; maxTotalBytes: number }>;
export const defaultAttachmentLimits: AttachmentLimits = Object.freeze({
  maxCount: MAX_WIRE_ATTACHMENTS, maxFileBytes: DEFAULT_ATTACHMENT_FILE_BYTES, maxTotalBytes: 200_000_000,
});

const DEFAULT_TRANSFER_BITS_PER_SECOND = 2_000_000;
const defaultOutboundAttachmentTiming = {
  preparationTimeoutSeconds: 300, uploadBaseTimeoutSeconds: 30, assumedUploadBitsPerSecond: DEFAULT_TRANSFER_BITS_PER_SECOND,
};
export type OutboundAttachmentTiming = Readonly<typeof defaultOutboundAttachmentTiming>;
export type OutboundAttachmentSettings = AttachmentLimits & OutboundAttachmentTiming;

export function resolveAttachmentLimits(raw: unknown): AttachmentLimits | undefined {
  return resolveIntegers(raw, defaultAttachmentLimits, {
    maxCount: MAX_WIRE_ATTACHMENTS, maxFileBytes: MAX_ATTACHMENT_TRANSFER_BYTES,
    maxTotalBytes: MAX_ATTACHMENT_TRANSFER_BYTES,
  });
}

export function resolveOutboundAttachmentSettings(raw: unknown): OutboundAttachmentSettings | undefined {
  return resolveIntegers(raw, { ...defaultAttachmentLimits, ...defaultOutboundAttachmentTiming }, {
    maxCount: MAX_WIRE_ATTACHMENTS, maxFileBytes: MAX_ATTACHMENT_TRANSFER_BYTES,
    maxTotalBytes: MAX_ATTACHMENT_TRANSFER_BYTES,
    preparationTimeoutSeconds: MAX_TIMER_SECONDS, uploadBaseTimeoutSeconds: MAX_TIMER_SECONDS,
    assumedUploadBitsPerSecond: Number.MAX_SAFE_INTEGER,
  });
}

function resolveIntegers<T extends AttachmentLimits>(raw: unknown, defaults: T, maxima: Record<keyof T, number>): T | undefined {
  if (raw === undefined) return { ...defaults };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const settings = { ...defaults };
  for (const [k, value] of Object.entries(raw)) {
    if (!Object.hasOwn(defaults, k)) return;
    const key = k as keyof T;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > maxima[key]) return;
    Object.assign(settings, { [key]: value });
  }
  return settings.maxFileBytes <= settings.maxTotalBytes ? settings : undefined;
}

export function attachmentUploadTimeoutMs(bytes: number, timing = defaultOutboundAttachmentTiming) {
  return Math.min(MAX_TIMER_MS, timing.uploadBaseTimeoutSeconds * 1_000 +
    Math.ceil(bytes * 8_000 / timing.assumedUploadBitsPerSecond));
}

// Native voice POST and individual inbound files retain ten seconds of fixed
// overhead, plus transfer time at the ordinary upload default rate.
export function mediaTransferTimeoutMs(bytes: number) {
  return 10_000 + Math.ceil(bytes * 8_000 / DEFAULT_TRANSFER_BITS_PER_SECOND);
}

// Start the idle budget before headers. Readers pause it only on real bytes
// (or EOF), so empty chunks cannot keep a stalled transfer alive.
export function inboundTransferDeadline(bytes: number, lifetime: AbortSignal) {
  const absolute = AbortSignal.timeout(mediaTransferTimeoutMs(bytes));
  const idle = new AbortController();
  const signal = AbortSignal.any([lifetime, absolute, idle.signal]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  function waitForProgress() {
    timer ??= setTimeout(() => idle.abort(), 10_000);
  }
  function stopIdleTimer() {
    clearTimeout(timer);
    timer = undefined;
  }
  waitForProgress();
  return { signal, waitForProgress, stopIdleTimer, get timedOut() { return idle.signal.aborted || absolute.aborted; } };
}
