import type { TranscriptStartRequest } from "./meeting-types.ts";
import { resolveMeetingMember } from "./meeting-occupancy.ts";
import type { IsHuman } from "./share-audience.ts";
import type { Media } from "./share-call.ts";
import { voiceUserId, type Clip } from "./live-voice.ts";
import { untilAborted } from "./abortable-wait.ts";

type Person = { identity: string; lifetime: AbortController; finish?: () => void };
type Submit = (userId: string, clip: Clip) => void;

// This roster is independent of conversation grants. A Fluxer member lookup
// verifies each new connection before any of its audio can reach the meeting.
export function watchMeeting(room: Media, bot: string, isHuman: IsHuman, signal: AbortSignal,
  submit: Submit, warn: () => void) {
  const listen = room.listen;
  if (!listen) throw new Error("Meeting audio unavailable");
  signal.throwIfAborted();
  const people = new Map<string, Person>();
  const remove = (id: string, person: Person) => {
    people.delete(id);
    if (!signal.aborted) person.finish?.();
    person.lifetime.abort();
  };
  const unwatch = room.watchParticipants(identities => {
    if (signal.aborted) return;
    const roster = new Map<string, string | undefined>();
    for (const identity of identities) {
      const id = voiceUserId(identity);
      if (id && id !== bot) roster.set(id, roster.has(id) ? undefined : identity);
    }
    for (const [id, person] of people) {
      if (roster.get(id) !== person.identity) remove(id, person);
    }
    for (const [id, identity] of roster) {
      if (!identity || people.has(id)) continue;
      const lifetime = new AbortController();
      const person: Person = { identity, lifetime };
      people.set(id, person);
      const active = lifetime.signal;
      const failed = () => {
        if (active.aborted) return;
        lifetime.abort();
        person.finish = undefined;
        warn();
      };
      void resolveMeetingMember(isHuman, id, active).then(human => {
        if (active.aborted || signal.aborted || human === false) return;
        if (human !== true || [...people.values()].filter(p => p.finish).length >= 20) return failed();
        const finish = listen(id, active, clip => {
          if (!active.aborted && !signal.aborted) submit(id, clip);
        }, failed, { meeting: true });
        if (!active.aborted) person.finish = finish ?? (() => {});
      }).catch(failed);
    }
  });
  const close = () => {
    signal.removeEventListener("abort", close);
    unwatch();
    for (const [id, person] of people) remove(id, person);
  };
  signal.addEventListener("abort", close, { once: true });
  return close;
}

type Job = { userId: string; clip: Clip };
type Transcribe = (slot: number, clip: Clip, signal: AbortSignal) => Promise<string | undefined>;

// Bound both tiny bursts and long overlapping speech. Each worker uses a
// separate STT slot so voice notes and live agent speech cannot be displaced.
export function meetingQueue(request: TranscriptStartRequest, transcribe: Transcribe, warn: () => void) {
  const controller = new AbortController();
  const signal = controller.signal;
  const waiting: Job[] = [];
  const workers = new Map<number, Promise<void>>();
  let bytes = 0;
  let closed = false;
  let delivered = Promise.resolve();

  async function run(slot: number) {
    while (waiting.length && !signal.aborted) {
      const { userId, clip } = waiting.shift()!;
      // Reserve the append position before parallel STT. A failed or slow
      // request must not let a later clip overtake its predecessor.
      const prior = delivered;
      const turn = Promise.withResolvers<void>();
      delivered = turn.promise;
      try {
        const text = await transcribe(slot, clip, signal);
        await prior;
        if (!signal.aborted && text) {
          await request.onUtterance({
            sessionId: request.session.sessionId, speaker: { id: userId, label: "Fluxer " + userId },
            startedAt: new Date(clip.startedAt).toISOString(),
            endedAt: new Date(clip.startedAt + clip.durationMs).toISOString(),
            text, final: true,
          });
        } else if (!signal.aborted) warn();
      } catch {
        if (!signal.aborted) warn();
      } finally {
        await prior;
        turn.resolve();
        bytes -= clip.bytes.length;
      }
    }
    workers.delete(slot);
  }
  return {
    submit(userId: string, clip: Clip) {
      if (closed) return;
      if (waiting.length + workers.size >= 128 || bytes + clip.bytes.length > 64 * 1024 * 1024) return warn();
      bytes += clip.bytes.length;
      waiting.push({ userId, clip });
      for (let slot = 0; slot < 4; slot++) {
        if (!workers.has(slot)) {
          workers.set(slot, run(slot));
          break;
        }
      }
    },
    async stop(drain: boolean) {
      closed = true;
      if (drain) {
        try {
          await untilAborted(AbortSignal.timeout(10_000), () => Promise.all(workers.values()));
        } catch { warn(); }
      }
      waiting.length = 0;
      controller.abort();
    },
  };
}
