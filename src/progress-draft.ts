import type { ChannelProgressDraftCompositorSnapshot, ChannelStreamingProgressConfig } from "openclaw/plugin-sdk/channel-outbound";
import type { GetReplyOptions } from "openclaw/plugin-sdk/reply-runtime";
import { clipLiteral, formatElapsed, type SummaryOptions } from "./status-summary.ts";
import { withToolStatusIcons } from "./tool-status-icons.ts";
import { createStatusList, type StatusOptions } from "./status-list.ts";
import { chunkFluxerMarkdown } from "./markdown-chunks.ts";
import { messageTextLimit, SendRejectedError } from "./transport.ts";

export type ProgressSdk = typeof import("openclaw/plugin-sdk/channel-outbound");
type Compositor = ReturnType<ProgressSdk["createChannelProgressDraftCompositor"]>;
type Item = Parameters<Compositor["pushItemEvent"]>[0];
export type AdoptDraft = (draft: { push: (item: Item) => void; retire: () => void }) => boolean;

// The SDK puts activity and checklist rows in the same final block.
function separatePlan(text: string) {
  const boundary = text.lastIndexOf("\n\n");
  const start = boundary < 0 ? 0 : boundary + 2;
  const firstStep = text.slice(start).search(/^[✅▸▢](?: |…$)/mu);
  if (firstStep <= 0) return text;
  return text.slice(0, start + firstStep) + "\n" + text.slice(start + firstStep);
}

