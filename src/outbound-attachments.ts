import { join } from "node:path";
import { isSafeAttachmentFilename } from "./attachment-filename.ts";
import type { MediaOptions, VoicePayload } from "./outbound-voice.ts";
import type { Transport } from "./transport.ts";

const extensions = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" } as const;
type ImageType = keyof typeof extensions;
// Identifies batch rejections before any send is attempted.
export class OutboundAttachmentRejectedError extends Error {}

export type OutboundAttachment = { bytes: Buffer; contentType: string; filename: string };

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
  transport, target, sources, text, replyToId, media, signal, silent, textChunks, beforeSend, assertSendAuthorized, afterSend,
}: {
  transport: Transport;
  target: string;
  sources: readonly string[];
  text?: string;
  replyToId?: string;
  media: MediaOptions;
  signal: AbortSignal;
  silent?: boolean;
  textChunks: (text: string) => Iterable<string>;
  beforeSend?: () => Promise<void>;
  assertSendAuthorized?: () => void;
  afterSend?: (messageId: string, text?: string) => Promise<void> | void;
}) {
  signal.throwIfAborted();
  if (!sources.length || sources.length > 10) throw new OutboundAttachmentRejectedError("fluxer_invalid_attachment_count");
  const { loadOutboundMediaFromUrl } = await import("openclaw/plugin-sdk/outbound-media");
  const { detectMime } = await import("openclaw/plugin-sdk/media-runtime");
  const attachments: OutboundAttachment[] = [];
  let remaining = transport.attachmentMaxBytes;
  // Validate the entire batch before making the first post.
  for (const source of sources) {
    signal.throwIfAborted();
    if (remaining <= 0) throw new OutboundAttachmentRejectedError("fluxer_attachment_size_exceeded");
    let loaded: Awaited<ReturnType<typeof loadOutboundMediaFromUrl>>;
    try {
      loaded = await loadOutboundMediaFromUrl(source, {
        ...media, maxBytes: remaining, optimizeImages: false,
        requestInit: { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) },
      });
    } catch {
      signal.throwIfAborted();
      throw new OutboundAttachmentRejectedError("fluxer_attachment_media_load_rejected");
    }
    const { buffer: bytes } = loaded;
    // Keep established names for supported images; other files use the SDK's
    // metadata and are sent unchanged, independently of model extraction.
    const sniffed = await detectMime({ buffer: bytes });
    if (sniffed && Object.hasOwn(extensions, sniffed)) {
      const contentType = sniffed as ImageType;
      attachments.push({ bytes, contentType, filename: `image-${attachments.length + 1}.${extensions[contentType]}` });
    } else {
      const filename = loaded.fileName ?? `attachment-${attachments.length + 1}`;
      // Multipart serializes quotes differently from payload_json; keep names identical.
      if (!isSafeAttachmentFilename(filename) || filename.includes('"') || Buffer.byteLength(filename) > 255) {
        throw new OutboundAttachmentRejectedError("fluxer_attachment_filename_invalid");
      }
      attachments.push({ bytes, contentType: loaded.contentType ?? "application/octet-stream", filename });
    }
    remaining -= bytes.byteLength;
  }
  const chunks = text?.trim() ? [...textChunks(text)] : [];
  const [caption, ...rest] = chunks;
  const prepare = async () => {
    signal.throwIfAborted();
    await beforeSend?.();
    signal.throwIfAborted();
    assertSendAuthorized?.();
  };
  await prepare();
  const id = await transport.sendAttachments(target, attachments, caption, replyToId, { signal, silent });
  await afterSend?.(id, caption);
  for (const chunk of rest) {
    await prepare();
    const textId = await transport.send(target, chunk, undefined, { signal, silent });
    await afterSend?.(textId, chunk);
  }
  return id;
}
