import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunMediaUnderstandingFileParams, RunMediaUnderstandingFileResult } from "openclaw/plugin-sdk/media-understanding-runtime";
import { tagFailure, type FailureReason } from "./failure.ts";
import type { InboundStage } from "./inbound-diagnostics.ts";
import { channel } from "./identity.ts";
import { inboundTransferDeadline } from "./attachment-limits.ts";
import { attachmentExpiry, publicMediaUrl } from "./attachment-url.ts";
import { cleanupVoiceDirectory } from "./voice-cleanup.ts";

// Only live calls and meeting clips use these bounds. Native voice notes
// inherit the host's per-model timeouts and returned transcript length.
const CLIP_TIMEOUT_MS = 60_000;
const MAX_CLIP_CHARS = 16_000;
const ID = /^[1-9][0-9]{0,19}$/;
const FORMATS = {
  wav: { mime: "audio/wav", types: ["audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave"] },
  m4a: { mime: "audio/mp4", types: ["audio/mp4", "audio/x-m4a", "audio/m4a"] },
} as const;
type Format = keyof typeof FORMATS;

interface AttachmentScope {
  channelId: string;
  messageId: string;
}

export interface VoiceEndpoints {
  mediaOrigins: readonly string[];
  apiBases: readonly string[];
  api: string;
}

export interface VoiceAttachment {
  id: string;
  fileName: string;
  size: number;
  format: Format;
  url: string;
  expiresAt?: number;
}

export type DownloadedVoice = { format: Format; bytes: Buffer };

function baseMime(value: unknown) {
  return typeof value === "string" && value.length <= 128 ? value.split(";", 1)[0].trim().toLowerCase() : "";
}

function hasMime(format: Format, value: unknown) {
  const mime = baseMime(value);
  return FORMATS[format].types.some((type) => type === mime);
}

function voiceDestination(url: unknown, endpoints: VoiceEndpoints, scope: AttachmentScope, id: string, fileName: string) {
  const approved = publicMediaUrl(url, endpoints.mediaOrigins, scope.channelId, id, fileName);
  if (approved) return { url: approved, authenticated: false };
  // Bot-authenticated GET is documented for API-proxied attachments. The
  // separate attachment-token endpoint is session-only and is never called.
  const route = `/channels/${scope.channelId}/attachments/${id}/${encodeURIComponent(fileName)}`;
  if (endpoints.apiBases.some((base) => url === base + route || url === `${base}${route}?mid=${scope.messageId}`)) {
    return { url: `${endpoints.api}${route}?mid=${scope.messageId}`, authenticated: true };
  }
}

export function normalizeVoiceAttachment(raw: unknown, endpoints: VoiceEndpoints, scope: AttachmentScope): VoiceAttachment | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
      !ID.test(scope.channelId) || !ID.test(scope.messageId)) return;
  const { id, filename, size, content_type, url, expired, expires_at } = raw as Record<string, unknown>;
  // Current Fluxer clients emit WAV or M4A. Restrict the storage key to a
  // single safe ASCII basename; scratch files use a fixed, unrelated name.
  if (typeof id !== "string" || !ID.test(id) || typeof filename !== "string" ||
      !/^[a-z0-9_-][a-z0-9_.-]{0,249}\.(?:wav|m4a)$/i.test(filename) ||
      typeof size !== "number" || !Number.isSafeInteger(size) || size < 1 ||
      (expired !== undefined && expired !== null && expired !== false) || typeof url !== "string") return;
  const format = filename.toLowerCase().endsWith(".wav") ? "wav" : "m4a";
  const expiresAt = attachmentExpiry(expires_at);
  if (!hasMime(format, content_type) || expiresAt === null || !voiceDestination(url, endpoints, scope, id, filename)) return;
  return { id, fileName: filename, size, format, url, ...(expiresAt === undefined ? {} : { expiresAt }) };
}

