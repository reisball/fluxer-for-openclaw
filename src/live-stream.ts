import type { LocalAudioTrack, LocalTrackPublication, Room } from "@livekit/rtc-node";
import { untilAborted } from "./abortable-wait.ts";

export type Stream = (signal: AbortSignal, failed: () => void) => Promise<{
  write(pcm: Buffer): void;
  clear(): void;
}>;

type AudioQueue = {
  enqueue(pcm: Buffer): boolean;
  dequeue(): Buffer | undefined;
  clear(): void;
};

// Keep one microphone publication across replies. Unlike file playback, the
// provider can interrupt a chunk already being fed to LiveKit and start anew.
export function streaming(room: Room, rtc: typeof import("@livekit/rtc-node"), fail: () => void,
  check?: () => void): Stream {
  return async (consent, failed) => {
    consent.throwIfAborted();
    // Older supported peers don't export this entry point.
    const path = "openclaw/plugin-sdk/realtime-voice-audio-queue";
    const { createRealtimeVoiceAudioQueue } = await import(path);
    consent.throwIfAborted();
    check?.();
    const local = room.localParticipant;
    if (!local) throw new Error("Missing voice participant");
    const stop = new AbortController();
    const signal = AbortSignal.any([consent, stop.signal]);
    function broken() {
      if (signal.aborted) return;
      stop.abort();
      failed();
    }
    const queue: AudioQueue = createRealtimeVoiceAudioQueue("reject-newest", broken);
    const source = new rtc.AudioSource(24000, 1, 100);
    let track: LocalAudioTrack | undefined;
    let publishing: Promise<LocalTrackPublication> | undefined;
    let sid: string | undefined;
    let generation = 0, writing = false;

    function clear() {
      generation++;
      queue.clear();
      try { source.clearQueue(); } catch { fail(); }
    }
    async function pump() {
      writing = true;
      try {
        while (!signal.aborted) {
          const pcm = queue.dequeue();
          if (!pcm) break;
          const current = generation;
          // Up to 10 ms per capture. Do not insert padding at chunk boundaries.
          for (let i = 0; i < pcm.length && current === generation; i += 480) {
            check?.();
            signal.throwIfAborted();
            const data = new Int16Array(Math.min(240, (pcm.length - i) / 2));
            for (let j = 0; j < data.length; j++) data[j] = pcm.readInt16LE(i + j * 2);
            await source.captureFrame(new rtc.AudioFrame(data, 24000, 1, data.length));
            // A capture already in flight can finish after clearQueue. Flush it
            // before the next generation; only this pump touches captureFrame.
            if (current !== generation && !signal.aborted) source.clearQueue();
          }
        }
      } catch {
        broken();
      } finally {
        writing = false;
      }
    }
    function lost(pub: { sid?: string }) { if (sid && pub?.sid === sid) broken(); }
    async function close() {
      room.off(rtc.RoomEvent.LocalTrackUnpublished, lost);
      clear();
      try {
        // An abort can beat the publication callback. Release that late SID too.
        const pub = await publishing?.catch(() => undefined);
        if (pub?.sid) await local!.unpublishTrack(pub.sid, false);
      } finally {
        if (track) await track.close();
        else await source.close();
      }
    }
    signal.addEventListener("abort", () => { void close().catch(fail); }, { once: true });
    try {
      track = rtc.LocalAudioTrack.createAudioTrack("speech", source);
      publishing = local.publishTrack(track, new rtc.TrackPublishOptions({
        source: rtc.TrackSource.SOURCE_MICROPHONE,
      }));
      const publication = await untilAborted(signal, () => publishing!);
      signal.throwIfAborted();
      sid = publication.sid;
      if (!sid) { fail(); throw new Error("Missing speech publication"); }
      room.on(rtc.RoomEvent.LocalTrackUnpublished, lost);
      await untilAborted(AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        () => publication.waitForSubscription());
      signal.throwIfAborted();
      return {
        write(pcm) {
          if (signal.aborted || !pcm.length) return;
          if (pcm.length % 2) return broken();
          if (queue.enqueue(pcm) && !writing) void pump();
        },
        clear() { if (!signal.aborted) clear(); },
      };
    } catch (error) {
      stop.abort();
      throw error;
    }
  };
}
