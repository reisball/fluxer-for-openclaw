import { join } from "node:path";
import { untilAborted } from "./abortable-wait.ts";
import type { Transport } from "./transport.ts";
import { convertVoiceToWav } from "./voice-normalization.ts";
import { MAX_TIMER_SECONDS } from "./timer-limits.ts";

class NotNativePcmWav extends Error {}
const defaultMediaLoadTimeoutSeconds = 15;

export function resolveVoiceMediaLoadTimeoutSeconds(raw: unknown) {
  if (raw === undefined) return defaultMediaLoadTimeoutSeconds;
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= MAX_TIMER_SECONDS) return raw;
}

export type VoiceLimits = { maxBytes: number; maxSeconds: number };
const defaultLimits: VoiceLimits = { maxBytes: 10 * 1024 * 1024, maxSeconds: 1200 };
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

export function voiceLimitsFromDiscovery(discovery: unknown): VoiceLimits {
  const limits = record(record(discovery)?.limits);
  const caps = { ...defaultLimits };
  if (!Array.isArray(limits?.rules)) return caps;
  // Discovery exposes conditional rules, not the bot's effective values.
  // Use their lower bound rather than guessing guild features or bot traits.
  for (const rule of limits.rules) {
    const entry = record(rule);
    const values = record(limits.version === 2 ? entry?.overrides : entry?.limits);
    for (const [key, cap] of [
      ["max_voice_message_duration", "maxSeconds"],
      ["max_attachment_file_size", "maxBytes"],
      ["max_bot_attachment_file_size", "maxBytes"],
    ] as const) {
      const n = values?.[key];
      if (typeof n === "number" && Number.isFinite(n) && n >= 0) caps[cap] = Math.min(caps[cap], Math.floor(n));
    }
  }
  return caps;
}

export function inspectVoiceWav(bytes: Buffer, limits: VoiceLimits) {
  if (bytes.length > limits.maxBytes) throw new Error("fluxer_voice_size_exceeded");
  const invalid = () => new NotNativePcmWav("fluxer_voice_requires_pcm16_wav");
  if (bytes.length < 44 || bytes.toString("latin1", 0, 4) !== "RIFF" ||
      bytes.readUInt32LE(4) !== bytes.length - 8 || bytes.toString("latin1", 8, 12) !== "WAVE") {
    throw invalid();
  }
  let format: { rate: number; align: number } | undefined;
  let data: { start: number; size: number } | undefined;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const kind = bytes.toString("latin1", offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    offset = start + size + size % 2;
    if (offset > bytes.length) throw invalid();
    if (kind === "fmt ") {
      if (format || size < 16 || bytes.readUInt16LE(start) !== 1 || bytes.readUInt16LE(start + 14) !== 16) {
        throw invalid();
      }
      const channels = bytes.readUInt16LE(start + 2);
      const rate = bytes.readUInt32LE(start + 4);
      const align = channels * 2;
      if ((channels !== 1 && channels !== 2) || rate < 8000 || rate > 192000 ||
          bytes.readUInt16LE(start + 12) !== align || bytes.readUInt32LE(start + 8) !== align * rate) {
        throw invalid();
      }
      format = { rate, align };
    } else if (kind === "data") {
      if (!format || data || !size) throw invalid();
      data = { start, size };
    }
  }
  if (offset !== bytes.length || !format || !data || data.size % format.align !== 0) throw invalid();
  const frames = data.size / format.align;
  const seconds = frames / format.rate;
  if (seconds > limits.maxSeconds) throw new Error("fluxer_voice_duration_exceeded");
  const duration = Math.max(1, Math.round(seconds));
  if (duration > limits.maxSeconds) throw new Error("fluxer_voice_duration_exceeded");

  const points = Math.min(256, frames, Math.ceil(seconds * 10));
  const magnitudes: number[] = [];
  for (let point = 0; point < points; point++) {
    const first = Math.floor(point * frames / points);
    const last = Math.floor((point + 1) * frames / points);
    let squares = 0;
    for (let i = data.start + first * format.align; i < data.start + last * format.align; i += 2) {
      squares += bytes.readInt16LE(i) ** 2;
    }
    magnitudes.push(Math.sqrt(squares / ((last - first) * format.align / 2)));
  }
  const peak = Math.max(...magnitudes);
  const waveform = Buffer.from(magnitudes.map((level) => peak ? Math.round(255 * Math.sqrt(level / peak)) : 0));
  return { duration, waveform: waveform.toString("base64") };
}

export type VoicePayload = { text?: string; audioAsVoice?: boolean; mediaUrl?: string; mediaUrls?: readonly string[] };

export type MediaOptions = Pick<
  import("openclaw/plugin-sdk/outbound-media").OutboundMediaLoadOptions,
  "mediaAccess" | "mediaLocalRoots" | "mediaReadFile"
>;

export async function voiceMediaOptions(cfg: Parameters<typeof import("openclaw/plugin-sdk/outbound-media").resolveOutboundMediaAccessForConfig>[0], host: MediaOptions = {}): Promise<MediaOptions> {
  const { resolveOutboundMediaAccessForConfig } = await import("openclaw/plugin-sdk/outbound-media");
  const mediaAccess = { ...resolveOutboundMediaAccessForConfig(cfg), ...host.mediaAccess };
  if (mediaAccess.localRoots?.length || host.mediaLocalRoots?.length || mediaAccess.readFile || host.mediaReadFile) {
    return { mediaLocalRoots: host.mediaLocalRoots, mediaReadFile: host.mediaReadFile, mediaAccess };
  }
  // Inbound dispatch has no local file capability. Grant only the canonical
  // generated TTS directory, not a root derived from the incoming media URL.
  const { getMediaDir } = await import("openclaw/plugin-sdk/media-runtime");
  return { mediaAccess: { ...mediaAccess, localRoots: [join(getMediaDir(), "tool-speech-synthesis")] } };
}

