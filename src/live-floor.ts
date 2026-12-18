import type { Participant, Room } from "@livekit/rtc-node";
import type { InterruptionSettings } from "./behavior.ts";

export function interruptionSettings(settings: InterruptionSettings = {}) {
  return {
    mode: settings.liveVoiceInterruption ?? "pause",
    quietMs: settings.liveVoiceSilenceMs ?? 1500,
    timeoutMs: (settings.liveVoiceResumeTimeoutSeconds ?? 15) * 1000,
  };
}

// A question is a new turn, not simply voice activity. Restrict this hint to
// the transcript of the consenting speaker; it never grants command authority.
export function isNewQuestion(text: string) {
  return /[?？؟]/u.test(text) ||
    /^(?:wer|wen|wem|wessen|was|wann|wo(?:hin|her)?|wie|warum|wieso|weshalb|welche[rnms]?|kannst du|könntest du|hast du|bist du|what|who|when|where|why|how|which|can you|could you|do you|are you)\b/iu.test(text.trim());
}

// One instance per listening connection. Only admitted clips participate.
// Serial lookahead shares one transcription with normal, ordered dispatch.
// null means the read never started (stale config), undefined means
// it ran but did not yield a transcript. Only the former permits a fresh read.
export type ReadResult = string | undefined | null;
export type TrackRead = (read: Promise<unknown>) => void;
type ReadAhead = (bytes: Buffer, signal: AbortSignal) => Promise<ReadResult>;
type Pending = { admitted?: TrackRead; bytes: Buffer; prepared?: Scope & { controller: AbortController; text: Promise<ReadResult> } };
export type Scope = { sessionKey: string; agentId: string };
export function sameRoute(a: Scope, b: Scope) {
  return a.agentId === b.agentId && a.sessionKey === b.sessionKey;
}
export function liveTurns(signal: AbortSignal) {
  const clips = new Map<string, Pending>();
  let observe: ((clip: Pending) => void) | undefined;
  let chain = Promise.resolve();
  let finishing = false;
  let playing: SpeechDecision | undefined;
  signal.addEventListener("abort", () => { clips.clear(); observe = undefined; }, { once: true });
  return {
    clips,
    finishing(waiting: boolean) {
      finishing = waiting;
      if (playing) {
        playing.finishing = waiting;
        playing.changed?.();
      }
    },
    admitted(id: string, track: TrackRead) {
      const clip = clips.get(id);
      if (clip && !clip.admitted) { clip.admitted = track; observe?.(clip); }
    },
    watch(scope: Scope, read: ReadAhead, turn: AbortSignal, decision: SpeechDecision) {
      const inspect = (clip: Pending) => {
        if (!clip.admitted || turn.aborted || signal.aborted) return;
        if (clip.prepared) {
          if (sameRoute(scope, clip.prepared)) decision.inspect(clip.prepared.text);
          return;
        }
        const controller = new AbortController();
        const lifetime = AbortSignal.any([signal, controller.signal]);
        const text = chain.then(async () => {
          // This is the next turn's audio. Revoking the listening session
          // cancels it; stopping the previous answer does not.
          if (lifetime.aborted) return;
          return read(clip.bytes, lifetime);
        }).catch(() => undefined);
        clip.admitted(text);
        chain = text.then(() => {});
        clip.prepared = { ...scope, text, controller };
        decision.inspect(text);
      };
      playing = decision;
      decision.finishing = finishing;
      observe = inspect;
      for (const clip of clips.values()) inspect(clip);
      return () => { if (observe === inspect) { observe = undefined; playing = undefined; } };
    },
  };
}

export class SpeechDecision {
  finishing = false;
  pending = 0;
  superseded = false;
  changed?: () => void;
  inspect(text: Promise<ReadResult>) {
    this.pending++;
    this.changed?.();
    void text.then(value => {
      if (value === null || (value && isNewQuestion(value))) this.superseded = true;
      this.pending--;
      this.changed?.();
    });
  }
}

export type PlaybackPolicy = ReturnType<typeof interruptionSettings> & { decision?: SpeechDecision; resumed?: () => void };

// Observe room metadata from connection setup, not just during playout. A
// subscription to other participants' audio is neither requested nor needed.
export function speakerFloor(room: Room) {
  let speakers = new Set<Participant>();
  let quietSince = -Infinity;
  let notify: (() => void) | undefined;
  const update = (next: Set<Participant>) => {
    const changed = !!speakers.size !== !!next.size;
    speakers = next;
    if (!changed) return;
    if (!speakers.size) quietSince = Date.now();
    notify?.();
  };
  const changed = (list: Participant[]) => update(new Set(list.filter(p =>
    p !== room.localParticipant && (!p.identity || p.identity !== room.localParticipant?.identity))));
  const left = (p: Participant) => update(new Set([...speakers].filter(who => who !== p)));
  room.on("activeSpeakersChanged", changed);
  room.on("participantDisconnected", left);
  room.once("disconnected", () => {
    room.off("activeSpeakersChanged", changed);
    room.off("participantDisconnected", left);
  });
  return {
    watch(policy: PlaybackPolicy, interrupt: () => void) {
      const { decision, mode, quietMs, timeoutMs } = policy;
      let wake: (() => void) | undefined;
      let started = false, discarded = false;
      let pausedAt: number | undefined;
      const delay = () => speakers.size || decision?.finishing || decision?.pending ? Infinity : quietSince + quietMs - Date.now();
      const change = () => {
        if (mode === "ignore") return;
        if (decision?.superseded || (started && mode === "cancel" && speakers.size)) discarded = true;
        if (discarded || delay() > 0) {
          pausedAt ??= Date.now();
          if (started) interrupt();
        }
        wake?.();
      };
      notify = change;
      if (decision) decision.changed = change;
      return {
        blocked() { return mode !== "ignore" && (pausedAt !== undefined || discarded || decision?.superseded || delay() > 0); },
        start() { started = true; },
        async ready(signal: AbortSignal) {
          while (true) {
            signal.throwIfAborted();
            if (mode === "ignore") return true;
            if (discarded || decision?.superseded) return false;
            const remaining = pausedAt === undefined ? timeoutMs : pausedAt + timeoutMs - Date.now();
            if (remaining <= 0) return false;
            const wait = delay();
            if (wait <= 0) {
              pausedAt = undefined;
              policy.resumed?.();
              return true;
            }
            pausedAt ??= Date.now();
            await new Promise<void>(resolve => {
              const done = () => {
                clearTimeout(timer);
                signal.removeEventListener("abort", done);
                wake = undefined;
                resolve();
              };
              const timer = setTimeout(done, Math.min(wait, remaining));
              wake = done;
              signal.addEventListener("abort", done, { once: true });
            });
          }
        },
        close() {
          if (notify === change) notify = undefined;
          if (decision) decision.changed = undefined;
          wake?.();
        },
      };
    },
  };
}
