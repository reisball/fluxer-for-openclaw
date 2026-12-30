import { untilAborted } from "./abortable-wait.ts";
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
  // Reserve one coalesced warning outside the text queue. On a failed
  // attempt, wait for a successful regular post before trying again.
  let gap: "none" | "pending" | "deferred" | "sent" = "none";

  function warning() {
    if (!options.warnings || gap !== "none" || signal.aborted) return;
    gap = "pending";
    pump();
  }

  async function send(text: string, active: AbortSignal) {
    await untilAborted(active, () => transport.send(room, text, undefined,
      { signal: active, singleAttempt: true, linkPreview: false }));
  }

  async function publish() {
    while ((pending.length || gap === "pending") && !signal.aborted) {
      const notice = gap === "pending";
      const text = notice ? "⚠️ Some transcript text may be missing." : pending.shift()!;
      try {
        check();
        await send(text, signal);
        if (notice) gap = "sent";
        else if (gap === "deferred") gap = "pending";
      } catch {
        if (signal.aborted) break;
        warn("fluxer_meeting_chat_failed");
        if (notice) gap = "deferred";
        else warning();
      }
    }
  }

  function enqueue(text: string) {
    if (signal.aborted) return;
    if (pending.length >= 128) {
      warn("fluxer_meeting_chat_overflow");
      warning();
      return;
    }
    pending.push(text);
    pump();
  }

  function pump() {
    worker ??= Promise.resolve().then(publish).finally(() => {
      worker = undefined;
      if ((pending.length || gap === "pending") && !signal.aborted) pump();
    });
  }

  function cancel() {
    end.abort();
    pending.length = 0;
  }

  return {
    async start(ready: AbortSignal) {
      if (!options.start) return;
      check();
      await send(options.live
        ? "🔴 Transcription starting. Text is saved and shared here."
        : "🔴 Transcription starting. Text is saved.", ready);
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
    warning, cancel,
    async finish(accountReady: () => boolean = () => true) {
      const deadline = AbortSignal.timeout(4000);
      try {
        await untilAborted(deadline, async () => { while (worker) await worker; });
      } catch { warn("fluxer_meeting_chat_timeout"); }
      cancel();
      // Revoking capture must block text, not the fixed end notice for
      // the original account and room. Never post via a replacement run.
      if (options.stop && !transport.signal.aborted && accountReady()) {
        try { await send("⏹️ Transcription stopped.", AbortSignal.timeout(4000)); }
        catch { warn("fluxer_meeting_notice_failed"); }
      }
    },
  };
}
