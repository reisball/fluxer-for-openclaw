import type { RemoteParticipant, RemoteTrackPublication, Room } from "@livekit/rtc-node";
import { wrapPcmInWav } from "./voice-normalization.ts";

export type Clip = { bytes: Buffer; startedAt: number; durationMs: number };
type Sink = (clip: Clip) => void;
export type CaptureOptions = {
  realtimeFrame?: (data: Int16Array) => void;
  endSilenceMs?: number;
  meeting?: boolean;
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
    // Do not turn idle pre-roll into an utterance on a graceful stop.
    finish() { if (active || tail) flush(); },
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
      if (frames.length >= (options.meeting ? 1500 : maxFrames)) flush();
    },
  };
}

type RTC = typeof import("@livekit/rtc-node");
export type Listen = (userId: string, signal: AbortSignal, emit: Sink, failed: () => void,
  options?: CaptureOptions) => void | (() => void);

export function voiceUserId(identity: string) {
  return /^user_([1-9][0-9]{0,19})_.+$/.exec(identity)?.[1];
}

// Each consent has its own segmenter, lifetime and starting frame. Only the
// transport subscription and PCM reader are shared, never clips or pre-roll.
type Consumer = {
  ready: boolean;
  failed(): void;
  frame(data: Int16Array): void;
  speaking(value: boolean): void;
};
type Input = {
  person: RemoteParticipant;
  consumers: Set<Consumer>;
  mic?: RemoteTrackPublication;
  subscribed: boolean;
  speaking: boolean;
  reader?: ReadableStreamDefaultReader<import("@livekit/rtc-node").AudioFrame>;
};

export function microphone(room: Room, rtc: RTC): Listen {
  const inputs = new Map<RemoteParticipant, Input>();
  function fail(input: Input) {
    for (const consumer of [...input.consumers]) consumer.failed();
  }
  function reconcile(input: Input) {
    const wanted = [...input.consumers].some(c => c.ready);
    if (!input.mic || wanted === input.subscribed) return;
    if (!wanted) {
      void input.reader?.cancel().catch(() => {});
      input.reader = undefined;
    }
    input.subscribed = wanted;
    try { input.mic.setSubscribed(wanted); } catch { if (wanted) fail(input); }
  }
  function published(pub: RemoteTrackPublication, p: RemoteParticipant) {
    const input = inputs.get(p);
    if (!input || pub.source !== rtc.TrackSource.SOURCE_MICROPHONE ||
        pub.kind !== rtc.TrackKind.KIND_AUDIO || pub === input.mic) return;
    if (input.mic) return fail(input);
    input.mic = pub;
    reconcile(input);
  }
  async function subscribed(track: import("@livekit/rtc-node").RemoteTrack, pub: RemoteTrackPublication, p: RemoteParticipant) {
    const input = inputs.get(p);
    if (!input?.subscribed || input.mic !== pub || input.reader) return;
    try {
      const reader = new rtc.AudioStream(track, { sampleRate: rate, numChannels: 1, frameSizeMs: 10 }).getReader();
      input.reader = reader;
      while (true) {
        const { value, done } = await reader.read();
        if (input.reader !== reader) return;
        if (done) break;
        if (value.sampleRate !== rate || value.channels !== 1 || value.data.length !== samples) {
          throw new Error("Unexpected PCM format");
        }
        for (const c of input.consumers) {
          if (!c.ready) continue;
          try { c.frame(value.data); } catch { c.failed(); }
        }
      }
    } catch { /* fail closed below */ }
    if (input.subscribed) fail(input);
  }
  function speakers(list: import("@livekit/rtc-node").Participant[]) {
    for (const input of inputs.values()) {
      const active = input.speaking = list.includes(input.person);
      for (const c of input.consumers) if (c.ready) c.speaking(active);
    }
  }
  const gone = (p: RemoteParticipant) => { const input = inputs.get(p); if (input) fail(input); };
  const lost = (pub: RemoteTrackPublication) => {
    for (const input of inputs.values()) if (input.mic === pub) fail(input);
  };
  const unsubscribed = (_track: unknown, pub: RemoteTrackPublication) => {
    // Removing the final active reader may leave a deferred /listen waiting.
    // Its own subscription has not started yet; local teardown isn't a loss.
    for (const input of inputs.values()) if (input.mic === pub && input.subscribed) fail(input);
  };
  const refused = (sid: string, p: RemoteParticipant) => {
    const input = inputs.get(p);
    if (input && input.mic?.sid === sid) fail(input);
  };

  // Pin a current connection before any deferred authorization, never a
  // display name, another device, screen audio or a future reconnect.
  return (userId, signal, emit, failed, options) => {
    signal.throwIfAborted();
    const matches = [...room.remoteParticipants.values()].filter(p => voiceUserId(p.identity) === userId);
    if (matches.length !== 1) throw new Error("Expected one voice connection");
    const person = matches[0];
    const turns = segmentSpeech(emit, signal, options);
    const consumer: Consumer = {
      ready: false,
      failed() {
        if (options?.meeting && !signal.aborted) turns.finish();
        failed();
      },
      // Realtime attaches its sink between registration and consent activation.
      frame: data => (options?.realtimeFrame ?? turns.frame)(data),
      speaking: value => { if (!options?.realtimeFrame) turns.speaking(value); },
    };
    if (!inputs.size) {
      room.on("trackPublished", published).on("trackSubscribed", subscribed).on("activeSpeakersChanged", speakers)
        .on("participantDisconnected", gone).on("trackUnpublished", lost).on("trackUnsubscribed", unsubscribed)
        .on("trackSubscriptionFailed", refused);
    }
    const input: Input = inputs.get(person) ?? { person, consumers: new Set(), subscribed: false, speaking: false };
    inputs.set(person, input);
    input.consumers.add(consumer);
    signal.addEventListener("abort", () => {
      input.consumers.delete(consumer);
      if (!input.consumers.size) inputs.delete(person);
      if (!inputs.size) {
        room.off("trackPublished", published).off("trackSubscribed", subscribed).off("activeSpeakersChanged", speakers)
          .off("participantDisconnected", gone).off("trackUnpublished", lost).off("trackUnsubscribed", unsubscribed)
          .off("trackSubscriptionFailed", refused);
      }
      reconcile(input);
    }, { once: true });
    for (const pub of person.trackPublications.values()) published(pub, person);
    const subscribe = () => {
      if (signal.aborted || consumer.ready) return;
      if (room.remoteParticipants.get(person.identity) !== person) return failed();
      if (input.mic && ![...person.trackPublications.values()].includes(input.mic)) return failed();
      consumer.ready = true;
      consumer.speaking(input.speaking);
      reconcile(input);
    };
    if (options?.deferSubscription) options.deferSubscription(subscribe);
    else subscribe();
    return turns.finish;
  };
}
