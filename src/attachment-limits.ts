export const DEFAULT_ATTACHMENT_FILE_BYTES = 50_000_000;
// Bound attachment batches independently of upstream limits.
export const MAX_WIRE_ATTACHMENTS = 50;
// Bound local transfers even when the operator raises defaults.
export const MAX_ATTACHMENT_TRANSFER_BYTES = 500_000_000;
export type AttachmentLimits = Readonly<{ maxCount: number; maxFileBytes: number; maxTotalBytes: number }>;
export const defaultAttachmentLimits: AttachmentLimits = Object.freeze({
  maxCount: MAX_WIRE_ATTACHMENTS, maxFileBytes: DEFAULT_ATTACHMENT_FILE_BYTES, maxTotalBytes: 200_000_000,
});

export function resolveAttachmentLimits(raw: unknown): AttachmentLimits | undefined {
  if (raw === undefined) return { ...defaultAttachmentLimits };
  if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
      Object.keys(raw).some(key => !Object.hasOwn(defaultAttachmentLimits, key))) return;
  const read = (key: keyof AttachmentLimits, max: number) => {
    const value = Object.hasOwn(raw, key) ? (raw as Record<string, unknown>)[key] : defaultAttachmentLimits[key];
    return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max ? value : undefined;
  };
  const maxCount = read("maxCount", MAX_WIRE_ATTACHMENTS);
  const maxFileBytes = read("maxFileBytes", MAX_ATTACHMENT_TRANSFER_BYTES);
  const maxTotalBytes = read("maxTotalBytes", MAX_ATTACHMENT_TRANSFER_BYTES);
  if (maxCount === undefined || maxFileBytes === undefined || maxTotalBytes === undefined ||
      maxFileBytes > maxTotalBytes) return;
  return { maxCount, maxFileBytes, maxTotalBytes };
}