// Verify the PCM shape produced by Fluxer's WAV encoder, not just RIFF magic.
function isNativeWav(bytes: Buffer) {
  if (bytes.length <= 44 || bytes.toString("latin1", 0, 4) !== "RIFF" ||
      bytes.readUInt32LE(4) !== bytes.length - 8 || bytes.toString("latin1", 8, 12) !== "WAVE" ||
      bytes.toString("latin1", 12, 16) !== "fmt " || bytes.readUInt32LE(16) !== 16 ||
      bytes.readUInt16LE(20) !== 1 || bytes.readUInt16LE(22) !== 1 ||
      bytes.readUInt16LE(32) !== 2 || bytes.readUInt16LE(34) !== 16) return false;
  const sampleRate = bytes.readUInt32LE(24);
  if (sampleRate < 8000 || sampleRate > 192000 || bytes.readUInt32LE(28) !== sampleRate * 2) return false;
  let offset = 36;
  let data = false;
  for (let i = 0; i < 128 && offset < bytes.length; i++) {
    if (bytes.length - offset < 8) return false;
    const kind = bytes.toString("latin1", offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    offset += 8 + size + (size % 2);
    if (offset > bytes.length) return false;
    if (kind === "data") {
      if (data || size === 0 || size % 2 !== 0) return false;
      data = true;
    } else if (kind !== "LIST" && kind !== "JUNK") return false;
  }
  return data && offset === bytes.length;
}

// Bounded ISO BMFF container check: require an audio-only track and media
// payload. The configured decoder/provider, not this check, validates samples.
function mp4Boxes(bytes: Buffer, start: number, end: number) {
  const boxes: { type: string; start: number; end: number }[] = [];
  while (start < end && boxes.length < 2048) {
    if (end - start < 8) return;
    const size = bytes.readUInt32BE(start);
    if (size < 8 || size > end - start) return;
    boxes.push({ type: bytes.toString("latin1", start + 4, start + 8), start: start + 8, end: start + size });
    start += size;
  }
  return start === end ? boxes : undefined;
}

function isNativeM4a(bytes: Buffer) {
  const boxes = mp4Boxes(bytes, 0, bytes.length);
  if (!boxes || boxes[0]?.type !== "ftyp" || boxes[0].end - boxes[0].start < 8 ||
      !boxes.some((box) => box.type === "mdat" && box.end > box.start)) return false;
  const movies = boxes.filter((box) => box.type === "moov");
  if (movies.length !== 1) return false;
  const { start, end } = movies[0];
  const tracks = mp4Boxes(bytes, start, end)?.filter((box) => box.type === "trak");
  if (tracks?.length !== 1) return false;
  const media = mp4Boxes(bytes, tracks[0].start, tracks[0].end)?.filter((box) => box.type === "mdia");
  if (media?.length !== 1) return false;
  const handlers = mp4Boxes(bytes, media[0].start, media[0].end)?.filter((box) => box.type === "hdlr");
  return handlers?.length === 1 && handlers[0].end - handlers[0].start >= 24 &&
    bytes.toString("latin1", handlers[0].start + 8, handlers[0].start + 12) === "soun";
}

export async function downloadVoice(
  attachment: VoiceAttachment,
  endpoints: VoiceEndpoints,
  scope: AttachmentScope,
  token: string,
  lifetime: AbortSignal,
  maxBytes: number,
): Promise<DownloadedVoice | undefined> {
  // Revalidate URL, metadata and expiry on dequeue, not just at ingress.
  if (lifetime.aborted || (attachment.expiresAt !== undefined && attachment.expiresAt <= Date.now()) ||
      !ID.test(scope.channelId) || !ID.test(scope.messageId) || !ID.test(attachment.id) ||
      (attachment.format !== "wav" && attachment.format !== "m4a") ||
      !/^[a-z0-9_-][a-z0-9_.-]{0,249}\.(?:wav|m4a)$/i.test(attachment.fileName) ||
      !Number.isSafeInteger(attachment.size) || attachment.size < 1) return;
  const { id, fileName, size, format, url } = attachment;
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return;
  if (size > maxBytes) throw tagFailure(new Error(), "oversize");
  const destination = voiceDestination(url, endpoints, scope, id, fileName);
  if (!destination) return;
  const deadline = inboundTransferDeadline(size, lifetime);
  const { signal, waitForProgress, stopIdleTimer } = deadline;
  try {
    const response = await fetch(destination.url, {
      signal, redirect: "error", credentials: "omit",
      headers: {
        Accept: FORMATS[format].mime, "Accept-Encoding": "identity",
        ...(destination.authenticated ? { Authorization: `Bot ${token}` } : {}),
      },
    });
    const declared = response.headers.get("content-length");
    const encoding = response.headers.get("content-encoding");
    if (signal.aborted || response.status !== 200 || response.redirected || !response.body ||
        !hasMime(format, response.headers.get("content-type")) ||
        (encoding !== null && encoding.toLowerCase() !== "identity") ||
        (declared !== null && (!/^\d+$/.test(declared) || Number(declared) !== size))) {
      void response.body?.cancel().catch(() => {});
      signal.throwIfAborted();
      return;
    }
    const reader = response.body.getReader();
    try {
      const bytes = Buffer.allocUnsafe(size);
      let offset = 0;
      while (!signal.aborted) {
        waitForProgress();
        const { done, value } = await reader.read();
        signal.throwIfAborted();
        if (done) {
          if (offset === size && (format === "wav" ? isNativeWav(bytes) : isNativeM4a(bytes))) {
            return { format, bytes };
          }
          return;
        }
        if (!value.byteLength) continue;
        stopIdleTimer();
        if (value.byteLength > size - offset) return;
        bytes.set(value, offset);
        offset += value.byteLength;
      }
    } finally {
      void reader.cancel().catch(() => {});
    }
  } catch { /* Don't propagate URLs, redirects, or HTTP error details. */ }
  finally { stopIdleTimer(); }
  if (deadline.timedOut) throw tagFailure(new Error(), "timeout");
}

type TranscribeParams = RunMediaUnderstandingFileParams & { capability: "audio" };
export type AudioBudgetReader = (params: { cfg: TranscribeParams["cfg"] }) =>
  Promise<{ enabled: false } | { enabled: true; maxBytes: number }>;

export function voiceNoteNotice(reason: FailureReason, stage: InboundStage) {
  switch (reason) {
    case "oversize": return "Voice message too large for transcription. Please split it or send text.";
    case "invalid_attachment": return "Invalid voice attachment. Please record a new voice message.";
    case "disabled": return "Voice transcription is disabled. Please send text.";
    case "scope_denied": return "Voice transcription is not allowed here. Please send text.";
    case "timeout":
      if (stage === "voice_download") return "Voice download timed out. Please resend the message.";
      if (stage === "voice_transcription") return "Transcription timed out. Please retry or send text.";
  }
}

type Execution = { signal: AbortSignal; assertCurrent: () => void };
export type VoiceTranscriber = (params: TranscribeParams, execution: Execution) => Promise<RunMediaUnderstandingFileResult>;

const transcribeWithSdk: VoiceTranscriber = async (params, execution) => {
  const { runMediaUnderstandingFile } = await import("openclaw/plugin-sdk/media-understanding-runtime");
  execution.assertCurrent();
  // The generic SDK audio call uses the same stock transcription path as
  // transcribeAudioFile and exposes session scope in its public parameter contract.
  return runMediaUnderstandingFile(params, execution);
};

// Keep each account’s slot across transport restarts until its SDK operation
// settles, even after the caller stops waiting.
const transcribingAccounts = new Set<string>();

export class VoiceTranscriptionBusy extends Error {}

async function runBoundedTranscription(accountId: string, params: TranscribeParams, signal: AbortSignal, transcribe: VoiceTranscriber, check?: () => void) {
  signal.throwIfAborted();
  if (transcribingAccounts.has(accountId)) throw new VoiceTranscriptionBusy();
  const abort = Promise.withResolvers<never>();
  const onAbort = () => abort.reject(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  transcribingAccounts.add(accountId);
  const assertCurrent = () => { signal.throwIfAborted(); check?.(); };
  const operation = Promise.resolve().then(() => {
    assertCurrent();
    return transcribe(params, { signal, assertCurrent });
  }).finally(() => { transcribingAccounts.delete(accountId); });
  try {
    // Attach handlers to both branches, including late SDK failures.
    return await Promise.race([operation, abort.promise]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export async function transcribeVoice(
  accountId: string,
  audio: DownloadedVoice,
  cfg: TranscribeParams["cfg"],
  route: { agentId: string; sessionKey: string },
  chatType: NonNullable<TranscribeParams["scopeContext"]>["chatType"],
  lifetime: AbortSignal,
  transcribe: VoiceTranscriber = transcribeWithSdk,
  preserveLines = false,
  assertCurrent?: () => void,
  onEmpty?: (decision: NonNullable<RunMediaUnderstandingFileResult["decision"]>) => void,
  source: "clip" | "note" = "clip",
) {
  if (transcribingAccounts.has(accountId)) throw new VoiceTranscriptionBusy();
  const signal = source === "note" ? lifetime : AbortSignal.any([lifetime, AbortSignal.timeout(CLIP_TIMEOUT_MS)]);
  signal.throwIfAborted();
  const dir = await mkdtemp(join(tmpdir(), `${channel}-voice-`));
  try {
    const filePath = join(dir, `voice.${audio.format}`);
    await writeFile(filePath, audio.bytes, { mode: 0o600, flag: "wx", signal });
    signal.throwIfAborted();
    const result = await runBoundedTranscription(accountId, {
      capability: "audio", cfg, filePath, mime: FORMATS[audio.format].mime, agentId: route.agentId,
      scopeContext: { channel, chatType, sessionKey: route.sessionKey },
    }, signal, transcribe, assertCurrent);
    signal.throwIfAborted();
    const raw = source === "note" ? result?.text : result?.text?.slice(0, MAX_CLIP_CHARS);
    const lines = preserveLines ? raw?.replace(/\r\n?/g, "\n") : raw;
    const transcript = lines?.replace(/[\p{Cc}\p{Cf}]/gu, c => preserveLines && c === "\n" ? c : " ").trim();
    if (!transcript && result?.decision) onEmpty?.(result.decision);
    return transcript || undefined;
  } finally {
    await cleanupVoiceDirectory(dir);
  }
}
