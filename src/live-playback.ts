import { interruptionSettings, speakerFloor, type PlaybackPolicy } from "./live-floor.ts";
import { untilAborted } from "./abortable-wait.ts";
import type { Room, LocalAudioTrack } from "@livekit/rtc-node";

export type Play = (pcm: Buffer, signal: AbortSignal, policy?: PlaybackPolicy) => Promise<void | false>;

// convertVoiceToWav supplies 24 kHz mono PCM16LE after its fixed header.
// Use a short queue and pad only the last 10 ms frame, never a user's input.
export function playback(room: Room, rtc: typeof import("@livekit/rtc-node"), fail: () => void): Play {
  const floor = speakerFloor(room);
  return async (pcm, signal, policy = interruptionSettings()) => {
    signal.throwIfAborted();
    const local = room.localParticipant;
    if (!local || !pcm.length || pcm.length % 2) throw new Error("Invalid live audio");
    const source = new rtc.AudioSource(24000, 1, 100);
    let track: LocalAudioTrack | undefined;
    let sid: string | undefined;
    const clear = () => { try { source.clearQueue(); } catch { fail(); } };
    let cursor = 0;
    const gate = floor.watch(policy, () => {
      // rtc-node reports queue depth in milliseconds, including the frame
      // being captured. Rewind only unplayed frames, never the entire reply.
      const queued = Math.ceil(source.queuedDuration / 10);
      if (queued > 0) cursor = Math.max(0, cursor - queued * 480);
      clear();
    });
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
      while (cursor < pcm.length) {
        if (gate.blocked()) {
          if (!await gate.ready(signal)) return false;
          continue; // recheck after the asynchronous wait
        }
        signal.throwIfAborted();
        gate.start();
        const i = cursor;
        cursor += 480;
        const data = new Int16Array(240);
        for (let j = 0; j < 240 && i + j * 2 < pcm.length; j++) data[j] = pcm.readInt16LE(i + j * 2);
        await source.captureFrame(new rtc.AudioFrame(data, 24000, 1, 240));
        if (cursor >= pcm.length) await source.waitForPlayout();
      }
      // rtc-node estimates playout with a timer, not a native delivery ack.
      // Let the last frames drain before clearQueue/unpublish. Revocation
      // still clears the source synchronously and cancels this grace period.
      let drain: ReturnType<typeof setTimeout> | undefined;
      try {
        await untilAborted(signal, () => new Promise<void>(resolve => { drain = setTimeout(resolve, 60); }));
      } finally {
        clearTimeout(drain);
      }
      signal.throwIfAborted();
    } finally {
      gate.close();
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
