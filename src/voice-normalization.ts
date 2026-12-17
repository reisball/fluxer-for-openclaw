import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { VoiceLimits } from "./outbound-voice.ts";

const sampleRate = 24_000;
const wavHeaderBytes = 44;
const conversionTimeoutMs = 15_000;
// Allow only the intended demuxers; in particular this excludes raw PCM and
// playlist/manifest formats. The only input path is our own private copy.
const inputOptions = ["-protocol_whitelist", "file",
  "-format_whitelist", "wav,ogg,matroska,webm,mp3,mov,mp4,m4a,3gp,3g2,mj2,aac"];

function wrapPcmInWav(pcm: Buffer) {
  const header = Buffer.alloc(wavHeaderBytes);
  header.write("RIFF");
  header.writeUInt32LE(pcm.length + 36, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

export async function convertVoiceToWav(bytes: Buffer, limits: VoiceLimits, signal: AbortSignal): Promise<Buffer> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(conversionTimeoutMs)]);
  let dir: string | undefined;
  try {
    const { detectMime, resolveFfmpegBin, runFfprobe } = await import("openclaw/plugin-sdk/media-runtime");
    deadline.throwIfAborted();
    dir = await mkdtemp(join(tmpdir(), "fluxer-voice-"));
    const input = join(dir, "audio");
    // A seekable file also handles ordinary M4A with metadata at the end.
    await writeFile(input, bytes, { mode: 0o600, signal: deadline });
    // These SDK releases do not expose an AbortSignal on runFfprobe. Keep
    // probing independently short and stop before decoding if cancelled.
    const probe = JSON.parse(await runFfprobe([
      "-v", "error", ...inputOptions, "-show_entries", "format=format_name:stream=codec_name,codec_type",
      "-of", "json", input,
    ], { timeoutMs: 5_000, maxBufferBytes: 32 * 1024 })) as {
      format?: { format_name?: string };
      streams?: Array<{ codec_type?: string; codec_name?: string }>;
    };
    deadline.throwIfAborted();
    const [stream] = probe.streams ?? [];
    const format = probe.format?.format_name;
    const codec = stream?.codec_name;
    // FFprobe reports shared names for WebM/Matroska and the MOV family.
    // Where ambiguous, distinguish the container by sniffing bytes only.
    const mime = format === "matroska,webm" || format === "mov,mp4,m4a,3gp,3g2,mj2"
      ? await detectMime({ buffer: bytes }) : undefined;
    const supported = probe.streams?.length === 1 && stream?.codec_type === "audio" && !!codec && (
      format === "wav" ||
      (format === "ogg" && codec === "opus") ||
      (format === "matroska,webm" && codec === "opus" && mime === "video/webm") ||
      (format === "mp3" && codec === "mp3") ||
      (codec === "aac" && (format === "aac" ||
        (format === "mov,mp4,m4a,3gp,3g2,mj2" && (mime === "audio/x-m4a" || mime === "video/mp4"))))
    );
    if (!supported) throw new Error("fluxer_voice_unsupported_audio");

    const byteBudget = limits.maxBytes - wavHeaderBytes;
    const durationBudget = Math.floor(limits.maxSeconds * sampleRate) * 2;
    const maxOutputBytes = Math.min(byteBudget, durationBudget);
    if (maxOutputBytes < 2) throw new Error("fluxer_voice_size_exceeded");

    // The media SDK's runFfmpeg returns text and has no cancellation option;
    // use its trusted binary resolver with the SDK's binary process helper.
    const { runCommandBuffered } = await import("openclaw/plugin-sdk/process-runtime");
    deadline.throwIfAborted();
    const result = await runCommandBuffered([resolveFfmpegBin(), "-hide_banner", "-loglevel", "error",
      "-nostdin", "-xerror", ...inputOptions, "-threads", "1", "-i", input, "-map", "0:a:0",
      "-c:a", "pcm_s16le", "-ac", "1", "-ar", String(sampleRate), "-f", "s16le", "pipe:1",
    ], { maxOutputBytes, discardOutput: { stderr: true }, signal: deadline, timeoutMs: conversionTimeoutMs });
    deadline.throwIfAborted();
    if (result.termination === "output-limit") {
      throw new Error(byteBudget <= durationBudget ? "fluxer_voice_size_exceeded" : "fluxer_voice_duration_exceeded");
    }
    if (result.termination !== "exit" || result.code !== 0 || result.error ||
        result.stdout.length === 0 || result.stdout.length % 2 !== 0) {
      throw new Error("fluxer_voice_conversion_failed");
    }
    return wrapPcmInWav(result.stdout);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof Error && [
      "fluxer_voice_unsupported_audio", "fluxer_voice_size_exceeded", "fluxer_voice_duration_exceeded",
    ].includes(error.message)) throw error;
    // Never pass paths or decoder diagnostics to the message tool.
    // eslint-disable-next-line preserve-caught-error -- The decoder error may contain private paths.
    throw new Error("fluxer_voice_conversion_failed");
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {
      throw new Error("fluxer_voice_conversion_failed");
    });
  }
}
