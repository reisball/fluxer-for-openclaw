import { addAbortListener } from "node:events";
import { openAsBlob } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AttachmentLimits, OutboundAttachmentSettings } from "./attachment-limits.ts";
import { isSafeAttachmentFilename } from "./attachment-filename.ts";
import type { MediaOptions, VoicePayload } from "./outbound-voice.ts";
import { OutboundAttachmentError } from "./outbound-attachment-error.ts";
import type { Transport } from "./transport.ts";

const extensions = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" } as const;
type ImageType = keyof typeof extensions;

function limitError(limits: AttachmentLimits, key: keyof AttachmentLimits) {
  const notices = {
    maxCount: `The attachment batch was not sent: at most ${limits.maxCount} attachments per message.`,
    maxFileBytes: `The attachment batch was not sent: at most ${limits.maxFileBytes} bytes per file.`,
    maxTotalBytes: `The attachment batch was not sent: at most ${limits.maxTotalBytes} bytes per message.`,
  };
  return new OutboundAttachmentError("fluxer_attachment_limit_exceeded", notices[key]);
}

function sdkSizeExceeded(error: unknown) {
  if (!(error instanceof Error)) return false;
  const code = (error as Error & { code?: string }).code;
  const causeCode = (error.cause as { code?: string } | undefined)?.code;
  // Some SDK read paths report the checked size as a plain Error.
  return code === "max_bytes" || code === "too-large" || causeCode === "too-large" ||
    /^Media exceeds .+ limit(?:\s|$)/.test(error.message);
}

export type OutboundAttachment = { blob: Blob; contentType: string; filename: string };

// The SDK forwards requestInit.signal to HTTP but its local and host readers
// do not accept it. Stop waiting on an in-flight read without changing its
// authorization or byte limit. A late result must never reach staging.
async function untilAborted<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const aborted = Promise.withResolvers<never>();
  const listener = addAbortListener(signal, () => aborted.reject(signal.reason));
  try {
    return await Promise.race([aborted.promise, run()]);
  } finally {
    listener[Symbol.dispose]();
  }
}

export function attachmentSources(payload: Pick<VoicePayload, "mediaUrl" | "mediaUrls">) {
  return [...new Set([payload.mediaUrl, ...(payload.mediaUrls ?? [])]
    .map(url => url?.trim()).filter((url): url is string => !!url))];
}

type Config = Parameters<typeof import("openclaw/plugin-sdk/outbound-media").resolveOutboundMediaAccessForConfig>[0];
export async function attachmentMediaOptions(cfg: Config, host?: MediaOptions): Promise<MediaOptions> {
  const { resolveOutboundMediaAccessForConfig } = await import("openclaw/plugin-sdk/outbound-media");
  const configAccess = resolveOutboundMediaAccessForConfig(cfg);
  if (host) {
    return { mediaLocalRoots: host.mediaLocalRoots, mediaReadFile: host.mediaReadFile,
      mediaAccess: { ...configAccess, ...host.mediaAccess } };
  }
  // Only read generated images and files staged by OpenClaw's reply-media
  // preparer ("outbound"), not arbitrary workspaces or host paths. The SDK
  // also resolves its managed inbound media references under its own rules.
  const { getMediaDir } = await import("openclaw/plugin-sdk/media-runtime");
  const mediaDir = getMediaDir();
  return { mediaAccess: { ...configAccess, localRoots: [join(mediaDir, "tool-image-generation"), join(mediaDir, "outbound")] } };
}

