import { join } from "node:path";
import type { MediaOptions, VoicePayload } from "./outbound-voice.ts";
import type { Transport } from "./transport.ts";

const extensions = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" } as const;
type ImageType = keyof typeof extensions;
// Identifies batch rejections before any send is attempted.
export class OutboundImageRejectedError extends Error {}

export type OutboundImage = { bytes: Buffer; contentType: ImageType; filename: string };

export function imageSources(payload: Pick<VoicePayload, "mediaUrl" | "mediaUrls">) {
  return [...new Set([payload.mediaUrl, ...(payload.mediaUrls ?? [])]
    .map(url => url?.trim()).filter((url): url is string => !!url))];
}

type Config = Parameters<typeof import("openclaw/plugin-sdk/outbound-media").resolveOutboundMediaAccessForConfig>[0];
export async function imageMediaOptions(cfg: Config, host?: MediaOptions): Promise<MediaOptions> {
  const { resolveOutboundMediaAccessForConfig } = await import("openclaw/plugin-sdk/outbound-media");
  const configAccess = resolveOutboundMediaAccessForConfig(cfg);
  if (host) {
    return { mediaLocalRoots: host.mediaLocalRoots, mediaReadFile: host.mediaReadFile,
      mediaAccess: { ...configAccess, ...host.mediaAccess } };
  }
  // Limit explicit local roots to the SDK's generated-image directory. The SDK
  // also resolves its managed inbound media references under its own rules.
  const { getMediaDir } = await import("openclaw/plugin-sdk/media-runtime");
  return { mediaAccess: { ...configAccess, localRoots: [join(getMediaDir(), "tool-image-generation")] } };
}

export async function deliverImagePayload({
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
  if (!sources.length || sources.length > 10) throw new OutboundImageRejectedError("fluxer_invalid_image_count");
  const { loadOutboundMediaFromUrl } = await import("openclaw/plugin-sdk/outbound-media");
  const { detectMime } = await import("openclaw/plugin-sdk/media-runtime");
  const images: OutboundImage[] = [];
  let remaining = transport.attachmentMaxBytes;
  // Validate the entire batch before making the first post.
  for (const source of sources) {
    signal.throwIfAborted();
    if (remaining <= 0) throw new OutboundImageRejectedError("fluxer_image_size_exceeded");
    let bytes: Buffer;
    try {
      ({ buffer: bytes } = await loadOutboundMediaFromUrl(source, {
        ...media, maxBytes: remaining, optimizeImages: false,
        requestInit: { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) },
      }));
    } catch {
      signal.throwIfAborted();
      throw new OutboundImageRejectedError("fluxer_image_media_load_rejected");
    }
    const contentType = await detectMime({ buffer: bytes });
    if (!contentType || !Object.hasOwn(extensions, contentType)) throw new OutboundImageRejectedError("fluxer_image_format_unsupported");
    const type = contentType as ImageType;
    remaining -= bytes.byteLength;
    images.push({ bytes, contentType: type, filename: `image-${images.length + 1}.${extensions[type]}` });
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
  const id = await transport.sendImages(target, images, caption, replyToId, { signal, silent });
  await afterSend?.(id, caption);
  for (const chunk of rest) {
    await prepare();
    const textId = await transport.send(target, chunk, undefined, { signal, silent });
    await afterSend?.(textId, chunk);
  }
  return id;
}
