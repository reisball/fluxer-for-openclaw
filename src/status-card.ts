import { observeWait, type ProgressWait } from "./waiting-progress.ts";
import type { ReplyPayload } from "openclaw/plugin-sdk/reply-payload";
import type { GetReplyOptions } from "openclaw/plugin-sdk/reply-runtime";
import { channel } from "./identity.ts";
import { messageTextLimit } from "./transport.ts";
import type { Behavior } from "./behavior.ts";
import { createProgressDraft, type AdoptDraft, type ProgressSdk } from "./progress-draft.ts";
import { createStatusSummary, formatElapsed, type ConfirmedFinalReply, type SummaryOptions } from "./status-summary.ts";
import type { ApprovalActivity } from "./approval-activity.ts";

type Patch = Parameters<NonNullable<GetReplyOptions["onPatchSummary"]>>[0];
type Item = Parameters<NonNullable<GetReplyOptions["onItemEvent"]>>[0];

// A patch summary has no success bit. Join it with the prepared outcome
// in either order. Keep counts only, never paths, titles or raw summaries.
function trackPatches(draft: ReturnType<typeof createProgressDraft>) {
  type Call = { completed?: boolean; text?: string; excluded?: boolean };
  const calls = new Map<string, Call>();
  function get(id: string): Call {
    const call = calls.get(id) ?? {};
    calls.set(id, call);
    return call;
  }
  return {
    patch(event: Patch) {
      const id = event.toolCallId;
      if (event.phase !== "end" || !id) return;
      const call = get(id);
      if (call.excluded || call.text) return;
      const parts = [];
      for (const kind of ["modified", "added", "deleted"] as const) {
        const paths = event[kind];
        if (Array.isArray(paths) && paths.length) parts.push(new Set(paths).size + " " + kind);
      }
      if (!parts.length) return;
      const progressText = parts.join(", ");
      call.text = progressText;
      // When the outcome arrived first, update that same native tool row.
      if (call.completed) draft.enqueue(c => c.pushItemEvent({
        itemId: "tool:" + id, toolCallId: id, kind: "tool", name: "apply_patch",
        phase: "end", status: "completed", progressText,
      }));
    },
    exclude(id: string) { get(id).excluded = true; },
    decorate(id: string, item: Item) {
      if (item.phase !== "end" || item.name !== "apply_patch") return item;
      const call = get(id);
      if (item.status !== "completed") call.excluded = true;
      if (call.excluded) return item;
      call.completed = true;
      return call.text ? { ...item, progressText: call.text } : item;
    },
  };
}

