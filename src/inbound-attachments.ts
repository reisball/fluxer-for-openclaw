import { attachmentExpiry, publicMediaUrl } from "./attachment-url.ts";
import { isSafeAttachmentFilename } from "./attachment-filename.ts";

export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
// Preserve the existing wire scan and transfer ceilings. These are local
// resource budgets, not Fluxer upload or OpenClaw model limits.
const MAX_WIRE_ATTACHMENTS = 10;
const MAX_TRANSFER_BYTES = 10 * 1024 * 1024;
export type InboundAttachmentLimits = Readonly<{ maxCount: number; maxFileBytes: number; maxTotalBytes: number }>;
const defaultLimits: InboundAttachmentLimits = {
  maxCount: 3, maxFileBytes: MAX_ATTACHMENT_BYTES, maxTotalBytes: MAX_TRANSFER_BYTES,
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
  const maxFileBytes = read("maxFileBytes", MAX_TRANSFER_BYTES);
  const maxTotalBytes = read("maxTotalBytes", MAX_TRANSFER_BYTES);
  if (maxCount === undefined || maxFileBytes === undefined || maxTotalBytes === undefined ||
      maxFileBytes > maxTotalBytes) return;
  return { maxCount, maxFileBytes, maxTotalBytes };
}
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

export type DownloadedAttachment = {
  kind: AttachmentFormat["kind"];
  contentType: AttachmentFormat["contentType"];
  fileName: string;
  bytes: Buffer;
};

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

function matchesImageType(bytes: Buffer, contentType: ImageType) {
  // Check the format's byte markers independently of all MIME metadata. This
  // identifies a container, not whether the full image can be decoded.
  if (contentType === "image/png") {
    return bytes.length >= 45 && bytes.subarray(0, 8).equals(pngMagic) &&
      bytes.readUInt32BE(8) === 13 && bytes.toString("latin1", 12, 16) === "IHDR" &&
      bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0 && bytes.subarray(-12).equals(pngEnd);
  }
  if (contentType === "image/jpeg") {
    return bytes.length >= 12 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff &&
      bytes[3] > 0xbf && bytes[3] < 0xff && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9;
  }
  return bytes.length >= 20 && bytes.toString("latin1", 0, 4) === "RIFF" &&
    bytes.readUInt32LE(4) === bytes.length - 8 && bytes.toString("latin1", 8, 12) === "WEBP" &&
    ["VP8 ", "VP8L", "VP8X"].includes(bytes.toString("latin1", 12, 16)) &&
    bytes.readUInt32LE(16) > 0 && bytes.readUInt32LE(16) <= bytes.length - 20;
}

export async function downloadAttachments(
  attachments: readonly InboundAttachment[],
  origins: readonly string[],
  channelId: string,
  lifetime: AbortSignal,
  limits = defaultLimits,
): Promise<DownloadedAttachment[]> {
  // One shared deadline including response headers and streamed bodies.
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]);
  let remaining = limits.maxTotalBytes;
  const downloaded: DownloadedAttachment[] = [];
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
        const bytes = Buffer.allocUnsafe(size);
        let offset = 0;
        while (!signal.aborted) {
          const { done, value } = await reader.read();
          if (done) {
            if (!signal.aborted && offset === size && (!imageType || matchesImageType(bytes, imageType))) {
              downloaded.push({ kind, bytes, contentType: mime || contentType, fileName });
            }
            break;
          }
          // Also charge bytes from rejected responses to the per-message budget.
          remaining = Math.max(0, remaining - value.byteLength);
          if (value.byteLength > size - offset) break;
          bytes.set(value, offset);
          offset += value.byteLength;
        }
      } finally {
        void reader.cancel().catch(() => {});
      }
    } catch { /* Failed, timed-out or redirected downloads are unavailable. */ }
  }
  return lifetime.aborted ? [] : downloaded;
}