type VoiceMedia = MediaOptions | (() => Promise<MediaOptions>);

export async function loadVoiceBytes(
  transport: Transport, payload: VoicePayload, media: VoiceMedia,
  mediaLoadTimeoutSeconds: number, signal: AbortSignal, limits = transport.voiceLimits,
) {
  signal.throwIfAborted();
  const urls = [...new Set([payload.mediaUrl, ...(payload.mediaUrls ?? [])]
    .map((url) => url?.trim()).filter((url): url is string => !!url))];
  if (payload.audioAsVoice !== true || urls.length !== 1) {
    throw new Error("fluxer_voice_requires_exactly_one_audio_source");
  }
  if (!limits.maxBytes || !limits.maxSeconds) throw new Error("fluxer_voice_disabled_by_instance");
  const deadline = AbortSignal.timeout(mediaLoadTimeoutSeconds * 1_000);
  const preparation = AbortSignal.any([signal, deadline]);
  let bytes: Buffer;
  try {
    const mediaOptions = typeof media === "function" ? await untilAborted(preparation, media) : media;
    const { loadOutboundMediaFromUrl } = await untilAborted(preparation,
      () => import("openclaw/plugin-sdk/outbound-media"));
    const { buffer } = await untilAborted(preparation, () => loadOutboundMediaFromUrl(urls[0], {
      ...mediaOptions, maxBytes: limits.maxBytes, optimizeImages: false, requestInit: { signal: preparation },
    }));
    preparation.throwIfAborted();
    bytes = buffer;
  } catch {
    signal.throwIfAborted();
    if (deadline.aborted) throw new Error("fluxer_voice_preparation_timeout");
    // Do not echo a source URL, path, credential, or loader diagnostics.
    throw new Error("fluxer_voice_media_load_rejected");
  }
  signal.throwIfAborted();
  return bytes;
}

async function prepareVoice(
  transport: Transport, payload: VoicePayload, media: VoiceMedia,
  mediaLoadTimeoutSeconds: number, signal: AbortSignal,
) {
  let bytes = await loadVoiceBytes(transport, payload, media, mediaLoadTimeoutSeconds, signal);
  signal.throwIfAborted();
  let metadata: ReturnType<typeof inspectVoiceWav>;
  try {
    metadata = inspectVoiceWav(bytes, transport.voiceLimits);
  } catch (error) {
    if (!(error instanceof NotNativePcmWav)) throw error;
    bytes = await convertVoiceToWav(bytes, transport.voiceLimits, signal);
    signal.throwIfAborted();
    metadata = inspectVoiceWav(bytes, transport.voiceLimits);
  }
  return { bytes, metadata };
}

export async function deliverVoicePayload({
  transport, target, payload, replyToId, continuationReplyToId, standaloneFinalText, onVoicePreparationFailure, onStageFailure, media,
  mediaLoadTimeoutSeconds = defaultMediaLoadTimeoutSeconds, signal, silent, textChunks, beforeSend, assertSendAuthorized, afterSend,
}: {
  transport: Transport;
  target: string;
  payload: VoicePayload;
  replyToId?: string;
  continuationReplyToId?: () => string | undefined;
  standaloneFinalText?: boolean;
  onStageFailure?: (event: "voice_preparation_failed" | "voice_upload_failed") => void;
  onVoicePreparationFailure?: (text: string) => Promise<string>;
  media: VoiceMedia;
  mediaLoadTimeoutSeconds?: number;
  signal: AbortSignal;
  silent?: boolean;
  textChunks: (text: string) => Iterable<string>;
  beforeSend?: () => Promise<void>;
  assertSendAuthorized?: () => void;
  afterSend?: (messageId: string, replyToId: string | undefined, text: string | undefined, kind: "voice" | "text") => Promise<void> | void;
}) {
  let audio: Awaited<ReturnType<typeof prepareVoice>>;
  try {
    audio = await prepareVoice(transport, payload, media, mediaLoadTimeoutSeconds, signal);
  } catch (error) {
    signal.throwIfAborted();
    onStageFailure?.("voice_preparation_failed");
    if (!onVoicePreparationFailure || !payload.text?.trim()) throw error;
    // Only failures inside voice preparation are safe to fall back from.
    // Once sendVoice is entered, Fluxer may already have accepted the post.
    return onVoicePreparationFailure(payload.text);
  }
  const chunks = payload.text?.trim() ? [...textChunks(payload.text)] : [];
  const prepare = async () => {
    signal.throwIfAborted();
    await beforeSend?.();
    signal.throwIfAborted();
  };
  await prepare();
  signal.throwIfAborted();
  assertSendAuthorized?.();
  let voiceId: string;
  try {
    voiceId = await transport.sendVoice(target, audio.bytes, audio.metadata, replyToId, { signal, silent });
  } catch (error) {
    if (!signal.aborted) onStageFailure?.("voice_upload_failed");
    throw error;
  }
  await afterSend?.(voiceId, replyToId, undefined, "voice");
  for (const chunk of chunks) {
    await prepare();
    signal.throwIfAborted();
    assertSendAuthorized?.();
    const chunkReplyToId = standaloneFinalText ? undefined : continuationReplyToId?.();
    const textId = await transport.send(target, chunk, chunkReplyToId, { signal, silent });
    await afterSend?.(textId, chunkReplyToId, chunk, "text");
  }
  if (!voiceId) throw new Error("fluxer_voice_delivery_unconfirmed");
  return voiceId;
}
