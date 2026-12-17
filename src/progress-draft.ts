import type { ChannelProgressDraftCompositorSnapshot, ChannelStreamingProgressConfig } from "openclaw/plugin-sdk/channel-outbound";
import { clipLiteral, formatElapsed, type SummaryOptions } from "./status-summary.ts";
import { chunkFluxerMarkdown } from "./markdown-chunks.ts";
import { messageTextLimit, SendRejectedError } from "./transport.ts";

export type ProgressSdk = typeof import("openclaw/plugin-sdk/channel-outbound");
type Compositor = ReturnType<ProgressSdk["createChannelProgressDraftCompositor"]>;
type Item = Parameters<Compositor["pushItemEvent"]>[0];
export type AdoptDraft = (draft: { push: (item: Item) => void; retire: () => void }) => boolean;

export function createProgressDraft(sdk: ProgressSdk, params: SummaryOptions & { clock: boolean; minimal: boolean }, progress: ChannelStreamingProgressConfig) {
  const { target, transport, replyTo } = params;
  const startedAt = performance.now();
  let clockTimer: ReturnType<typeof setTimeout> | undefined;
  let messageId: string | undefined;
  let lastSent = "";
  let stopped = false;
  let ended = false;
  let broken = false;
  let retained = false;
  let model = "";
  let delegation = "";
  let latest = "";
  let answering = false;
  let unconfirmedAnswer: string | undefined;
  let finalized = false;
  let events = Promise.resolve();
  let clearing: Promise<void> | undefined;
  const unavailable = () => stopped || broken || transport.signal.aborted;
  function failed() {
    if (!broken && !transport.signal.aborted) params.onError("status_card_delivery_failed");
    clearTimeout(clockTimer);
    broken = true;
  }

  // Keep the SDK label (including a custom emoji) and the body intact.
  function withClock(text: string) {
    if (!params.clock) return text;
    const time = formatElapsed(performance.now() - startedAt);
    const icon = progress.label || progress.labels?.length ? "" : "⏳ ";
    if (progress.label === false) return icon + time + "\n\n" + text;
    return icon + time + " · " + text;
  }

  // Clock ticks use the same throttled edit path as content updates. Never
  // create a draft merely to show the time or restart a retired message.
  function scheduleClock() {
    clearTimeout(clockTimer);
    if (!params.clock || answering || ended || unavailable() || !messageId || (!latest && !delegation)) return;
    clockTimer = setTimeout(() => {
      if (!ended && !unavailable() && messageId && (latest || delegation)) publish(latest);
    }, 10_000);
    clockTimer.unref?.();
  }

  const draft = sdk.createFinalizableDraftLifecycle<string>({
    state: { stopped: false, final: false },
    throttleMs: 1250,
    coalesceInFlight: true,
    readMessageId: () => messageId,
    clearMessageId: () => { clearTimeout(clockTimer); messageId = undefined; lastSent = ""; },
    isValidMessageId: (id): id is string => typeof id === "string" && !!id,
    async sendOrEditStreamMessage(text) {
      if (ended || unavailable() || text === lastSent) return;
      // Capture the content type before awaiting a POST: an activity
      // request can still be in flight when the first answer arrives.
      const writingAnswer = answering;
      try {
        if (messageId) {
          await transport.editText(target, messageId, text);
          lastSent = text;
        } else {
          await draft.createMessage(
            () => transport.send(target, text, replyTo, { silent: true, singleAttempt: true, signal: AbortSignal.timeout(3000) }),
            id => {
              if (!id) throw new Error("Unconfirmed progress draft");
              messageId = id;
              lastSent = text;
              return true;
            },
          );
        }
        scheduleClock();
      } catch (error) {
        // A lost receipt for an activity-only POST cannot duplicate an answer.
        if (writingAnswer && !(error instanceof SendRejectedError)) unconfirmedAnswer = text;
        failed();
      }
    },
    async deleteMessage(id) { if (!transport.signal.aborted) await transport.deleteMessage(target, id); },
    warnPrefix: "Fluxer progress",
    warn: () => { if (!transport.signal.aborted) params.onError("status_card_delete_failed"); },
  });

  // One burst of SDK events can replace or withdraw a row before the first POST.
  // Let the SDK stream loop own subsequent throttling and in-flight writes.
  function publish(text: string) {
    if (answering) return;
    latest = text;
    void events.then(() => {
      if (answering || ended || unavailable() || latest !== text || (!text && !delegation)) return;
      const body = withClock([text, delegation].filter(Boolean).join("\n"));
      draft.update(clipLiteral(model ? "Model: " + model + "\n" + body : body, messageTextLimit));
    }).catch(failed);
  }

  function compose(initialSnapshot?: ChannelProgressDraftCompositorSnapshot) {
    return sdk.createChannelProgressDraftCompositor({
      entry: { streaming: { mode: "progress", progress } },
      mode: "progress", active: true, seed: target, preparedItems: true, showWorkStatus: !params.minimal,
      initialSnapshot, toolIcons: true, compactToolRuns: true,
      commentaryLinePrefix: "💬 ",
      commentaryItalics: false, reasoningGate: false,
      shouldStartNow: line => (typeof line === "object" && !!line.toolName && line.kind !== "operation-status"),
      update: text => publish(text),
      async deleteCurrent() {
        if (answering) return;
        if (delegation) return publish("");
        latest = "";
        await draft.clear();
        if (!unavailable()) draft.reset("discard");
      },
    });
  }

  let compositor = compose();
  function enqueue(work: (current: Compositor) => Promise<unknown>) {
    if (answering) return false;
    const current = compositor;
    events = events.then(async () => {
      if (!answering && !unavailable() && current === compositor) await work(current);
    }).catch(failed);
    // Staging a preview isn't a channel delivery receipt.
    return false;
  }
  function stop() {
    clearTimeout(clockTimer);
    stopped = true;
    compositor.cancel();
    transport.signal.removeEventListener("abort", stop);
  }
  function clear() {
    if (finalized) return Promise.resolve();
    if (!clearing) {
      stop();
      clearing = events.then(() => draft.clear()).catch(failed);
    }
    return clearing;
  }
  transport.signal.addEventListener("abort", stop, { once: true });
  return {
    enqueue,
    // Partial callbacks carry snapshots, not deltas. Keep the existing SDK
    // stream loop and receipt, but permanently retire the status renderer.
    async answer(text: string, chunker?: import("openclaw/plugin-sdk/agent-runtime").EmbeddedBlockChunker) {
      if (ended || unavailable() || retained) return false;
      let first = chunkFluxerMarkdown(text)[0];
      // Recompute from the bounded first message: snapshots can revise a
      // previous prefix. Preserve original separators rather than joining
      // the SDK's independently formatted chunks.
      if (first && chunker) {
        chunker.append(first);
        chunker.drain({ force: false, emit() {} });
        first = first.slice(0, chunker.consumedLength).trimEnd();
      }
      if (!first) return false;
      answering = true;
      clearTimeout(clockTimer);
      latest = "";
      compositor.cancel();
      await events;
      if (ended || unavailable() || retained) return false;
      draft.update(first);
      // Only a finalized message survives close and counts as delivered.
      return false;
    },
    async finalize(text: string, reference: string | undefined, signal: AbortSignal, priorPost: boolean) {
      if (stopped || retained || finalized) return;
      stop();
      await events;
      await draft.stopForClear();
      signal.throwIfAborted();
      const id = messageId;
      // Only a matching snapshot could duplicate this final chunk. A stale
      // fragment must never prevent delivery of the complete answer.
      if (!id && unconfirmedAnswer === text) throw new Error("fluxer_preview_create_unconfirmed");
      // Editing an earlier preview after another post would reverse delivery order.
      if (priorPost || !id || broken || reference !== replyTo) {
        await clear();
        if (messageId && (lastSent === text || unconfirmedAnswer === text)) throw new Error("fluxer_preview_cleanup_unconfirmed");
        return;
      }
      try {
        if (text !== lastSent) await transport.editText(target, id, text);
      } catch (error) {
        // An unconfirmed PATCH may have landed. Never duplicate a final
        // answer unless the old message was confirmed deleted first.
        failed();
        await clear();
        if (messageId && !(error instanceof SendRejectedError)) throw new Error("fluxer_preview_final_unconfirmed");
        return;
      }
      finalized = true;
      return id;
    },
    get retained() { return retained; },
    get visible() { return !!messageId && !unavailable(); },
    setDelegated(count: number) {
      delegation = "👥 " + count + (count === 1 ? " subtask started" : " subtasks started");
      publish(latest);
    },
    setModel(label: string) {
      model = label;
      if (latest) publish(latest);
    },
    end() {
      clearTimeout(clockTimer);
      ended = true;
      compositor.markFinalReplyStarted();
      draft.loop.resetPending();
    },
    async adopt(adopt: AdoptDraft) {
      if (answering || retained || unavailable()) return false;
      await events;
      await draft.loop.waitForInFlight();
      if (!messageId || !lastSent || unavailable()) return false;
      // Core may offer this capability on a waiting final. Only transfer a
      // confirmed Fluxer message. The normal dispatch must then leave it alone.
      const next = compose(compositor.getSnapshot());
      // Adoption can synchronously publish the first child. Buffer it until
      // the owner accepts and the old compositor has been detached.
      const buffered: Item[] = [];
      let retired = false;
      const push = (item: Item) => {
        if (retired) return;
        if (!retained) buffered.push(item);
        else enqueue(async c => {
          if (!c.hasStarted) await c.start();
          await c.pushItemEvent(item);
        });
      };
      try {
        retained = adopt({
          push,
          retire() {
            retired = true;
            if (retained) void clear();
          },
        });
      } finally {
        if (!retained) {
          retired = true;
          next.cancel();
        }
      }
      if (!retained) return false;
      ended = false;
      compositor.cancel();
      compositor = next;
      if (retired) void clear();
      else {
        scheduleClock();
        buffered.forEach(push);
      }
      return true;
    },
    clear,
  };
}
