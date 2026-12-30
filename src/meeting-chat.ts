import { untilAborted } from "./abortable-wait.ts";
import { failureReason } from "./failure.ts";
import { chatFailure, meetingIssues, type MeetingIssue } from "./meeting-issues.ts";
import { literal } from "./status-summary.ts";
import { messageTextLimit, type Transport } from "./transport.ts";
import type { VoiceCallConfig } from "./share-tool.ts";

export function meetingOptions(voice?: VoiceCallConfig) {
  const view = voice?.transcription;
  const notices = voice?.transcriptionNotices;
  return {
    live: view?.showTranscript === true,
    speaker: view?.showSpeaker !== false,
    timestamp: view?.showTimestamp !== false,
    start: notices?.start !== false,
    stop: notices?.stop !== false,
    warnings: notices?.warnings !== false,
    onJoin: notices?.onJoin === true,
  };
}

type Options = ReturnType<typeof meetingOptions>;

// Archive writes never wait on the chat API. Keep posts ordered, bounded and
// scoped to this meeting, including while a normal stop drains the last clips.
export function meetingChat(options: Options, transport: Transport, room: string,
  check: () => void, warn: (event: string) => void) {
  const end = new AbortController();
  const signal = AbortSignal.any([end.signal, transport.signal]);
  const pending: string[] = [];
  let worker: Promise<void> | undefined;
  // Keep warnings independent of the text backlog. Coalesce only while a
  // cause is pending, never suppress it for the rest of the meeting.
  const notices = new Set<MeetingIssue>();
  const deferred = new Set<MeetingIssue>();

  function retryWarnings() {
    for (const issue of deferred) notices.add(issue);
    deferred.clear();
  }

  // A chat failure is not evidence that delivery recovered. Queue a new
  // cause, but leave any failed notices (including this cause) deferred.
  function queueWarning(issue: MeetingIssue) {
    if (!options.warnings || signal.aborted || deferred.has(issue)) return;
    notices.add(issue);
    pump();
  }

  async function send(text: string, active: AbortSignal) {
    await untilAborted(active, () => transport.send(room, text, undefined,
      { signal: active, singleAttempt: true, linkPreview: false }));
  }

  async function publish() {
    while ((pending.length || notices.size) && !signal.aborted) {
      const issue = notices.values().next().value;
      const text = issue ? "⚠️ " + meetingIssues[issue] : pending.shift()!;
      try {
        check();
        await send(text, signal);
        if (!issue) retryWarnings();
      } catch (error) {
        if (signal.aborted) break;
        warn("fluxer_meeting_chat_failed reason=" + failureReason(error) + (issue ? " notice=" + issue : ""));
        // Never generate an error notice about a failed error notice.
        if (issue) deferred.add(issue);
        else queueWarning(chatFailure(error));
      } finally {
        if (issue) notices.delete(issue);
      }
    }
  }

  function enqueue(text: string) {
    if (signal.aborted) return;
    if (pending.length >= 128) {
      warn("fluxer_meeting_chat_overflow");
      queueWarning("chat-full");
      return;
    }
    pending.push(text);
    pump();
  }

  function pump() {
    worker ??= Promise.resolve().then(publish).finally(() => {
      worker = undefined;
      if ((pending.length || notices.size) && !signal.aborted) pump();
    });
  }

  function cancel() {
    end.abort();
    pending.length = 0;
    notices.clear();
    deferred.clear();
  }

  return {
    async start(ready: AbortSignal) {
      if (!options.start) return;
      check();
      try {
        await send(options.live
          ? "🔴 Transcription starting. Text is saved and shared here."
          : "🔴 Transcription starting. Text is saved.", ready);
      } catch (error) {
        const reason = failureReason(error);
        warn("fluxer_meeting_start_notice_failed reason=" + reason);
        return "Could not post the transcription start notice (" + reason + "). Capture not started.";
      }
    },
    joined() {
      if (options.onJoin) enqueue(options.live
        ? "🔴 Transcribing. Text is saved and shared here."
        : "🔴 Transcribing. Text is saved.");
    },
    posted(id: string, name: string | undefined, startedAt: number, text: string) {
      if (!options.live || signal.aborted) return;
      const speaker = options.speaker ? literal(name ?? "", 128) || "Fluxer " + id : "";
      const time = options.timestamp ? new Date(startedAt).toISOString().slice(11, 19) + " UTC" : "";
      const title = [speaker, time].filter(Boolean).join(" · ");
      const prefix = title ? "**" + title + "**\n> " : "> ";
      // Keep every continuation attributed, never split a code point or escape pair.
      let part = prefix;
      for (const [unit] of literal(text, Infinity).matchAll(/\\.|./gsu)) {
        if (part.length + unit.length > messageTextLimit) {
          enqueue(part);
          part = prefix;
        }
        part += unit;
      }
      if (part !== prefix) enqueue(part);
    },
    warning(issue: MeetingIssue) {
      // Only independent meeting events reach this entry point. They can
      // also trigger a retry in rooms with no regular transcript posts.
      retryWarnings();
      queueWarning(issue);
    },
    cancel,
    async finish(accountReady: () => boolean = () => true) {
      const deadline = AbortSignal.timeout(4000);
      try {
        await untilAborted(deadline, async () => {
          while (worker) await worker;
          // A notice-only meeting may have no further successful posts.
          if (deferred.size && !signal.aborted && !deadline.aborted) {
            retryWarnings();
            pump();
            while (worker) await worker;
          }
        });
      } catch { warn("fluxer_meeting_chat_timeout"); }
      cancel();
      // Revoking capture must block text, not the fixed end notice for
      // the original account and room. Never post via a replacement run.
      if (options.stop && !transport.signal.aborted && accountReady()) {
        try { await send("⏹️ Transcription stopped.", AbortSignal.timeout(4000)); }
        catch (error) { warn("fluxer_meeting_notice_failed reason=" + failureReason(error)); }
      }
    },
  };
}
