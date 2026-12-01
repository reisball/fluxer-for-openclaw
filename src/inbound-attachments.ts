import { unlink } from "node:fs/promises";
import { attachmentExpiry, publicMediaUrl } from "./attachment-url.ts";
import { isSafeAttachmentFilename } from "./attachment-filename.ts";

export const DEFAULT_ATTACHMENT_FILE_BYTES = 32 * 1024 * 1024;
// Scan at most one Fluxer message worth of attachment metadata.
const MAX_WIRE_ATTACHMENTS = 10;
// Bound disk writes per admitted message even when the operator raises defaults.
export const MAX_ATTACHMENT_TRANSFER_BYTES = 500_000_000;
export type InboundAttachmentLimits = Readonly<{ maxCount: number; maxFileBytes: number; maxTotalBytes: number }>;
const defaultLimits: InboundAttachmentLimits = {
  maxCount: MAX_WIRE_ATTACHMENTS, maxFileBytes: DEFAULT_ATTACHMENT_FILE_BYTES, maxTotalBytes: 64 * 1024 * 1024,
};

export function resolveInboundAttachmentLimits(raw: unknown): InboundAttachmentLimits | undefined {
  if (raw === undefined) return { ...defaultLimits };
  if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
      Object.keys(raw).some(key => !Object.hasOwn(defaultLimits, key))) return;
  const read = (key: keyof InboundAttachmentLimits, max: number) => {
    const value = Object.hasOwn(raw, key) ? (raw as Record<string, unknown>)[key] : defaultLimits[key];
    return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max ? value : undefined;
  };
  const maxCount = read("maxCount", MAX_WIRE_ATTACHMENTS);
  const maxFileBytes = read("maxFileBytes", MAX_ATTACHMENT_TRANSFER_BYTES);
  const maxTotalBytes = read("maxTotalBytes", MAX_ATTACHMENT_TRANSFER_BYTES);
  if (maxCount === undefined || maxFileBytes === undefined || maxTotalBytes === undefined ||
      maxFileBytes > maxTotalBytes) return;
  return { maxCount, maxFileBytes, maxTotalBytes };
}
// Match the native detector's previous buffer-path sniff window; the stream
// writer uses only 16 KiB. Retain at most this prefix of one generic file.
const MIME_SNIFF_BYTES = 1024 * 1024;
const STREAM_SNIFF_BYTES = 16 * 1024;
const DOWNLOAD_TIMEOUT_MS = 10_000;
const SNOWFLAKE = /^[1-9][0-9]{0,19}$/;
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
type ImageType = typeof IMAGE_TYPES[number];

type AttachmentFormat = { kind: "image"; contentType: ImageType } | { kind: "file"; contentType: string };
export type InboundAttachment = AttachmentFormat & {
  id: string;
  fileName: string;
  size: number;
  url: string;
  expiresAt?: number;
};

export type StoredAttachment = {
  kind: AttachmentFormat["kind"];
  contentType: AttachmentFormat["contentType"];
  fileName: string;
  path: string;
};

// The public media-store SDK owns temporary files and publication.
export type MediaStreamWriter = typeof import("openclaw/plugin-sdk/media-store").saveMediaStream;

function baseMime(value: unknown) {
  return typeof value === "string" ? value.split(";", 1)[0].trim().toLowerCase() : "";
}

export function normalizeAttachments(
  raw: unknown, origins: readonly string[], channelId: string, limits = defaultLimits,
) {
  const attachments: InboundAttachment[] = [];
  const seen = new Set<string>();
  let unavailableFile = false;
  if (!Array.isArray(raw) || !SNOWFLAKE.test(channelId)) return { attachments, unavailableFile };
  for (const value of raw.slice(0, MAX_WIRE_ATTACHMENTS)) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
    const { id, filename, size, content_type, url, expired, expires_at } = value;
    if (typeof id !== "string" || !SNOWFLAKE.test(id) || seen.has(id)) continue;
    const mime = baseMime(content_type);
    const imageType = IMAGE_TYPES.find(type => type === mime);
    const format: AttachmentFormat = imageType
      ? { kind: "image", contentType: imageType }
      : { kind: "file", contentType: mime || "application/octet-stream" };
    const expiresAt = attachmentExpiry(expires_at);
    if (!isSafeAttachmentFilename(filename) || typeof size !== "number" || !Number.isSafeInteger(size) ||
        size < 1 || size > limits.maxFileBytes || (expired !== undefined && expired !== false) ||
        expiresAt === null || attachments.length === limits.maxCount) {
      if (format.kind === "file") unavailableFile = true;
      continue;
    }
    const approvedUrl = publicMediaUrl(url, origins, channelId, id, filename);
    if (!approvedUrl) {
      if (format.kind === "file") unavailableFile = true;
      continue;
    }
    seen.add(id);
    attachments.push({ ...format, id, fileName: filename, size, url: approvedUrl,
      ...(expiresAt === undefined ? {} : { expiresAt }) });
  }
  return { attachments, unavailableFile };
}

const pngMagic = Buffer.from("89504e470d0a1a0a", "hex");
const pngEnd = Buffer.from("0000000049454e44ae426082", "hex");