export function createStatusCard(params: SummaryOptions & {
  sdk: ProgressSdk;
  waiting?: ProgressWait;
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
    maxLines: 5,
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
  const summary = createStatusSummary({ ...params,
    showTools: behavior?.fluxer?.summary?.showTools, showCompaction: behavior?.fluxer?.summary?.showCompaction,
  });
  let compaction: { id: string; startedAt: number } | undefined;
  let sequence = 0;
  // An explicit maxLines (even 5) remains a combined SDK limit.
  const independentPlan = mode === "progress" && showDetails && behavior?.fluxer?.plan !== false &&
    behavior?.streaming?.progress?.maxLines === undefined;
  const draftOptions = {
    ...params, minimal, independentPlan,
    toolStatusIcons: showDetails && behavior?.fluxer?.toolStatusIcons === true,
    status: showDetails ? behavior?.fluxer?.status : undefined,
    clock: !minimal && behavior?.fluxer?.clock === true,
  };
  let current = createProgressDraft(sdk, draftOptions, progress);
  const track = showDetails && progress.toolProgress === true && behavior?.fluxer?.patchSummary === true;
  let patches = track ? trackPatches(current) : undefined;
  let runId: string | undefined;
  let observer: ReturnType<typeof observeWait>;
  let endedAt: number | undefined;
  let terminalOutcome: Parameters<NonNullable<GetReplyOptions["onAgentRunTerminalOutcome"]>>[0] | undefined;
  let detached = false;
  let queued = false;
  let closed = false;
  let closing: Promise<void> | undefined;
  let narrator: { beginTurn(): void; stopTurn(): void } | undefined;
  const visibleChildren = new Set<string>();
  const hidden = new Set<string>();
  const ownsDraft = () => !closed && !signal.aborted && !current.retained && (queued || (!!runId && !detached));
  const active = () => endedAt === undefined && ownsDraft();

  function end() {
    if (endedAt !== undefined || current.retained) return;
    narrator?.stopTurn();
    endedAt = performance.now();
    current.end();
  }
  signal.addEventListener("abort", end, { once: true });

  const tracked = new Set<string>();
  const approval: ApprovalActivity = (id, remaining, outcome, elapsed = 0) => {
    if (!active() || !showActivity || queued) return;
    const label = outcome ? ({
      approved: "✅ Approved", denied: "❌ Denied", expired: "⌛ Expired", cancelled: "🚫 Cancelled",
      "not-approved": "🚫 Not approved",
    })[outcome] + " (" + formatElapsed(elapsed) + ")" : "⏳ Waiting for approval · " + formatElapsed(Math.ceil(remaining / 1000) * 1000);
    if (!tracked.has(id)) {
      tracked.add(id);
      current.enqueue(c => c.pushApprovalEvent({ phase: "resolved", approvalId: id }));
    }
    current.enqueue(c => c.pushToolProgress({
      id: "fluxer:approval:" + id, kind: "operation-status", label, text: label, icon: "🔐", prefix: false,
    }, { startImmediately: true }));
  };

  const options = {
    suppressDefaultToolProgressMessages: sdk.resolveChannelStreamingSuppressDefaultToolProgressMessages(entry),
    progressRequiresReply: true,
    // A temporary card can accompany a message-tool reply. Keep answer
    // previews subject to automatic source delivery.
    ...(mode === "progress" && { allowProgressCallbacksWhenSourceDeliverySuppressed: true }),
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
      if (!runId && !detached && mode === "progress" && !minimal && params.waiting) {
        observer = observeWait(params.waiting, start.runId, signal);
      }
      runId ??= start.runId;
    },
    onAgentRunTerminalOutcome(outcome) {
      // The source reply can retire the UI before the run itself settles.
      if (!ownsDraft() || (endedAt !== undefined && terminalOutcome !== undefined)) return;
      terminalOutcome = outcome;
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
      compaction = undefined;
      queued = true;
      runId = undefined;
      endedAt = undefined;
      hidden.clear();
      visibleChildren.clear();
      narrator?.beginTurn();
    },
    // Optional on newer hosts. Never hand a queued reply the source draft.
    ...(mode === "progress" && !minimal && {
      async adoptQueuedFollowupProgressDraft(payload: ReplyPayload, adopt: AdoptDraft) {
        if (!queued || closed || signal.aborted || payload.isError || payload.audioAsVoice ||
            payload.mediaUrl || payload.mediaUrls?.length || payload.interactive || payload.presentation ||
            payload.channelData?.askUser) return false;
        try { return await current.adopt(adopt); }
        catch { params.onError("status_card_delivery_failed"); return false; }
      },
    }),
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
        // Only Core can settle a rewrite or cancellation. Check each snapshot,
        // including queued turns, without suppressing status-only activity.
        // Hook counts cannot establish ownership, even for our own routing hook.
        const { getGlobalHookRunner } = await import("openclaw/plugin-sdk/plugin-runtime");
        const runner = getGlobalHookRunner();
        if (!active() || current !== draft || runner?.hasHooks("reply_payload_sending") ||
            runner?.hasHooks("message_sending")) return false;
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
        patches?.exclude(id);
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
        // An answer receipt is not a resume event. Only new work on this
        // run can restore the activity title, not a late tool completion.
        if (item.phase === "start") current.resumeWork();
        const name = queued ? item.name : summary.observe(id, item);
        if (!showDetails) return false;
        const prepared = { ...item, itemId, name: name ?? item.name };
        const row = patches?.decorate(id, prepared) ?? prepared;
        return current.enqueue(c => c.pushItemEvent(row));
      }
      return eligible && current.enqueue(c => c.pushItemEvent(item));
    },
    onPlanUpdate(update) {
      const { phase } = update;
      if (!showDetails || behavior?.fluxer?.plan === false || !active() || (phase && phase !== "update")) return false;
      return current.plan(update);
    },
    onApprovalEvent(payload) {
      if (!active() || (payload.approvalId && tracked.has(payload.approvalId))) return false;
      return showActivity && current.enqueue(c => c.pushApprovalEvent(rawCommands ? payload :
        { phase: payload.phase, approvalId: payload.approvalId }));
    },
    onCompactionStart() {
      if (!active() || compaction) return false;
      const id = "fluxer:compaction:" + ++sequence;
      compaction = { id, startedAt: performance.now() };
      const label = "⏳ Compacting context…";
      return showDetails && current.enqueue(c => c.pushToolProgress({
        id, kind: "operation-status", label, text: label, icon: "🧹", prefix: false,
      }, { startImmediately: true }));
    },
    onCompactionEnd(result?: { completed?: boolean }) {
      if (!active() || !compaction) return false;
      const { id, startedAt } = compaction;
      compaction = undefined;
      if (!result?.completed) {
        return showDetails && current.enqueue(c => c.pushItemEvent({ itemId: id, hideFromChannelProgress: true }));
      }
      const elapsed = performance.now() - startedAt;
      if (!queued) summary.recordCompaction(elapsed);
      const label = "✅ Compaction complete (" + formatElapsed(elapsed) + ")";
      return showDetails && current.enqueue(c => c.pushToolProgress({
        id, kind: "operation-status", label, text: label, icon: "🧹", prefix: false,
      }, { startImmediately: true }));
    },
  } satisfies Partial<GetReplyOptions>;

  return {
    options, approval,
    waitForAnswer() {
      if (mode !== "progress" || !active() || queued) return;
      const owner = current;
      const finish = owner.waitForAnswer();
      return finish && ((label: string) => active() && current === owner && finish(label));
    },
    get terminalOutcome() { return terminalOutcome; },
    get visible() { return current.visible; },
    retireProgress() {
      // Core can notify without awaiting us. Freeze this draft synchronously,
      // then let clear() serialize cleanup with any in-flight write and close().
      if (preview || queued || !ownsDraft()) return;
      end();
      observer?.dispose();
      return current.clear();
    },
    restartSaved(noticeSignal: AbortSignal) {
      if (preview || detached || noticeSignal.aborted || !active()) return;
      closed = true;
      detached = true;
      end();
      return current.showTerminalNotice("💾 Continuation saved for restart.", AbortSignal.any([signal, noticeSignal]));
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
    close(confirmedFinal?: ConfirmedFinalReply, failedWithoutReply = false, allowWait = true) {
      if (closing) return closing;
      closed = true;
      signal.removeEventListener("abort", end);
      if (endedAt === undefined) narrator?.stopTurn();
      closing = (async () => {
        if (allowWait && observer && !current.retained && !detached && !confirmedFinal &&
            !failedWithoutReply && terminalOutcome !== "failed" && await observer.keep(current)) return;
        observer?.dispose();
        if (current.retained) return;
        if (failedWithoutReply && !confirmedFinal && !preview && !detached && runId && !signal.aborted && current.visible) {
          await current.showTerminalNotice("❌ Run failed.", signal);
        }
        await current.clear();
        if (!detached && runId && confirmedFinal && !signal.aborted) {
          await summary.send(confirmedFinal, endedAt ?? performance.now());
        }
      })();
      return closing;
    },
  };
}
