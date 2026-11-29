export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_MESSAGE_BYTES = 10 * 1024 * 1024;
const MAX_IMAGES = 3;
const MAX_WIRE_ATTACHMENTS = 10;
const DOWNLOAD_TIMEOUT_MS = 10_000;
const SNOWFLAKE = /^[1-9][0-9]{0,19}$/;
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
type ImageType = typeof IMAGE_TYPES[number];

export interface ImageAttachment {
  id: string;
  fileName: string;
  contentType: ImageType;
  size: number;
  url: string;
  expiresAt?: number;
}

export type DownloadedImage = Pick<ImageAttachment, "fileName" | "contentType"> & { bytes: Buffer };

function isImageType(value: unknown): value is ImageType {
  return IMAGE_TYPES.some(type => type === value);
}

function publicMediaUrl(value: unknown, origin: string, channelId: string, id: string, fileName: string) {
  if (typeof value !== "string" || value.length > 2048 || /[#\\\s\p{Cc}\p{Cf}]/u.test(value)) return;
  // Match the raw path, not a WHATWG URL pathname with dot segments removed.
  // Only the original CDN attachment key is accepted; no proxy, API, or transform routes.
  const parts = /^https:\/\/([^/@?]+)(\/(?:media\/)?attachments\/([0-9]+)\/([0-9]+)\/([^/?]+))(\?[^?]+)?$/.exec(value);
  if (!parts || parts[3] !== channelId || parts[4] !== id) return;
  try {
    const parsed = new URL(value);
    if (parsed.origin !== origin || parsed.protocol !== "https:" || parsed.username || parsed.password ||
        parsed.pathname !== parts[2] || decodeURIComponent(parts[5]) !== fileName) return;
    if (parts[6]) {
      // Standard signed CDN URLs only. Never rewrite the signed query or accept
      // attachment tokens, data-package URLs, or caller-supplied transformations.
      const fields = [...parsed.searchParams];
      const signature = /^\?(?:(?:ex|is)=[a-fA-F0-9]{8}|hm=[a-fA-F0-9]{64})(?:&(?:(?:ex|is)=[a-fA-F0-9]{8}|hm=[a-fA-F0-9]{64})){2}$/;
      if (!signature.test(parts[6]) || new Set(fields.map(([name]) => name)).size !== 3 ||
          Number.parseInt(parsed.searchParams.get("ex")!, 16) * 1000 <= Date.now()) return;
    }
    return value;
  } catch { /* A malformed URL is not a candidate. */ }
}

export function normalizeImageAttachments(raw: unknown, origin: string, channelId: string): ImageAttachment[] {
  const images: ImageAttachment[] = [];
  if (!Array.isArray(raw) || !SNOWFLAKE.test(channelId)) return images;
  for (const value of raw.slice(0, MAX_WIRE_ATTACHMENTS)) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
    const { id, filename, size, content_type, url, expired, expires_at } = value;
    if (typeof id !== "string" || !SNOWFLAKE.test(id) || images.some(image => image.id === id) ||
        typeof filename !== "string" || !filename.trim() || filename !== filename.trim() ||
        filename.length > 255 || filename === "." || filename === ".." || /[/\\\p{Cc}\p{Cf}]/u.test(filename) ||
        typeof size !== "number" || !Number.isSafeInteger(size) || size < 1 || size > MAX_IMAGE_BYTES ||
        !isImageType(content_type) || (expired !== undefined && expired !== false)) continue;
    let expiresAt: number | undefined;
    if (expires_at != null) {
      if (typeof expires_at !== "string" ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(expires_at)) continue;
      expiresAt = Date.parse(expires_at);
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) continue;
    }
    const approvedUrl = publicMediaUrl(url, origin, channelId, id, filename);
    if (!approvedUrl) continue;
    images.push({ id, fileName: filename, contentType: content_type, size, url: approvedUrl,
      ...(expiresAt === undefined ? {} : { expiresAt }) });
    if (images.length === MAX_IMAGES) break;
  }
  return images;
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

export async function downloadImages(
  attachments: readonly ImageAttachment[],
  origin: string,
  channelId: string,
  lifetime: AbortSignal,
): Promise<DownloadedImage[]> {
  // One shared deadline including response headers and streamed bodies.
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]);
  let remaining = MAX_MESSAGE_BYTES;
  const images: DownloadedImage[] = [];
  for (const { id, fileName, size, contentType, url, expiresAt } of attachments.slice(0, MAX_IMAGES)) {
    if (signal.aborted || remaining === 0) break;
    if (size > remaining || size < 1 || size > MAX_IMAGE_BYTES || !Number.isSafeInteger(size) || !isImageType(contentType) ||
        (expiresAt !== undefined && expiresAt <= Date.now()) ||
        !publicMediaUrl(url, origin, channelId, id, fileName)) continue;
    try {
      const response = await fetch(url, { signal, redirect: "error", credentials: "omit",
        headers: { Accept: contentType, "Accept-Encoding": "identity" } });
      const declared = response.headers.get("content-length");
      const mime = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
      const encoding = response.headers.get("content-encoding");
      if (signal.aborted || response.status !== 200 || response.redirected || mime !== contentType ||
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
            if (!signal.aborted && offset === size && matchesImageType(bytes, contentType)) {
              images.push({ bytes, contentType, fileName });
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
  return lifetime.aborted ? [] : images;
}
