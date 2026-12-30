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
  let warned = false;

  function warning() {
    if (!options.warnings || warned || signal.aborted) return;
    warned = true;
    enqueue("⚠️ Some transcript text may be missing.");
  }

  async function send(text: string, active: AbortSignal) {
    check();
    await untilAborted(active, () => transport.send(room, text, undefined,
      { signal: active, singleAttempt: true, linkPreview: false }));
  }

  async function publish() {
    while (pending.length && !signal.aborted) {
      const text = pending.shift()!;
      try { await send(text, signal); }
      catch {
        if (signal.aborted) break;
        warn("fluxer_meeting_chat_failed");
        warning();
      }
    }
  }

  function enqueue(text: string) {
    if (signal.aborted) return;
    if (pending.length >= 128) {
      warn("fluxer_meeting_chat_overflow");
      return;
    }
    pending.push(text);
    pump();
  }

  function pump() {
    worker ??= Promise.resolve().then(publish).finally(() => {
      worker = undefined;
      if (pending.length && !signal.aborted) pump();
    });
  }

  function cancel() {
    end.abort();
    pending.length = 0;
  }

  return {
    async start(ready: AbortSignal) {
      if (options.start) await send(options.live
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
    async finish() {
      const deadline = AbortSignal.timeout(4000);
      try {
        await untilAborted(deadline, async () => { while (worker) await worker; });
      } catch { warn("fluxer_meeting_chat_timeout"); }
      cancel();
      if (options.stop && !transport.signal.aborted) {
        try { await send("⏹️ Transcription stopped.", AbortSignal.timeout(4000)); }
        catch { warn("fluxer_meeting_notice_failed"); }
      }
    },
  };
}
