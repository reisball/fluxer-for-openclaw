import type { GetReplyOptions } from "openclaw/plugin-sdk/reply-runtime";
import { channel } from "./identity.ts";
import { messageTextLimit } from "./transport.ts";
import type { Behavior } from "./behavior.ts";
import { createProgressDraft, type AdoptDraft, type ProgressSdk } from "./progress-draft.ts";
import { createStatusSummary, type ConfirmedFinalReply, type SummaryOptions } from "./status-summary.ts";

type Patch = Parameters<NonNullable<GetReplyOptions["onPatchSummary"]>>[0];
type Item = Parameters<NonNullable<GetReplyOptions["onItemEvent"]>>[0];

// The patch callback has no success bit. Join by call ID in either order,
// ranking by first successful completion rather than summary arrival.
function trackPatches(draft: ReturnType<typeof createProgressDraft>) {
  type Call = { order?: number; text?: string; excluded?: boolean };
  const calls = new Map<string, Call>();
  const row = "fluxer:last-patch";
  let sequence = 0;
  let shown = 0;
  function update(id: string, change: (call: Call) => void) {
    const call = calls.get(id) ?? {};
    calls.set(id, call);
    change(call);
    if (call.excluded) {
      if (call.order === shown) draft.enqueue(c => c.pushItemEvent({ itemId: row, hideFromChannelProgress: true }));
      return;
    }
    const { order, text } = call;
    if (!order || order <= shown || !text) return;
    shown = order;
    draft.enqueue(c => c.pushToolProgress({
      id: row, kind: "patch", label: "Last patch", text, prefix: false,
    }, { startImmediately: true }));
  }
  return {
    patch(event: Patch) {
      if (event.phase !== "end" || !event.toolCallId) return;
      const parts = [];
      for (const kind of ["modified", "added", "deleted"] as const) {
        const paths = event[kind];
        if (Array.isArray(paths) && paths.length) parts.push(new Set(paths).size + " " + kind);
      }
      if (parts.length) update(event.toolCallId, call => { call.text ??= "Last patch: " + parts.join(", "); });
    },
    item(id: string, item: Item) {
      const hidden = item.hideFromChannelProgress || item.suppressChannelProgress;
      if (!hidden && item.phase !== "end") return;
      update(id, call => {
        if (hidden || item.status !== "completed") call.excluded = true;
        else call.order ??= ++sequence;
      });
    },
  };
}

