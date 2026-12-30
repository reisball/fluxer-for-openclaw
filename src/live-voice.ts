import type { RemoteParticipant, RemoteTrackPublication, Room } from "@livekit/rtc-node";
import { wrapPcmInWav } from "./voice-normalization.ts";

export type Clip = { bytes: Buffer; startedAt: number; durationMs: number };
type Sink = (clip: Clip) => void;
export type CaptureOptions = {
  realtimeFrame?: (data: Int16Array) => void;
  endSilenceMs?: number;
  finishing?: (waiting: boolean) => void;
  deferSubscription?: (subscribe: () => void) => void;
};
const rate = 48000;
const samples = 480; // LiveKit delivers 10 ms mono frames.
const maxFrames = 6000;

// A stopped microphone may stop producing frames, so finish on wall time too.
export function segmentSpeech(emit: Sink, signal: AbortSignal, options: CaptureOptions = {}) {
  const { finishing } = options;
  let frames: Buffer[] = [];
  let active = false;
  let tail: ReturnType<typeof setTimeout> | undefined;
  let start = 0;
  let last = 0;
  function flush() {
    const closing = !!tail;
    clearTimeout(tail);
    tail = undefined;
    const blocks = frames;
    frames = [];
    if (!signal.aborted && blocks.length) {
      emit({ bytes: wrapPcmInWav(Buffer.concat(blocks), rate), startedAt: start, durationMs: blocks.length * 10 });
    }
    // Enqueue before releasing the floor: the question detector may take
    // over this wait at the very same instant the quiet timer expires.
    if (closing) finishing?.(false);
  }
  signal.addEventListener("abort", () => {
    clearTimeout(tail);
    frames = [];
    if (tail) finishing?.(false);
    tail = undefined;
  }, { once: true });
  return {
    speaking(value: boolean) {
      if (signal.aborted || value === active) return;
      const endSilenceMs = options.endSilenceMs ?? 1500;
      active = value;
      if (active) {
        if (!tail && Date.now() - last > 500) frames = [];
        clearTimeout(tail);
        if (tail) finishing?.(false);
        tail = undefined;
      } else if (endSilenceMs === 0) {
        flush();
      } else {
        tail = setTimeout(flush, endSilenceMs);
        finishing?.(true);
      }
    },
    frame(data: Int16Array) {
      if (signal.aborted) return;
      if (data.length !== samples) throw new Error("Unexpected audio frame");
      const now = Date.now();
      if (!active && !tail && now - last > 500) frames = [];
      if (!frames.length) start = now - 10;
      last = now;
      const block = Buffer.allocUnsafe(samples * 2);
      for (let i = 0; i < samples; i++) block.writeInt16LE(data[i], i * 2);
      frames.push(block);
      if (!active && !tail && frames.length > 50) {
        frames.shift();
        start = now - 500;
      }
      if (frames.length >= maxFrames) flush();
    },
  };
}

type RTC = typeof import("@livekit/rtc-node");
export type Listen = (userId: string, signal: AbortSignal, emit: Sink, failed: () => void, options?: CaptureOptions) => void;

// Bind consent to one current connection object, never to a display name,
// screen audio, future reconnect or a second device on the same account.
export function microphone(room: Room, rtc: RTC): Listen {
  return (userId, signal, emit, failed, options) => {
    signal.throwIfAborted();
    const matches = [...room.remoteParticipants.values()].filter(p =>
      /^user_([1-9][0-9]{0,19})_.+$/.exec(p.identity ?? "")?.[1] === userId);
    if (matches.length !== 1) throw new Error("Expected one voice connection");
    const person = matches[0];
    const turns = segmentSpeech(emit, signal, options);
    let ready = false;
    let mic: RemoteTrackPublication | undefined;
    let reader: ReadableStreamDefaultReader<import("@livekit/rtc-node").AudioFrame> | undefined;
    function published(pub: RemoteTrackPublication, p: RemoteParticipant) {
      if (signal.aborted || p !== person || pub.source !== rtc.TrackSource.SOURCE_MICROPHONE ||
          pub.kind !== rtc.TrackKind.KIND_AUDIO || pub === mic) return;
      if (mic) return failed();
      mic = pub;
      if (ready) subscribeMic(pub);
    }
    function subscribeMic(pub: RemoteTrackPublication) {
      try { pub.setSubscribed(true); } catch { failed(); }
    }
    const subscribed = async (track: import("@livekit/rtc-node").RemoteTrack, pub: RemoteTrackPublication, p: RemoteParticipant) => {
      if (!ready || signal.aborted || p !== person || !mic || mic !== pub || reader) return;
      try {
        reader = new rtc.AudioStream(track, { sampleRate: rate, numChannels: 1, frameSizeMs: 10 }).getReader();
        while (!signal.aborted) {
          const { value, done } = await reader.read();
          if (done || signal.aborted) break;
          if (value.sampleRate !== rate || value.channels !== 1) throw new Error("Unexpected PCM format");
          if (options?.realtimeFrame) options.realtimeFrame(value.data);
          else turns.frame(value.data);
        }
      } catch { /* fail closed below */ }
      if (!signal.aborted) failed();
    };
    const speakers = (list: import("@livekit/rtc-node").Participant[]) => { if (ready && !options?.realtimeFrame) turns.speaking(list.includes(person)); };
    const gone = (p: RemoteParticipant) => { if (p === person) failed(); };
    const lost = (pub: RemoteTrackPublication) => { if (mic && pub === mic) failed(); };
    const unsubscribed = (_track: unknown, pub: RemoteTrackPublication) => lost(pub);
    const refused = (sid: string, p: RemoteParticipant) => { if (p === person && mic?.sid === sid) failed(); };
    room.on("trackPublished", published).on("trackSubscribed", subscribed).on("activeSpeakersChanged", speakers)
      .on("participantDisconnected", gone).on("trackUnpublished", lost).on("trackUnsubscribed", unsubscribed)
      .on("trackSubscriptionFailed", refused);
    signal.addEventListener("abort", () => {
      room.off("trackPublished", published).off("trackSubscribed", subscribed).off("activeSpeakersChanged", speakers)
        .off("participantDisconnected", gone).off("trackUnpublished", lost).off("trackUnsubscribed", unsubscribed)
        .off("trackSubscriptionFailed", refused);
      void reader?.cancel().catch(() => {});
      try { if (ready) mic?.setSubscribed(false); } catch { /* publication already gone */ }
    }, { once: true });
    // Pin an existing publication now, not after category resolution.
    for (const pub of person.trackPublications.values()) published(pub, person);
    const subscribe = () => {
      if (signal.aborted || ready) return;
      if (room.remoteParticipants.get(person.identity) !== person) return failed();
      if (mic && ![...person.trackPublications.values()].includes(mic)) return failed();
      ready = true;
      if (mic) subscribeMic(mic);
    };
    if (options?.deferSubscription) options.deferSubscription(subscribe);
    else subscribe();
  };
}
