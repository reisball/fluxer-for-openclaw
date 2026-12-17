import type { GetReplyOptions } from "openclaw/plugin-sdk/reply-runtime";
import type { Behavior } from "./behavior.ts";
import { createProgressDraft, type AdoptDraft, type ProgressSdk } from "./progress-draft.ts";
import { createStatusSummary, type ConfirmedFinalReply, type SummaryOptions } from "./status-summary.ts";

export function createStatusCard(params: SummaryOptions & {
  sdk: ProgressSdk;
  behavior?: Behavior;
  toolRowLimit: number;
  signal: AbortSignal;
}) {
  const { sdk, behavior, signal } = params;
  const partial = behavior?.streaming?.mode === "partial";
  const legacy = !partial && behavior?.streaming?.mode !== "progress";
  const showActivity = !partial || sdk.resolveChannelStreamingPreviewToolProgress(behavior, true, "partial");
  const progress = {
    ...(legacy && { toolProgress: true, maxLines: params.toolRowLimit }),
    ...(behavior?.statusCardMaxToolRows !== undefined && { maxLines: behavior.statusCardMaxToolRows }),
    ...(behavior?.statusCardCommentary !== undefined && { commentary: behavior.statusCardCommentary }),
    ...behavior?.streaming?.progress,
    ...(partial && { toolProgress: showActivity }),
  };
  const entry = { streaming: { mode: "progress" as const, progress } };
  const commentary = sdk.resolveChannelStreamingProgressCommentary(entry);
  const narration = showActivity && sdk.resolveChannelStreamingProgressNarration(entry, false);
  const rawCommands = sdk.resolveChannelStreamingPreviewCommandText(entry) === "raw";
  const summary = createStatusSummary(params);
  const draftOptions = { ...params, clock: behavior?.statusCardClock ?? legacy };
  let current = createProgressDraft(sdk, draftOptions, progress, legacy);
  let runId: string | undefined;
  let endedAt: number | undefined;
  let detached = false;
  let queued = false;
  let closed = false;
  let closing: Promise<void> | undefined;
  let narrator: { beginTurn(): void; stopTurn(): void } | undefined;
  const hidden = new Set<string>();
  const active = () => !closed && !signal.aborted && !current.retained && endedAt === undefined &&
    (queued || (!!runId && !detached));

  function end() {
    if (endedAt !== undefined || current.retained) return;
    narrator?.stopTurn();
    endedAt = performance.now();
    current.end();
  }
  signal.addEventListener("abort", end, { once: true });

  const options = {
    suppressDefaultToolProgressMessages: sdk.resolveChannelStreamingSuppressDefaultToolProgressMessages(entry),
    progressRequiresReply: true,
    preserveProgressCallbackStartOrder: true,
    allowToolLifecycleWhenProgressHidden: true,
    ...((!legacy || commentary) && {
      commentaryProgressEnabled: commentary,
      progressPreambleEnabled: true,
      commentaryPayloadsEnabled: true,
      shouldDeliverCommentaryPayloads: () => false,
    }),
    ...(narration && {
      narrationHideCommandText: !rawCommands,
      isProgressDraftVisible: () => active() && current.visible,
      onProgressNarratorLifecycle(lifecycle) {
        if (closed) lifecycle.stopTurn();
        else narrator = lifecycle;
      },
      onNarrationUpdate({ text }) {
        if (active()) current.enqueue(c => c.pushNarrationProgress(text));
      },
    }),
    onPreparedAgentRunStart(start) {
      if (closed) return;
      if (runId && start.runId !== runId) {
        detached = true;
        end();
      }
      runId ??= start.runId;
    },
    onAgentRunTerminalOutcome(outcome) {
      if (!active()) return;
      if (outcome === "aborted") detached = true;
      end();
    },
    async onQueuedFollowupAdmitted() {
      if (closed || signal.aborted) return;
      // The SDK supplies no inbound message ID here. Never link the next
      // draft or its summary to the original message or reuse its receipt.
      detached = true;
      end();
      if (!current.retained) await current.clear();
      if (closed || signal.aborted) return;
      current = createProgressDraft(sdk, { ...draftOptions, replyTo: undefined }, progress, legacy);
      queued = true;
      runId = undefined;
      endedAt = undefined;
      hidden.clear();
      narrator?.beginTurn();
    },
    async onQueuedFollowupSettled() {
      if (!queued || closed) return;
      queued = false;
      end();
      if (!current.retained) await current.clear();
    },
    ...(partial && {
      async onPartialReply(payload: { text?: string; mediaUrls?: string[] }) {
        if (!active() || !payload.text?.trim() || payload.mediaUrls?.length) return false;
        const draft = current;
        const [{ isSilentReplyText, SILENT_REPLY_TOKEN }, { isReasoningReplyPayload, isReplyPayloadTerminalContent }] =
          await Promise.all([import("openclaw/plugin-sdk/reply-runtime"), import("openclaw/plugin-sdk/reply-payload")]);
        if (!active() || current !== draft || isSilentReplyText(payload.text) ||
            SILENT_REPLY_TOKEN.startsWith(payload.text.trim().toUpperCase()) ||
            isReasoningReplyPayload(payload) || !isReplyPayloadTerminalContent(payload)) return false;
        return draft.answer(payload.text);
      },
    }),
    onToolStart(payload) {
      // With preparedItems, raw tool starts only stage the SDK's diff stats.
      return showActivity && active() && current.enqueue(c => c.pushToolEvent(payload));
    },
    onItemEvent(item) {
      if (!active()) return false;
      const id = item.toolCallId || (item.itemId?.startsWith("tool:") ? item.itemId.slice(5) : undefined);
      const itemId = id && (item.kind === "tool" || item.hideFromChannelProgress) ? "tool:" + id : item.itemId;
      if (item.hideFromChannelProgress) {
        if (itemId) hidden.add(itemId);
        if (id && !queued) summary.observe(id, item);
        return showActivity && current.enqueue(c => c.pushItemEvent({ ...item, itemId }));
      }
      if (item.suppressChannelProgress || (itemId && hidden.has(itemId))) return false;
      if (item.kind === "preamble" && legacy && !commentary) return false;
      if (item.kind === "tool" && id) {
        const name = queued ? item.name : summary.observe(id, item);
        if (!showActivity) return false;
        if (!queued && !name && legacy) return false;
        if (legacy && !rawCommands) {
          // Existing plain/icons installations only requested tool names.
          const detail = params.mode === "detailed" && item.phase === "update" ? item.progressText : undefined;
          return current.enqueue(c => c.pushItemEvent({ kind: "tool", name, itemId, toolCallId: id,
            phase: item.phase, status: item.status, meta: detail }));
        }
        return current.enqueue(c => c.pushItemEvent({ ...item, itemId, name: name ?? item.name }));
      }
      return showActivity && current.enqueue(c => c.pushItemEvent(item));
    },
    onPlanUpdate({ phase, steps, explanation, explanationFormat }) {
      if (!showActivity || !active() || (phase && phase !== "update")) return false;
      return current.enqueue(c => c.pushPlanProgress(steps, { explanation, explanationFormat }));
    },
    onApprovalEvent(payload) {
      if (!active()) return false;
      return showActivity && current.enqueue(c => c.pushApprovalEvent(rawCommands ? payload :
        { phase: payload.phase, approvalId: payload.approvalId }));
    },
    onCompactionStart() {
      return showActivity && active() && current.enqueue(c => c.pushToolProgress({
        id: "fluxer:compaction", kind: "operation-status", label: "Compacting context",
        text: "Compacting context", icon: params.mode === "plain" ? undefined : "🧹", prefix: false,
      }, { startImmediately: true }));
    },
    onCompactionEnd() {
      return showActivity && active() && current.enqueue(c => c.pushItemEvent({
        itemId: "fluxer:compaction", hideFromChannelProgress: true,
      }));
    },
  } satisfies Partial<GetReplyOptions>;

  return {
    options,
    setModel(name: string | undefined) {
      if (closed || current.retained || endedAt !== undefined) return;
      const short = name?.split("/").at(-1)?.trim();
      current.setModel(short && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}$/.test(short) ? short : "");
    },
    async finalize(text: string, reference?: string, priorPost = false) {
      if (!partial || detached || closed || signal.aborted) return;
      return current.finalize(text, reference, signal, priorPost);
    },
    async adopt(adopt: AdoptDraft) {
      if (closed || signal.aborted || (!queued && (detached || !runId))) return false;
      try {
        return await current.adopt(adopt);
      } catch {
        params.onError("status_card_delivery_failed");
        return false;
      }
    },
    close(confirmedFinal?: ConfirmedFinalReply) {
      if (closing) return closing;
      closed = true;
      signal.removeEventListener("abort", end);
      if (endedAt === undefined) narrator?.stopTurn();
      closing = (async () => {
        if (current.retained) return;
        await current.clear();
        if (!detached && runId && confirmedFinal && !signal.aborted) {
          await summary.send(confirmedFinal, endedAt ?? performance.now());
        }
      })();
      return closing;
    },
  };
}
