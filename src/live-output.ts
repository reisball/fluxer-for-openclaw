import { untilAborted } from "./abortable-wait.ts";
import { channel } from "./identity.ts";
import { loadVoiceBytes, voiceMediaOptions, type VoicePayload } from "./outbound-voice.ts";
import { convertVoiceToWav } from "./voice-normalization.ts";
import type { Transport } from "./transport.ts";

type Speech = Parameters<typeof import("openclaw/plugin-sdk/tts-runtime").synthesizeSpeech>[0];
const audioLimits = { maxBytes: 10 * 1024 * 1024, maxSeconds: 180 };

// A Core-generated TTS supplement already contains the chosen voice. Read it
// under the same media policy as outgoing voice notes. Otherwise explicitly
// request synthesis for this turn only; never change session TTS preferences.
export async function liveWav(request: Speech, signal: AbortSignal, transport: Transport,
  timeoutSeconds: number, supplement?: VoicePayload,
  synthesize = async (input: Speech) => {
    const sdk = await import("openclaw/plugin-sdk/tts-runtime");
    signal.throwIfAborted();
    return sdk.synthesizeSpeech(input);
  }) {
  const bound = AbortSignal.any([signal, AbortSignal.timeout(60000)]);
  const bytes = await untilAborted(bound, async () => {
    if (supplement) {
      return loadVoiceBytes(transport, { ...supplement, audioAsVoice: true },
        () => voiceMediaOptions(request.cfg), timeoutSeconds, bound, audioLimits);
    }
    const sdk = await import("openclaw/plugin-sdk/tts-runtime");
    const config = sdk.resolveTtsConfig(request.cfg, {
      channelId: channel, agentId: request.agentId, accountId: request.accountId,
    });
    const limit = Math.min(config.maxTextLength, sdk.getTtsMaxLength(await sdk.resolveTtsPrefsPathAsync(config)));
    let text = request.text;
    if (text.length > limit) {
      const { truncateUtf16Safe } = await import("openclaw/plugin-sdk/text-utility-runtime");
      text = truncateUtf16Safe(text, limit - 3) + "...";
    }
    bound.throwIfAborted();
    const result = await synthesize({ ...request, text, channel, timeoutMs: 45000 });
    if (!result.success || !result.audioBuffer) throw new Error("Live speech unavailable");
    return result.audioBuffer;
  });
  bound.throwIfAborted();
  if (bytes.length > audioLimits.maxBytes) throw new Error("Live speech too large");
  return convertVoiceToWav(bytes, audioLimits, bound);
}