export function createStatusCard(params: SummaryOptions & {
  sdk: ProgressSdk;
  behavior?: Behavior;
  signal: AbortSignal;
}) {
  const { sdk, behavior, signal } = params;
  const mode = behavior?.streaming?.mode;
  const preview = mode === "partial" || mode === "block";
  const minimal = behavior?.fluxer?.minimal === true;
  const showActivity = !preview || sdk.resolveChannelStreamingPreviewToolProgress(behavior, true, mode);
  const showDetails = showActivity && !minimal;
  const chunking = mode === "block" ? sdk.resolveChannelDraftStreamingChunking(
    { channels: { [channel]: { streaming: behavior?.streaming } } },
    channel, undefined, { fallbackLimit: messageTextLimit },
  ) : undefined;
  const progress = {
    ...behavior?.streaming?.progress,
    ...(preview && {
      toolProgress: showActivity,
      commandText: sdk.resolveChannelStreamingPreviewCommandText({ streaming: { preview: behavior?.streaming?.preview } }),
    }),
    ...(minimal && { label: false as const, labels: [], maxLines: 1, toolProgress: false, commentary: true }),
  };
  const entry = { streaming: { mode: "progress" as const, progress } };
  const commentary = sdk.resolveChannelStreamingProgressCommentary(entry);
  const narration = showDetails && sdk.resolveChannelStreamingProgressNarration(entry, false);
  const rawCommands = sdk.resolveChannelStreamingPreviewCommandText(entry) === "raw";
  const summary = createStatusSummary(params);
  const draftOptions = { ...params, minimal, status: showDetails ? behavior?.fluxer?.status : undefined, clock: !minimal && behavior?.fluxer?.clock === true };
  let current = createProgressDraft(sdk, draftOptions, progress);
  const track = showDetails && progress.toolProgress === true && behavior?.fluxer?.patchSummary === true;
  let patches = track ? trackPatches(current) : undefined;
  let runId: string | undefined;
  let endedAt: number | undefined;
  let detached = false;
  let queued = false;
  let closed = false;
  let closing: Promise<void> | undefined;
  let narrator: { beginTurn(): void; stopTurn(): void } | undefined;
  const visibleChildren = new Set<string>();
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
    commentaryProgressEnabled: commentary,
    progressPreambleEnabled: true,
    commentaryPayloadsEnabled: true,
    shouldDeliverCommentaryPayloads: () => false,
    ...(narration && {
      narrationHideCommandText: !rawCommands,
      isProgressDraftVisible: () => active() && current.visible,
      onProgressNarratorLifecycle(lifecycle) {
        if (closed) lifecycle.stopTurn();
        else narrator = lifecycle;
      },
      onNarrationUpdate({ text }) {
        if (!active()) return;
        if (current.list) current.list.status("narration", text);
        else current.enqueue(c => c.pushNarrationProgress(text));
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
      current = createProgressDraft(sdk, { ...draftOptions, replyTo: undefined }, progress);
      patches = track ? trackPatches(current) : undefined;
      queued = true;
      runId = undefined;
      endedAt = undefined;
      hidden.clear();
      visibleChildren.clear();
      narrator?.beginTurn();
    },
    async onQueuedFollowupSettled() {
      if (!queued || closed) return;
      queued = false;
      end();
      if (!current.retained) await current.clear();
    },
    ...(showDetails && behavior?.fluxer?.delegated && {
      async onVisibleWorkSessions(sessions, creation) {
        if (!active()) return;
        const before = visibleChildren.size;
        // Creation may have no URL. Settlement can repeat the same child.
        if (creation?.createdSessionKey) visibleChildren.add(creation.createdSessionKey);
        for (const session of sessions) if (session.sessionKey) visibleChildren.add(session.sessionKey);
        if (visibleChildren.size !== before) current.setDelegated(visibleChildren.size);
      },
    }),
    ...(preview && {
      async onPartialReply(payload: { text?: string; mediaUrls?: string[] }) {
        if (!active() || !payload.text?.trim() || payload.mediaUrls?.length) return false;
        const draft = current;
        const [{ isSilentReplyText, SILENT_REPLY_TOKEN }, { isReasoningReplyPayload, isReplyPayloadTerminalContent }] =
          await Promise.all([import("openclaw/plugin-sdk/reply-runtime"), import("openclaw/plugin-sdk/reply-payload")]);
        if (!active() || current !== draft || isSilentReplyText(payload.text) ||
            SILENT_REPLY_TOKEN.startsWith(payload.text.trim().toUpperCase()) ||
            isReasoningReplyPayload(payload) || !isReplyPayloadTerminalContent(payload)) return false;
        const chunker = chunking ? new (await import("openclaw/plugin-sdk/agent-runtime")).EmbeddedBlockChunker(chunking) : undefined;
        if (!active() || current !== draft) return false;
        return draft.answer(payload.text, chunker);
      },
    }),
    onToolStart(payload) {
      // With preparedItems, raw tool starts only stage the SDK's diff stats.
      return showDetails && active() && current.enqueue(c => c.pushToolEvent(payload));
    },
    ...(track && {
      onPatchSummary(event: Patch) {
        if (active()) patches?.patch(event);
      },
    }),
    onItemEvent(item) {
      if (!active()) return false;
      const id = item.toolCallId || (item.itemId?.startsWith("tool:") ? item.itemId.slice(5) : undefined);
      const itemId = id && (item.kind === "tool" || item.hideFromChannelProgress) ? "tool:" + id : item.itemId;
      if (id && (item.hideFromChannelProgress || (item.kind === "tool" && item.suppressChannelProgress))) {
        patches?.item(id, item);
      }
      const eligible = showDetails || (showActivity && item.kind === "preamble");
      if (item.hideFromChannelProgress) {
        if (itemId) hidden.add(itemId);
        if (id && !queued) summary.observe(id, item);
        if (eligible && current.list && item.kind === "preamble" && itemId) return current.list.preamble({ itemId, kind: "preamble", hideFromChannelProgress: true });
        // The SDK routes completed preambles before its normal hide check.
        // Retract by identity only; never re-submit the hidden display text.
        return eligible && !!itemId && current.enqueue(c => item.kind === "preamble"
          ? commentary ? c.pushCommentaryProgress("", { itemId }) : c.pushPreambleHeadline("", { itemId })
          : c.pushItemEvent({ itemId, hideFromChannelProgress: true }));
      }
      if (item.suppressChannelProgress || (itemId && hidden.has(itemId))) return false;
      if (eligible && current.list && item.kind === "preamble") return current.list.preamble(item);
      if (item.kind === "tool" && id) {
        const name = queued ? item.name : summary.observe(id, item);
        if (!showDetails) return false;
        current.enqueue(c => c.pushItemEvent({ ...item, itemId, name: name ?? item.name }));
        patches?.item(id, item);
        return false;
      }
      return eligible && current.enqueue(c => c.pushItemEvent(item));
    },
    onPlanUpdate({ phase, steps, explanation, explanationFormat }) {
      if (!showDetails || behavior?.fluxer?.plan === false || !active() || (phase && phase !== "update")) return false;
      if (current.list) {
        current.list.status("plan", explanation, explanationFormat);
        return current.enqueue(c => c.pushPlanProgress(steps));
      }
      return current.enqueue(c => c.pushPlanProgress(steps, { explanation, explanationFormat }));
    },
    onApprovalEvent(payload) {
      if (!active()) return false;
      return showActivity && current.enqueue(c => c.pushApprovalEvent(rawCommands ? payload :
        { phase: payload.phase, approvalId: payload.approvalId }));
    },
    onCompactionStart() {
      return showDetails && active() && current.enqueue(c => c.pushToolProgress({
        id: "fluxer:compaction", kind: "operation-status", label: "Compacting context",
        text: "Compacting context", icon: "🧹", prefix: false,
      }, { startImmediately: true }));
    },
    onCompactionEnd() {
      return showDetails && active() && current.enqueue(c => c.pushItemEvent({
        itemId: "fluxer:compaction", hideFromChannelProgress: true,
      }));
    },
  } satisfies Partial<GetReplyOptions>;

  return {
    options,
    restartSaved(noticeSignal: AbortSignal) {
      if (preview || detached || noticeSignal.aborted || !active()) return;
      closed = true;
      detached = true;
      end();
      return current.showRestartSaved(AbortSignal.any([signal, noticeSignal]));
    },
    setModel(name: string | undefined) {
      if (minimal || closed || current.retained || endedAt !== undefined) return;
      const short = name?.split("/").at(-1)?.trim();
      current.setModel(short && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}$/.test(short) ? short : "");
    },
    async finalize(text: string, reference?: string, priorPost = false) {
      if (!preview || detached || closed || signal.aborted) return;
      return current.finalize(text, reference, signal, priorPost);
    },
    async adopt(adopt: AdoptDraft) {
      if (minimal || closed || signal.aborted || (!queued && (detached || !runId))) return false;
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
