import { Readable } from "node:stream";
import type { LocalAudioTrack, LocalTrackPublication, Room } from "@livekit/rtc-node";
import { untilAborted } from "./abortable-wait.ts";

export type Stream = (signal: AbortSignal, failed: () => void) => Promise<{
  write(pcm: Buffer, audible?: boolean): void;
  readonly queuedBytes?: number;
  clear(): void;
  endTurn?(): void;
  drain?(): Promise<void>;
}>;

// The SDK's pending-input queue caps both chunks (320) and bytes (1 MiB).
// For output a fast model can exceed both during ordinary playback. Use
// Node's byte stream with two minutes of headroom independent of delta size.
export const maxBacklog = 120 * 24000 * 2;
export const maxDelta = 1024 * 1024;

// Keep one microphone publication across replies. Unlike file playback, the
// provider can interrupt a chunk already being fed to LiveKit and start anew.
export function streaming(room: Room, rtc: typeof import("@livekit/rtc-node"), fail: () => void,
  check?: () => void): Stream {
  return async (consent, failed) => {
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
    const queue = new Readable({ highWaterMark: maxBacklog, read() {} });
    const source = new rtc.AudioSource(24000, 1, 100);
    let track: LocalAudioTrack | undefined;
    let publishing: Promise<LocalTrackPublication> | undefined;
    let sid: string | undefined;
    let generation = 0, writing = false;
    let feeding = Promise.resolve();

    function clear() {
      generation++;
      queue.read();
      try { source.clearQueue(); } catch { fail(); }
    }
    async function pump() {
      writing = true;
      try {
        while (!signal.aborted) {
          const pcm = queue.read(Math.min(4800, queue.readableLength)) as Buffer | null;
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
        get queuedBytes() { return queue.readableLength; },
        write(pcm) {
          if (signal.aborted || !pcm.length) return;
          if (pcm.length % 2 || pcm.length > maxDelta || queue.readableLength + pcm.length > maxBacklog) return broken();
          queue.push(Buffer.from(pcm));
          if (!writing) feeding = pump();
        },
        clear() { if (!signal.aborted) clear(); },
        async drain() {
          await feeding;
          if (!signal.aborted) await source.waitForPlayout();
        },
      };
    } catch (error) {
      stop.abort();
      throw error;
    }
  };
}
