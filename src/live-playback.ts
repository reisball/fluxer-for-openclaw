import { untilAborted } from "./abortable-wait.ts";
import type { Room, LocalAudioTrack } from "@livekit/rtc-node";

export type Play = (pcm: Buffer, signal: AbortSignal) => Promise<void>;

// convertVoiceToWav supplies 24 kHz mono PCM16LE after its fixed header.
// Use a short queue and pad only the last 10 ms frame, never a user's input.
export function playback(room: Room, rtc: typeof import("@livekit/rtc-node"), fail: () => void): Play {
  return async (pcm, signal) => {
    signal.throwIfAborted();
    const local = room.localParticipant;
    if (!local || !pcm.length || pcm.length % 2) throw new Error("Invalid live audio");
    const source = new rtc.AudioSource(24000, 1, 100);
    let track: LocalAudioTrack | undefined;
    let sid: string | undefined;
    const clear = () => { try { source.clearQueue(); } catch { fail(); } };
    const lost = (pub: { sid?: string }) => { if (sid && pub?.sid === sid) fail(); };
    signal.addEventListener("abort", clear, { once: true });
    room.on(rtc.RoomEvent.LocalTrackUnpublished, lost);
    try {
      track = rtc.LocalAudioTrack.createAudioTrack("speech", source);
      const publication = await local.publishTrack(track, new rtc.TrackPublishOptions({
        source: rtc.TrackSource.SOURCE_MICROPHONE,
      }));
      sid = publication.sid;
      if (!sid) { fail(); throw new Error("Missing speech publication"); }
      // Publication alone does not mean a subscriber is listening yet.
      await untilAborted(AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        () => publication.waitForSubscription());
      for (let i = 0; i < pcm.length; i += 480) {
        signal.throwIfAborted();
        const data = new Int16Array(240);
        for (let j = 0; j < 240 && i + j * 2 < pcm.length; j++) data[j] = pcm.readInt16LE(i + j * 2);
        await source.captureFrame(new rtc.AudioFrame(data, 24000, 1, 240));
      }
      await source.waitForPlayout();
      signal.throwIfAborted();
    } finally {
      room.off(rtc.RoomEvent.LocalTrackUnpublished, lost);
      signal.removeEventListener("abort", clear);
      clear();
      try {
        if (sid) await local.unpublishTrack(sid, false);
      } catch {
        fail();
        // fail() revokes the call signal and starts disconnect.
      } finally {
        if (track) await track.close();
        else await source.close();
      }
    }
  };
}