function matchesImageType(head: Buffer, tail: Buffer, size: number, contentType: ImageType) {
  // Check the format's byte markers independently of all MIME metadata. This
  // identifies a container, not whether the full image can be decoded.
  if (contentType === "image/png") {
    return size >= 45 && head.subarray(0, 8).equals(pngMagic) &&
      head.readUInt32BE(8) === 13 && head.toString("latin1", 12, 16) === "IHDR" &&
      head.readUInt32BE(16) > 0 && head.readUInt32BE(20) > 0 && tail.equals(pngEnd);
  }
  if (contentType === "image/jpeg") {
    return size >= 12 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff &&
      head[3] > 0xbf && head[3] < 0xff && tail.at(-2) === 0xff && tail.at(-1) === 0xd9;
  }
  return size >= 20 && head.toString("latin1", 0, 4) === "RIFF" &&
    head.readUInt32LE(4) === size - 8 && head.toString("latin1", 8, 12) === "WEBP" &&
    ["VP8 ", "VP8L", "VP8X"].includes(head.toString("latin1", 12, 16)) &&
    head.readUInt32LE(16) > 0 && head.readUInt32LE(16) <= size - 20;
}

export async function storeAttachments(
  attachments: readonly InboundAttachment[],
  origins: readonly string[],
  channelId: string,
  lifetime: AbortSignal,
  saveMediaStream: MediaStreamWriter,
  limits = defaultLimits,
): Promise<StoredAttachment[]> {
  // One shared deadline including response headers, streamed bodies and storage.
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]);
  let remaining = limits.maxTotalBytes;
  const stored: StoredAttachment[] = [];
  for (const attachment of attachments.slice(0, limits.maxCount)) {
    const { id, fileName, size, contentType, url, expiresAt, kind } = attachment;
    const imageType = kind === "image" ? attachment.contentType : undefined;
    if (signal.aborted || remaining === 0) break;
    if (size > remaining || size < 1 || size > limits.maxFileBytes || !Number.isSafeInteger(size) ||
        (expiresAt !== undefined && expiresAt <= Date.now()) ||
        !isSafeAttachmentFilename(fileName) || !publicMediaUrl(url, origins, channelId, id, fileName)) continue;
    try {
      const response = await fetch(url, { signal, redirect: "error", credentials: "omit",
        headers: { Accept: imageType ?? "*/*", "Accept-Encoding": "identity" } });
      const declared = response.headers.get("content-length");
      const mime = baseMime(response.headers.get("content-type"));
      const encoding = response.headers.get("content-encoding");
      if (signal.aborted || response.status !== 200 || response.redirected || (imageType !== undefined && mime !== imageType) ||
          (encoding !== null && encoding.toLowerCase() !== "identity") ||
          (declared !== null && (!/^\d+$/.test(declared) || Number(declared) !== size)) || !response.body) {
        void response.body?.cancel().catch(() => {});
        continue;
      }
      const reader = response.body.getReader();
      try {
        const mimePrefix = !imageType && size > STREAM_SNIFF_BYTES
          ? Buffer.allocUnsafe(Math.min(size, MIME_SNIFF_BYTES))
          : undefined;
        let detectedMime: string | undefined;
        async function* checkedBody() {
          // Keep the existing image container checks without retaining the file.
          const head = imageType && Buffer.alloc(24);
          const tail = imageType && Buffer.alloc(12);
          let offset = 0;
          while (true) {
            signal.throwIfAborted();
            const { done, value } = await reader.read();
            signal.throwIfAborted();
            if (done) break;
            // Rejected responses still consume the shared transfer budget.
            remaining = Math.max(0, remaining - value.byteLength);
            if (value.byteLength > size - offset) throw new Error("Fluxer attachment exceeded declared size");
            if (head && tail) {
              if (offset < head.length) head.set(value.subarray(0, head.length - offset), offset);
              if (value.byteLength >= tail.length) tail.set(value.subarray(-tail.length));
              else {
                tail.copyWithin(0, value.byteLength);
                tail.set(value, tail.length - value.byteLength);
              }
            }
            if (mimePrefix && offset < mimePrefix.length) {
              mimePrefix.set(value.subarray(0, mimePrefix.length - offset), offset);
            }
            offset += value.byteLength;
            yield value;
          }
          // Throw before the SDK publishes its temporary file.
          if (offset !== size || (imageType && head && tail && !matchesImageType(head, tail, size, imageType))) {
            throw new Error("Invalid Fluxer attachment body");
          }
          if (mimePrefix) {
            const { detectMime } = await import("openclaw/plugin-sdk/media-mime");
            detectedMime = await detectMime({ buffer: mimePrefix, headerMime: mime || contentType, filePath: fileName });
          }
        }
        const saved = await saveMediaStream(checkedBody(), mime || contentType, "inbound", size, fileName,
          undefined, { assertCommitAllowed: () => signal.throwIfAborted(), durable: true });
        stored.push({ kind, path: saved.path, contentType: imageType ?? detectedMime ?? saved.contentType ?? (mime || contentType), fileName });
      } finally {
        void reader.cancel().catch(() => {});
      }
    } catch { /* Failed, timed-out or redirected downloads are unavailable. */ }
  }
  if (!lifetime.aborted) return stored;
  // The SDK rolls back the active stream. Its successfully committed siblings
  // still belong to this abandoned batch, which never hands their paths off.
  await Promise.allSettled(stored.map(({ path }) => unlink(path)));
  return [];
}
