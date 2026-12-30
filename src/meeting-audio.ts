import { failureReason } from "./failure.ts";
import { VoiceTranscriptionBusy } from "./inbound-voice.ts";
import type { MeetingIssue } from "./meeting-issues.ts";
import type { TranscriptStartRequest } from "./meeting-types.ts";
import { resolveMeetingMember } from "./meeting-occupancy.ts";
import type { IsHuman } from "./share-audience.ts";
import type { Media } from "./share-call.ts";
import { voiceUserId, type Clip } from "./live-voice.ts";
import { untilAborted } from "./abortable-wait.ts";

type Person = { identity: string; lifetime: AbortController; finish?: () => void };
// Only confirmed gaps warrant a room-wide warning. The same microphone
// callback can mean either a track failure or a normal departure, and STT
// can legitimately have nothing to say about a clip.
export type ReportGap = (issue: MeetingIssue | "track-ended" | "no-speech") => void;
type Submit = (userId: string, clip: Clip, name?: string) => void;

// This roster is independent of conversation grants. A Fluxer member lookup
// verifies each new connection before any of its audio can reach the meeting.
export function watchMeeting(room: Media, bot: string, isHuman: IsHuman, signal: AbortSignal,
  submit: Submit, warn: ReportGap, joined?: () => void) {
  const listen = room.listen;
  if (!listen) throw new Error("Meeting audio unavailable");
  signal.throwIfAborted();
  const people = new Map<string, Person>();
  const remove = (id: string, person: Person) => {
    people.delete(id);
    if (!signal.aborted) person.finish?.();
    person.lifetime.abort();
  };
  let previous: Set<string> | undefined;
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
      const failed = (reason: "track-ended" | "participant" | "microphones" | "microphone") => {
        if (active.aborted) return;
        lifetime.abort();
        person.finish = undefined;
        warn(reason);
      };
      const arrived = previous && !previous.has(id);
      // Bind the display name to this verified connection, not a mutable room-wide lookup.
      let name: string | undefined;
      void resolveMeetingMember((user, signal) => isHuman(user, signal, value => { name = value; }),
        id, active).then(human => {
        if (active.aborted || signal.aborted || human === false) return;
        if (human && arrived) joined?.();
        if (human !== true) return failed("participant");
        if ([...people.values()].filter(p => p.finish).length >= 20) return failed("microphones");
        const finish = listen(id, active, clip => {
          if (!active.aborted && !signal.aborted) submit(id, clip, name);
        }, () => failed("track-ended"), { meeting: true });
        if (!active.aborted) person.finish = finish ?? (() => {});
      }, () => failed("participant")).catch(() => failed("microphone"));
    }
    previous = new Set(roster.keys());
  });
  const close = () => {
    signal.removeEventListener("abort", close);
    unwatch();
    for (const [id, person] of people) remove(id, person);
  };
  signal.addEventListener("abort", close, { once: true });
  return close;
}

type Job = { userId: string; clip: Clip; name?: string; finished?: boolean; text?: string };
type Transcribe = (slot: number, clip: Clip, signal: AbortSignal) => Promise<string | { missing: MeetingIssue } | undefined>;

// The bounded queue includes work awaiting ordered delivery, not just STT.
// A slow request must never tie up the other workers or discard their results.
export function meetingQueue(request: TranscriptStartRequest, transcribe: Transcribe, warn: ReportGap,
  posted?: (id: string, name: string | undefined, startedAt: number, text: string) => void) {
  const controller = new AbortController();
  const signal = controller.signal;
  const waiting: Job[] = [];
  const order: Job[] = [];
  const workers = new Map<number, Promise<void>>();
  let bytes = 0;
  let closed = false;
  let deliveryEnded = false;
  let writer: Promise<void> | undefined;

  async function append() {
    while (!deliveryEnded && order[0]?.finished) {
      const job = order[0];
      const { userId, clip, text } = job;
      if (text) {
        try {
          await request.onUtterance({
            sessionId: request.session.sessionId, speaker: { id: userId, label: "Fluxer " + userId },
            startedAt: new Date(clip.startedAt).toISOString(),
            endedAt: new Date(clip.startedAt + clip.durationMs).toISOString(),
            text, final: true,
          });
          if (!deliveryEnded) posted?.(userId, job.name, clip.startedAt, text);
        } catch (error) {
          const reason = failureReason(error);
          warn(reason === "timeout" ? "archive-timeout" : reason === "filesystem" ? "archive-storage" : "archive");
        }
      }
      order.shift();
      bytes -= clip.bytes.length;
    }
  }

  // At most one host write in flight. If a completion races the writer's
  // final microtask, recheck the next slot before going idle.
  function flush() {
    if (deliveryEnded || !order[0]?.finished || writer) return;
    writer = Promise.resolve().then(append).finally(() => {
      writer = undefined;
      flush();
    });
  }

  async function run(slot: number) {
    while (waiting.length && !signal.aborted) {
      const job = waiting.shift()!;
      let text: string | undefined;
      try {
        const result = await transcribe(slot, job.clip, signal);
        if (typeof result === "string") text = result;
        if (!text && !signal.aborted) warn(typeof result === "object" ? result.missing : "no-speech");
      } catch (error) {
        // The SDK exposes some providers' empty results as plain errors
        // rather than undefined. Never relay provider details to the room.
        if (!signal.aborted) {
          const empty = error instanceof Error && /transcription response missing (?:text|transcript)$/i.test(error.message);
          const reason = failureReason(error);
          if (empty) warn("no-speech");
          else if (error instanceof VoiceTranscriptionBusy) warn("busy");
          else if (reason === "timeout" || reason === "network") warn(reason);
          else warn("recognition");
        }
      }
      if (signal.aborted) break;
      job.text = text;
      job.finished = true;
      flush();
    }
    workers.delete(slot);
  }

  return {
    submit(userId: string, clip: Clip, name?: string) {
      if (closed) return;
      if (order.length >= 128 || bytes + clip.bytes.length > 64 * 1024 * 1024) return warn("backlog");
      const job = { userId, clip, name };
      bytes += clip.bytes.length;
      order.push(job);
      waiting.push(job);
      for (let slot = 0; slot < 4; slot++) {
        if (!workers.has(slot)) {
          workers.set(slot, Promise.resolve().then(() => run(slot)));
          break;
        }
      }
    },
    async stop(drain: boolean) {
      closed = true;
      if (drain) {
        try { await untilAborted(AbortSignal.timeout(10_000), () => Promise.all(workers.values())); }
        catch { /* unfinished slots are reported together below */ }
      }
      // Never accept new STT after cancellation. Skip only unfinished slots;
      // all text already returned by STT can still be appended before onStatus.
      waiting.length = 0;
      controller.abort();
      if (order.some(job => !job.finished)) {
        warn(drain ? "unfinished" : "interrupted");
        for (const job of order) job.finished = true;
      }
      flush();
      try {
        await untilAborted(AbortSignal.timeout(4000), async () => {
          while (writer) await writer;
        });
      } catch { warn("archive-timeout"); }
      deliveryEnded = true;
    },
  };
}
