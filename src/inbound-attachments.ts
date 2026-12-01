import { closeSync, constants, fstatSync, lstatSync, openSync, unlinkSync } from "node:fs";
import { attachmentExpiry, publicMediaUrl } from "./attachment-url.ts";
import { isSafeAttachmentFilename } from "./attachment-filename.ts";

export const DEFAULT_ATTACHMENT_FILE_BYTES = 50_000_000;
// Bound attachment metadata scanning independently of upstream limits.
const MAX_WIRE_ATTACHMENTS = 50;
// Bound disk writes per admitted message even when the operator raises defaults.
export const MAX_ATTACHMENT_TRANSFER_BYTES = 500_000_000;
export type InboundAttachmentLimits = Readonly<{ maxCount: number; maxFileBytes: number; maxTotalBytes: number }>;
const defaultLimits: InboundAttachmentLimits = {
  maxCount: MAX_WIRE_ATTACHMENTS, maxFileBytes: DEFAULT_ATTACHMENT_FILE_BYTES, maxTotalBytes: 200_000_000,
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

// Keep the inode pinned until rollback or SDK dispatch. A stat snapshot
// alone is not ownership: an unlinked file's inode can be reused.
const publication = new WeakMap<StoredAttachment, { fd: number; dev: bigint; ino: bigint }>();

function rememberPublication(file: StoredAttachment) {
  let fd: number | undefined;
  try {
    fd = openSync(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd, { bigint: true });
    if (stat.isFile()) {
      publication.set(file, { fd, dev: stat.dev, ino: stat.ino });
      fd = undefined;
    }
  } catch { /* Missing/unopenable paths cannot be safely rolled back. */ }
  finally { if (fd !== undefined) closeSync(fd); }
}

function settlePublications(files: readonly StoredAttachment[], discard: boolean) {
  for (const file of files) {
    const owner = publication.get(file);
    publication.delete(file);
    if (!owner) continue;
    try {
      if (!discard) continue;
      const current = lstatSync(file.path, { bigint: true });
      if (current.isFile() && current.dev === owner.dev && current.ino === owner.ino) unlinkSync(file.path);
    } catch { /* The file may already be gone. */ }
    finally { closeSync(owner.fd); }
  }
}

export function discardStoredAttachments(files: readonly StoredAttachment[]) {
  settlePublications(files, true);
}

export function releaseStoredAttachments(files: readonly StoredAttachment[]) {
  settlePublications(files, false);
}

// The public media-store SDK owns temporary files and publication.
export type MediaStreamWriter = typeof import("openclaw/plugin-sdk/media-store").saveMediaStream;

function baseMime(value: unknown) {
  return typeof value === "string" ? value.split(";", 1)[0].trim().toLowerCase() : "";
}

type AttachmentLimitViolation = keyof InboundAttachmentLimits;

function attachmentLimitViolation(raw: unknown[], limits: InboundAttachmentLimits): AttachmentLimitViolation | undefined {
  if (raw.length > limits.maxCount) return "maxCount";
  let total = 0;
  for (const entry of raw) {
    const size = (entry as { size?: unknown } | null)?.size;
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 1) continue;
    if (size > limits.maxFileBytes) return "maxFileBytes";
    total += size;
  }
  if (total > limits.maxTotalBytes) return "maxTotalBytes";
}

export function attachmentLimitNotice(limit: AttachmentLimitViolation, limits = defaultLimits) {
  const formatBytes = (bytes: number) => bytes >= 1_000_000 && bytes % 1_000_000 === 0
    ? `${bytes / 1_000_000} MB` : `${bytes} bytes`;
  const count = `${limits.maxCount} attachments`;
  const file = `${formatBytes(limits.maxFileBytes)} per file`;
  const total = `${formatBytes(limits.maxTotalBytes)} per message`;
  const exceeded = { maxCount: count, maxFileBytes: file, maxTotalBytes: total }[limit];
  return `I couldn’t process this message: it exceeds the attachment limit of ${exceeded}. Limits: ${count}, ${file}, ${total}. Please split the attachments or send smaller files.`;
}

const attachmentFailureText = {
  unavailable: "no longer available from Fluxer",
  oversized: "too large for Fluxer to serve",
  unsupported: "file type rejected by Fluxer",
  unreadable: "couldn’t be read",
} as const;
type AttachmentFailure = keyof typeof attachmentFailureText;

export function attachmentFailureNotice(failures: ReadonlySet<AttachmentFailure>) {
  if (failures.size === 1 && failures.has("unreadable")) return "I couldn’t read one or more Fluxer attachments.";
  const reasons = [...failures].map(reason => attachmentFailureText[reason]);
  return `Some Fluxer attachments couldn’t be processed: ${reasons.join("; ")}.`;
}

function attachmentResponseFailure(status: number): AttachmentFailure | undefined {
  // The Fluxer Media Proxy uses 404 for both missing files and signed-link
  // refusals. Do not guess which or read/forward the response body. Other
  // deployments may also return the standard 410, 413 or 415 statuses.
  switch (status) {
    case 404:
    case 410: return "unavailable";
    case 413: return "oversized";
    case 415: return "unsupported";
  }
}