export async function deliverAttachmentPayload({
  transport, target, sources, settings, text, replyToId, continuationReplyToId, loadMediaOptions, signal, silent, textChunks, beforeSend, assertSendAuthorized, afterSend,
}: {
  transport: Transport;
  target: string;
  sources: readonly string[];
  settings: OutboundAttachmentSettings | undefined;
  text?: string;
  replyToId?: string;
  continuationReplyToId?: () => string | undefined;
  loadMediaOptions: () => Promise<MediaOptions>;
  signal: AbortSignal;
  silent?: boolean;
  textChunks: (text: string) => Iterable<string>;
  beforeSend?: () => Promise<void>;
  assertSendAuthorized?: () => void;
  afterSend?: (messageId: string, replyToId: string | undefined, text?: string) => Promise<void> | void;
}) {
  signal.throwIfAborted();
  if (!settings) throw new OutboundAttachmentError("fluxer_invalid_attachment_limits",
    "The attachment batch was not sent: outbound attachment settings are invalid.");
  if (!sources.length) throw new OutboundAttachmentError("fluxer_invalid_attachment_count",
    "The attachment batch was not sent: no attachment was specified.");
  if (sources.length > settings.maxCount) throw limitError(settings, "maxCount");
  const batchLimits = settings;
  const deadline = AbortSignal.timeout(settings.preparationTimeoutSeconds * 1_000);
  const preparation = AbortSignal.any([signal, deadline]);
  const [caption, ...rest] = text?.trim() ? [...textChunks(text)] : [];
  const authorize = async (active: AbortSignal) => {
    active.throwIfAborted();
    if (beforeSend) await untilAborted(active, beforeSend);
    active.throwIfAborted();
    assertSendAuthorized?.();
  };

  let stagingDir: string | undefined;
  async function prepareBatch() {
    const [{ loadOutboundMediaFromUrl }, { detectMime }, media] = await untilAborted(preparation, () => Promise.all([
      import("openclaw/plugin-sdk/outbound-media"), import("openclaw/plugin-sdk/media-runtime"), loadMediaOptions(),
    ]));
    try {
      preparation.throwIfAborted();
      // mkdtemp creates an owned, private directory; user filenames are wire
      // metadata only. One SDK buffer at a time becomes a disk-backed Blob.
      stagingDir = await mkdtemp(join(tmpdir(), "fluxer-outbound-"));
    } catch {
      preparation.throwIfAborted();
      throw new OutboundAttachmentError("fluxer_attachment_staging_failed",
        "The attachment batch was not sent: temporary upload staging failed.");
    }

    async function stage(source: string, path: string, position: number, remaining: number): Promise<OutboundAttachment> {
      const limitingKey = remaining < batchLimits.maxFileBytes ? "maxTotalBytes" : "maxFileBytes";
      const maxBytes = Math.min(remaining, batchLimits.maxFileBytes);
      let loaded: Awaited<ReturnType<typeof loadOutboundMediaFromUrl>>;
      try {
        loaded = await untilAborted(preparation, () => loadOutboundMediaFromUrl(source, {
          ...media, maxBytes: Math.max(1, maxBytes), optimizeImages: false, requestInit: { signal: preparation },
        }));
      } catch (error) {
        preparation.throwIfAborted();
        if (sdkSizeExceeded(error)) throw limitError(batchLimits, limitingKey);
        throw new OutboundAttachmentError("fluxer_attachment_media_load_rejected",
          "The attachment batch was not sent: an attachment was missing, could not be read, or access was denied.");
      }
      preparation.throwIfAborted();
      const { buffer: bytes } = loaded;
      // A one-byte SDK probe at an exhausted total still permits an empty file.
      if (bytes.byteLength > maxBytes) throw limitError(batchLimits, limitingKey);
      const sniffed = await untilAborted(preparation, () => detectMime({ buffer: bytes }));
      const image = sniffed && Object.hasOwn(extensions, sniffed) ? sniffed as ImageType : undefined;
      const filename = image ? `image-${position}.${extensions[image]}` : loaded.fileName ?? `attachment-${position}`;
      // Multipart serializes quotes differently from payload_json; keep names identical.
      if (!isSafeAttachmentFilename(filename) || filename.includes('"') || Buffer.byteLength(filename) > 255) {
        throw new OutboundAttachmentError("fluxer_attachment_filename_invalid",
          "The attachment batch was not sent: an attachment has an unsupported filename.");
      }
      const contentType = image ?? loaded.contentType ?? "application/octet-stream";
      try {
        preparation.throwIfAborted();
        await writeFile(path, bytes, { mode: 0o600, flag: "wx", signal: preparation });
        preparation.throwIfAborted();
        return { blob: await openAsBlob(path, { type: contentType }), contentType, filename };
      } catch {
        preparation.throwIfAborted();
        throw new OutboundAttachmentError("fluxer_attachment_staging_failed",
          "The attachment batch was not sent: temporary upload staging failed.");
      }
    }

    const attachments: OutboundAttachment[] = [];
    let remaining = batchLimits.maxTotalBytes;
    for (const [index, source] of sources.entries()) {
      preparation.throwIfAborted();
      const attachment = await stage(source, join(stagingDir, String(index)), index + 1, remaining);
      remaining -= attachment.blob.size;
      attachments.push(attachment);
    }
    return attachments;
  }

  let id: string;
  try {
    let attachments: OutboundAttachment[];
    try {
      try {
        attachments = await prepareBatch();
      } catch (error) {
        preparation.throwIfAborted();
        if (error instanceof OutboundAttachmentError) throw error;
        throw new OutboundAttachmentError("fluxer_attachment_preparation_failed",
          "The attachment batch was not sent: attachment preparation failed.");
      }
      await authorize(preparation);
    } catch (error) {
      signal.throwIfAborted();
      if (deadline.aborted) {
        throw new OutboundAttachmentError("fluxer_attachment_preparation_timeout",
          "The attachment batch was not sent: preparing the attachments took too long.");
      }
      throw error;
    }
    // The upload has its own budget. Preparation rejections cannot be raised
    // after the transport has started its single POST.
    id = await transport.sendAttachments(target, attachments, caption, replyToId, { signal, silent, timing: settings });
  } finally {
    if (stagingDir) {
      try {
        await rm(stagingDir, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        // Never leak a local path or change a confirmed/ambiguous delivery
        // outcome (a caller could retry a message that already reached Fluxer).
        process.emitWarning("Could not remove Fluxer outbound attachment staging", { code: "FLUXER_STAGING_CLEANUP_FAILED" });
      }
    }
  }
  await afterSend?.(id, replyToId, caption);
  for (const chunk of rest) {
    let textId: string;
    let chunkReplyToId: string | undefined;
    try {
      await authorize(signal);
      chunkReplyToId = continuationReplyToId?.();
      textId = await transport.send(target, chunk, chunkReplyToId, { signal, silent });
    } catch (error) {
      // Cancellation stops caption continuations, not the already confirmed
      // attachment post. Return its receipt rather than implying no send.
      if (signal.aborted) break;
      throw error;
    }
    await afterSend?.(textId, chunkReplyToId, chunk);
  }
  return id;
}