export function createProgressDraft(sdk: ProgressSdk, params: SummaryOptions & {
  clock: boolean; minimal: boolean; independentPlan: boolean; toolStatusIcons?: boolean; status?: StatusOptions;
}, progress: ChannelStreamingProgressConfig) {
  const { target, transport, replyTo, independentPlan } = params;
  const startedAt = performance.now();
  const list = params.status?.mode === "list" && !params.minimal
    ? createStatusList(sdk, params.status, progress, target, startedAt) : undefined;
  let clockTimer: ReturnType<typeof setTimeout> | undefined;
  let messageId: string | undefined;
  let lastSent = "";
  let stopped = false;
  let ended = false;
  let broken = false;
  let retained = false;
  let model = "";
  let delegation = "";
  let planTitle = "";
  let latest = "";
  let question: { label: string; waiting: boolean } | undefined;
  let answering = false;
  let backgroundBody: { prefix: string; content: string } | undefined;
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

  function activityTitle() {
    return list?.title ?? sdk.formatChannelProgressDraftText({
      entry: { streaming: { mode: "progress", progress } }, seed: target, lines: [],
    });
  }
  // Freeze only confirmed content. The compositor may already have newer
  // rows pending when the host pauses. Match its seeded title, not a literal
  // "Working" or the first paragraph (which can be activity with label off).
  function confirmedBody() {
    const prefix = lastSent.match(/^Model: [^\n]+\n(?!\n)/u)?.[0] ?? "";
    let content = lastSent.slice(prefix.length);
    if (params.clock) content = content.replace(/^(?:⏳ )?(?:\d+:)?\d\d:\d\d(?: · |\n\n)/u, "");
    const title = question?.label ?? activityTitle();
    if (title && content.startsWith(title + "\n\n")) content = content.slice(title.length + 2);
    return { prefix, content };
  }

  const hasActivity = () => !!(latest || delegation || list?.size);
  // Clock ticks use the same throttled edit path as content updates. Never
  // create a draft merely to show the time or restart a retired message.
  function scheduleClock() {
    clearTimeout(clockTimer);
    if (!params.clock || answering || ended || unavailable() || !messageId || !hasActivity()) return;
    clockTimer = setTimeout(() => {
      if (!ended && !unavailable() && messageId && hasActivity()) publish(latest);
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

  // Both layouts put the SDK checklist in its own final block. Only
  // decorate verified checklist rows, never commentary or step text.
  function renderPlan(text: string) {
    const steps = compositor.getSnapshot().plan;
    if (!steps?.length) return text;
    const boundary = text.lastIndexOf("\n\n");
    const start = boundary < 0 ? 0 : boundary + 2;
    const block = text.slice(start);
    const maxLines = block.split("\n").length;
    const maxLineChars = sdk.resolveChannelProgressDraftMaxLineChars({ streaming: { mode: "progress", progress } });
    const rows = sdk.formatPlanChecklistLines(steps, { maxLines, maxLineChars });
    // With a tight shared limit, priority activity can occupy every row.
    const checklist = rows.join("\n");
    if (block !== checklist && !block.startsWith(checklist + "\n")) {
      return planTitle ? text + "\n\n" + planTitle : text;
    }
    if (planTitle) {
      if (sdk.selectPlanChecklistSteps(steps, { maxLines }).summary) rows.shift();
      rows.unshift(planTitle);
    }
    const plan = rows.join("\n").replace(/^[▸▢]/gmu, marker => marker === "▸" ? "🔄" : "⬜");
    return text.slice(0, start) + plan + block.slice(checklist.length);
  }

  function renderBody(text: string, budget: number) {
    if (list) return list.render(withClock(question?.label ?? list.title).trimEnd(), text, budget);
    if (!question) return withClock(text);
    const title = activityTitle();
    const body = title && (text === title || text.startsWith(title + "\n")) ? text.slice(title.length).trimStart() : text;
    return withClock([question.label, body].filter(Boolean).join("\n\n"));
  }

  // Several notes can change while the native body stays the same. Only
  // submit the last layout in the burst to the SDK's throttled edit loop.
  let revision = 0;
  function publish(text: string) {
    if (answering) return;
    const version = ++revision;
    latest = text;
    void events.then(() => {
      if (answering || ended || unavailable() || revision !== version || !hasActivity()) return;
      const prefix = model ? "Model: " + model + "\n" : "";
      const budget = messageTextLimit - prefix.length;
      let body = renderBody([renderPlan(text), delegation].filter(Boolean).join("\n"), budget);
      if (independentPlan && compositor.hasPlanProgress && body.length > budget) {
        // After dropping notes, shorten individual lines rather than losing
        // the approval or current step at the end of an oversized card.
        const rows = body.split("\n");
        const limit = Math.floor((budget - rows.length + 1) / rows.length);
        body = rows.map(row => clipLiteral(row, limit)).join("\n");
      }
      draft.update(clipLiteral(prefix + body, messageTextLimit));
    }).catch(failed);
  }

  function compose(initialSnapshot?: ChannelProgressDraftCompositorSnapshot) {
    const entry = { streaming: { mode: "progress" as const, progress: list ? { ...progress, label: false as const } : progress } };
    function activityRows(text: string, lines: ChannelProgressDraftCompositorSnapshot["lines"], headline: boolean, sharedPlanSteps = 0) {
      list?.observe(text, lines, headline, sharedPlanSteps);
      return params.toolStatusIcons ? withToolStatusIcons(sdk, progress, text, lines) : text;
    }
    function formatSections(snapshot: ChannelProgressDraftCompositorSnapshot) {
      // Render a read-only snapshot with the SDK's streaming priorities. The
      // generic text formatter moves failed tool items behind newer calls.
      const hasPlan = !!snapshot.plan?.length;
      const activity = sdk.createChannelProgressDraftCompositor({
        entry, mode: "progress", active: false, seed: target,
        initialSnapshot: hasPlan ? { lines: snapshot.lines, diffStat: snapshot.diffStat } : snapshot,
      }).getText();
      if (!snapshot.plan?.length) return activityRows(activity, snapshot.lines, !!snapshot.statusHeadline?.trim());

      const heading = sdk.formatChannelProgressDraftText({
        entry: { streaming: { mode: "progress", progress: { ...progress, label: snapshot.label ?? false } } },
        seed: target, lines: [], narration: snapshot.statusHeadline, narrationFormat: snapshot.statusHeadlineFormat,
      });
      const plan = sdk.formatPlanChecklistLines(snapshot.plan, {
        maxLines: sdk.resolveChannelProgressDraftMaxLines(entry),
        maxLineChars: sdk.resolveChannelProgressDraftMaxLineChars(entry),
      });
      list?.observe([heading, activity].filter(Boolean).join("\n\n"), snapshot.lines, !!heading);
      const tools = params.toolStatusIcons ? withToolStatusIcons(sdk, progress, activity, snapshot.lines) : activity;
      return [heading, tools, plan.join("\n")].filter(Boolean).join("\n\n");
    }

    return sdk.createChannelProgressDraftCompositor({
      entry,
      rendersRollingLinesNatively: independentPlan,
      updateOnLineChange: !!list || independentPlan || params.toolStatusIcons,
      ...(params.toolStatusIcons && {
        // Missing outcomes must not join an SDK run inferred to be completed.
        buildProgressEventLine: (input, options) => sdk.buildChannelProgressDraftLineForEntry(entry,
          input.event === "item" && input.itemKind === "tool" && !input.status
            ? { ...input, status: "unknown" } : input, options),
      }),
      mode: "progress", active: true, seed: target, preparedItems: true, showWorkStatus: !params.minimal,
      initialSnapshot, toolIcons: true, compactToolRuns: true,
      commentaryLinePrefix: "💬 ",
      commentaryItalics: false, reasoningGate: false,
      shouldStartNow: line => (typeof line === "object" && !!line.toolName && line.kind !== "operation-status"),
      update: (text, update) => {
        const snapshot = update?.snapshot;
        // The SDK omits rolling rows for both plans and standalone headlines
        // when the channel renders them. Keep all other layouts native.
        if (independentPlan && snapshot && (snapshot.plan?.length || snapshot.statusHeadline)) {
          publish(formatSections(snapshot));
          return;
        }
        const body = activityRows(text, update?.lines ?? [], !!snapshot?.statusHeadline?.trim(), snapshot?.plan?.length);
        publish(snapshot?.plan?.length ? separatePlan(body) : body);
      },
      deleteCurrent: clearActivity,
    });
  }

  async function clearActivity() {
    if (answering) return;
    list?.observe("", []);
    if (delegation || list?.size) return publish("");
    revision++;
    latest = "";
    await draft.clear();
    if (!unavailable()) draft.reset("discard");
  }

  let compositor = compose();
  function enqueue(work: (current: Compositor) => Promise<unknown>) {
    if (answering) return false;
    const current = compositor;
    events = events.then(async () => {
      if (answering || unavailable() || current !== compositor) return;
      await work(current);
      if (list && !current.hasStarted) list.record(current.getSnapshot().lines);
    }).catch(failed);
    // Staging a preview isn't a channel delivery receipt.
    return false;
  }
  async function refreshList() {
    if (hasActivity()) publish(latest);
    else await clearActivity();
  }
  function stop() {
    clearTimeout(clockTimer);
    stopped = true;
    list?.cancel();
    compositor.cancel();
    transport.signal.removeEventListener("abort", stop);
  }
  function clear() {
    if (!clearing) {
      stop();
      // Retry stale deletes from clearActivity without retiring a confirmed final message.
      clearing = events.then(() => finalized ? draft.cleanupPending() : draft.clear()).catch(failed);
    }
    return clearing;
  }
  transport.signal.addEventListener("abort", stop, { once: true });
  return {
    enqueue,
    // Override the heading, not the SDK activity rows. A question alone
    // must not start a card or turn an answer preview back into progress.
    waitForAnswer() {
      if (answering || ended || retained || unavailable()) return;
      const owner = { label: "⏳ Waiting for an answer", waiting: true };
      question = owner;
      if (hasActivity()) publish(latest);
      return (label: string) => {
        if (question !== owner || answering || ended || retained || unavailable()) return false;
        if (!messageId || !hasActivity()) {
          question = undefined;
          if (hasActivity()) publish(latest);
          return false;
        }
        question = { label, waiting: false };
        publish(latest);
        // A scheduled update can be superseded or fail. Only retire the
        // prompt without its own receipt after a confirmed card edit.
        return events.then(async () => {
          await draft.loop.flush();
          return !!messageId && lastSent.includes(label);
        }).catch(() => false);
      };
    },
    resumeWork() {
      if (!question || question.waiting) return;
      question = undefined;
      if (hasActivity()) publish(latest);
    },
    plan({ steps, explanation, explanationFormat, source, phase }: Parameters<NonNullable<GetReplyOptions["onPlanUpdate"]>>[0]) {
      return enqueue(async current => {
        // OpenClaw projects progress_card as an unformatted N/M complete
        // explanation. Only move that exact projection of these steps.
        const count = source === "openclaw" && phase === "update" && !explanationFormat && steps?.length
          ? `${steps.filter(s => s.status === "completed").length}/${steps.length}` : "";
        const previous = planTitle;
        planTitle = count && explanation === count + " complete" ? "📋 Plan · " + count : "";
        const note = planTitle ? undefined : explanation;
        list?.status("plan", note, explanationFormat);
        await current.pushPlanProgress(steps, list ? undefined : { explanation: note, explanationFormat });
        // A change of note or title alone need not trigger an SDK update.
        if (list || previous !== planTitle) await refreshList();
      });
    },
    async showBackgroundStatus(icon: string, label: string) {
      // Freeze progress before editing the same confirmed post. A late draft
      // write must not overwrite the notice or race with retirement.
      ended = true;
      clearTimeout(clockTimer);
      let shown = false;
      events = events.then(async () => {
        await draft.stopForClear();
        if (!messageId || retained || answering || finalized || unavailable()) return;
        backgroundBody ??= confirmedBody();
        const time = params.clock ? formatElapsed(performance.now() - startedAt) + " · " : "";
        const heading = backgroundBody.prefix + icon + " " + time + label;
        const text = clipLiteral([heading, backgroundBody.content].filter(Boolean).join("\n\n"), messageTextLimit);
        if (text !== lastSent) await transport.editText(target, messageId, text, transport.signal);
        lastSent = text;
        shown = true;
      }).catch(failed);
      await events;
      return shown;
    },
    showTerminalNotice(text: string, signal: AbortSignal) {
      stop();
      if (!messageId || broken) return Promise.resolve();
      // Serialize the last edit with both in-flight progress and dispatch cleanup.
      // Only a confirmed edit should survive the gateway's subsequent abort.
      events = events.then(async () => {
        await draft.stopForClear();
        if (signal.aborted || broken || !messageId) return;
        await transport.editText(target, messageId, text, signal);
        finalized = true;
      }).catch(() => { if (!signal.aborted) failed(); });
      return events;
    },
    list: list && {
      preamble: (item: Item) => enqueue(async () => {
        await list.preamble(item);
        await refreshList();
      }),
      status: (...args: Parameters<typeof list.status>) => enqueue(async () => {
        list.status(...args);
        await refreshList();
      }),
    },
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
        // eslint-disable-next-line preserve-caught-error -- Keep transport details out of the public error.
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
      if (hasActivity()) publish(latest);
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