export function normalizeAttachments(
  raw: unknown, origins: readonly string[], channelId: string, limits = defaultLimits,
): { attachments: InboundAttachment[]; failures: Set<AttachmentFailure>; limitViolation?: AttachmentLimitViolation } {
  const attachments: InboundAttachment[] = [];
  const seen = new Set<string>();
  const failures = new Set<AttachmentFailure>();
  if (!Array.isArray(raw) || !SNOWFLAKE.test(channelId)) return { attachments, failures };
  const limitViolation = attachmentLimitViolation(raw, limits);
  if (limitViolation) return { attachments, failures, limitViolation };
  for (const value of raw) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      failures.add("unreadable");
      continue;
    }
    const { id, filename, size, content_type, url, expired, expires_at } = value;
    if (typeof id !== "string" || !SNOWFLAKE.test(id)) {
      failures.add("unreadable");
      continue;
    }
    if (seen.has(id)) continue;
    const mime = baseMime(content_type);
    const imageType = IMAGE_TYPES.find(type => type === mime);
    const format: AttachmentFormat = imageType
      ? { kind: "image", contentType: imageType }
      : { kind: "file", contentType: mime || "application/octet-stream" };
    const expiresAt = attachmentExpiry(expires_at);
    if (!isSafeAttachmentFilename(filename) || typeof size !== "number" || !Number.isSafeInteger(size) ||
        size < 1 || size > limits.maxFileBytes || (expired !== undefined && expired !== false) ||
        expiresAt === null || attachments.length === limits.maxCount) {
      failures.add(expired === true ? "unavailable" : "unreadable");
      continue;
    }
    const approvedUrl = publicMediaUrl(url, origins, channelId, id, filename);
    if (!approvedUrl) {
      failures.add("unreadable");
      continue;
    }
    seen.add(id);
    attachments.push({ ...format, id, fileName: filename, size, url: approvedUrl,
      ...(expiresAt === undefined ? {} : { expiresAt }) });
  }
  return { attachments, failures };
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
): Promise<{ stored: StoredAttachment[]; failures: Set<AttachmentFailure> }> {
  // One shared deadline including response headers, streamed bodies and storage.
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]);
  let remaining = limits.maxTotalBytes;
  const stored: StoredAttachment[] = [];
  const failures = new Set<AttachmentFailure>();
  let explained = 0;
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
        const reason = !response.redirected && attachmentResponseFailure(response.status);
        if (reason) {
          failures.add(reason);
          explained++;
        }
        continue;
      }
      const reader = response.body.getReader();
      try {
        const mimePrefix = !imageType && size > STREAM_SNIFF_BYTES
          ? Buffer.allocUnsafe(Math.min(size, MIME_SNIFF_BYTES))
          : undefined;
        let detectedMime: string | undefined;
        async function detectPrefix(buffer: Buffer, withHints: boolean) {
          const { detectMime } = await import("openclaw/plugin-sdk/media-mime");
          return detectMime({ buffer, ...(withHints ? { headerMime: mime || contentType, filePath: fileName } : {}) });
        }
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
        }
        const checked = checkedBody();
        let writerMime = mime || contentType;
        let body = checked;
        if (mimePrefix) {
          // Let the same SDK detector inspect the larger prefix before the
          // writer chooses an extension. Only byte-confirmed MIME becomes a
          // new writer hint; a name or response header alone cannot do so.
          let prefixBytes = 0;
          let rest: Uint8Array | undefined;
          while (prefixBytes < mimePrefix.length) {
            const next = await checked.next();
            if (next.done) break;
            const take = Math.min(next.value.byteLength, mimePrefix.length - prefixBytes);
            prefixBytes += take;
            if (take < next.value.byteLength) rest = next.value.subarray(take);
          }
          const prefix = mimePrefix.subarray(0, prefixBytes);
          detectedMime = await detectPrefix(prefix, true);
          if (detectedMime && detectedMime === await detectPrefix(prefix, false)) writerMime = detectedMime;
          body = (async function* () {
            yield prefix;
            if (rest) yield rest;
            yield* checked;
          })();
        }
        const saved = await saveMediaStream(body, writerMime, "inbound", size, fileName,
          undefined, { assertCommitAllowed: () => signal.throwIfAborted(), durable: true });
        const file = { kind, path: saved.path, contentType: imageType ?? detectedMime ?? saved.contentType ?? (mime || contentType), fileName };
        rememberPublication(file);
        stored.push(file);
      } finally {
        void reader.cancel().catch(() => {});
      }
    } catch { /* Failed, timed-out or redirected downloads are unavailable. */ }
  }
  if (!lifetime.aborted) {
    if (stored.length + explained < attachments.length) failures.add("unreadable");
    return { stored, failures };
  }
  // The SDK rolls back the active stream. Its successfully committed siblings
  // still belong to this abandoned batch, which never hands their paths off.
  discardStoredAttachments(stored);
  return { stored: [], failures: new Set() };
}
