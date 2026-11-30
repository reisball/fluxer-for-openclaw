import type { GetReplyOptions } from "openclaw/plugin-sdk/reply-runtime";
import { messageTextLimit, type Transport } from "./transport.ts";

export const statusCardModes = ["off", "plain", "icons", "detailed"] as const;
export const statusCardSummaryPlacements = ["reply", "append"] as const;
export const statusCardToolRows = { default: 5, minimum: 1, maximum: 12 } as const;
type StatusCardMode = typeof statusCardModes[number];
type Item = Parameters<NonNullable<GetReplyOptions["onItemEvent"]>>[0];
type ToolStatus = "Running" | "Succeeded" | "Failed" | "Blocked" | "Skipped" | "Cancelled" | "Unknown";
export type ConfirmedFinalReply = { id: string; text?: string };
export type StatusToolPresentation = { label: string; icon?: string };
type ToolRow = StatusToolPresentation & { detail?: string; status: ToolStatus; order: number };

const toolIcons: Record<ToolStatus, string> = {
  Running: "⏳", Succeeded: "✅", Failed: "❌", Blocked: "⏸️", Skipped: "⏭️", Cancelled: "⏹️", Unknown: "❔",
};
const minEditIntervalMs = 1_250;
const clockRefreshMs = 10_000;
const cardTextLimit = 1_900;

function literal(text: string, limit: number) {
  const clean = text.replace(/[\r\n\t\u2028\u2029]/g, " ").replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
  const escaped = clean.replace(/[\\`*_~|<>\[\]]/g, "\\$&");
  return clipLiteral(escaped, limit);
}

function clipLiteral(escaped: string, limit: number) {
  if (escaped.length <= limit) return escaped;
  // Budget escaped text without cutting a code point or a Markdown escape pair.
  let clipped = "";
  for (const [part] of escaped.matchAll(/\\.|./gu)) {
    if (clipped.length + part.length >= limit) break;
    clipped += part;
  }
  return clipped + "…";
}

function formatElapsed(ms: number) {
  const seconds = Math.floor(ms / 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  return (hours ? hours + ":" : "") + pad(Math.floor(seconds / 60) % 60) + ":" + pad(seconds % 60);
}

function readToolStatus(item: Item): ToolStatus | undefined {
  switch (item.status) {
    case "running": return item.phase !== "end" ? "Running" : "Unknown";
    case "completed": return "Succeeded";
    case "failed": return "Failed";
    case "blocked": return "Blocked";
    case "skipped": return "Skipped";
    case "cancelled": return "Cancelled";
    default: return item.phase === "end" ? "Unknown" : undefined;
  }
}

export function createStatusCard(params: {
  mode: Exclude<StatusCardMode, "off">;
  summary: boolean;
  summaryPlacement?: typeof statusCardSummaryPlacements[number];
  recap: boolean;
  toolRowLimit?: number;
  transport: Pick<Transport, "send" | "editText" | "deleteMessage" | "signal">;
  target: string;
  replyTo: string;
  toolPresentation: (name: string) => StatusToolPresentation | undefined;
  onError: (event: "status_card_delivery_failed" | "status_card_delete_failed" | "status_card_recap_failed" | "status_card_summary_edit_failed") => void;
}) {
  const { mode, summary, recap, transport, target, replyTo, toolRowLimit = statusCardToolRows.default } = params;
  const startedAt = performance.now();
  const tools = new Map<string, ToolRow>();
  // A privacy retraction can follow a public start; don't resurrect that call.
  const hidden = new Set<string>();
  let order = 0;
  let preparedRunId: string | undefined;
  let runEndedAt: number | undefined;
  let stopped = false;
  let broken = false;
  let messageId: string | undefined;
  let lastText: string | undefined;
  let lastRenderedAt: number | undefined;
  let pending: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let nextEdit = 0;
  let dirty = false;
  const icons = mode !== "plain";
  const renderTool = (row: ToolRow, status = row.status) => icons
    ? `${row.icon ?? "🛠️"} ${toolIcons[status]} ${row.label}`
    : `${status}: ${row.label}`;

  function render(now: number) {
    const rows = [...tools.values()];
    const visible = rows.filter(row => row.status === "Running").slice(0, toolRowLimit);
    visible.push(...rows.filter(row => row.status !== "Running")
      .sort((a, b) => b.order - a.order).slice(0, toolRowLimit - visible.length));
    const header = (icons ? "⏳ " : "") + "Working · " + formatElapsed(now - startedAt);
    const lines = visible.length ? [header, "", ...visible.map(row => renderTool(row))] : [header];
    const detailCount = visible.filter(row => row.detail).length;
    if (detailCount) {
      const detailLimit = Math.floor((cardTextLimit - lines.join("\n").length) / detailCount) - 3;
      if (detailLimit > 0) {
        visible.forEach((row, index) => {
          if (row.detail) lines[index + 2] += " · " + clipLiteral(row.detail, detailLimit);
        });
      }
    }
    // The header alone clears a retracted last row without deleting the card.
    return lines.join("\n");
  }

  function renderSummary(endedAt: number) {
    if (!summary) return "";
    const elapsed = formatElapsed(endedAt - startedAt);
    return icons ? `⏱️ ${elapsed} · ${tools.size} ${tools.size === 1 ? "call" : "calls"}`
      : `Elapsed since dispatch: ${elapsed} · Observed tool calls: ${tools.size}`;
  }

  function renderRecap(summaryText: string) {
    const lines = summaryText ? [summaryText] : [];
    if (recap && tools.size) {
      const groups = new Map<string, number>();
      for (const row of tools.values()) {
        const key = renderTool(row, row.status === "Running" ? "Unknown" : row.status);
        groups.set(key, (groups.get(key) ?? 0) + 1);
      }
      if (lines.length) lines.push("");
      lines.push(icons ? "📋 Tool recap" : "Tool recap");
      let length = lines.join("\n").length;
      for (const [label, count] of groups) {
        const line = `${label} ×${count}`;
        if (length + 1 + line.length + 2 > cardTextLimit) {
          lines.push("…");
          break;
        }
        lines.push(line);
        length += 1 + line.length;
      }
    }
    return lines.join("\n");
  }

  function stopObserving() {
    stopped = true;
    clearTimeout(timer);
    transport.signal.removeEventListener("abort", stopObserving);
  }

  function flush() {
    const scheduledUpdate = dirty;
    // One bounded request at a time. Never retry an ambiguous create.
    pending = Promise.resolve().then(async () => {
      const hasUpdate = scheduledUpdate || dirty;
      dirty = false;
      if (stopped || transport.signal.aborted || (!messageId && (!tools.size || runEndedAt !== undefined))) return;
      // Terminal outcome cancels even a clock edit scheduled for this microtask,
      // while a subsequent privacy retraction can still erase a known row.
      if (!hasUpdate && runEndedAt !== undefined) return;
      const now = performance.now();
      // Off-screen updates must not produce clock-only edits at the tool throttle rate.
      if (lastRenderedAt !== undefined && (runEndedAt !== undefined || now < lastRenderedAt + clockRefreshMs) &&
          render(lastRenderedAt) === lastText) return;
      const renderedAt = runEndedAt ?? now;
      const content = render(renderedAt);
      if (content === lastText) return;
      lastText = content;
      lastRenderedAt = renderedAt;
      nextEdit = now + minEditIntervalMs;
      if (messageId) await transport.editText(target, messageId, content);
      else messageId = await transport.send(target, content, replyTo, {
        silent: true, signal: AbortSignal.timeout(3_000),
      });
    }).catch(() => {
      broken = true;
      if (!transport.signal.aborted) params.onError("status_card_delivery_failed");
    }).finally(() => {
      pending = undefined;
      schedule();
    });
  }

  function schedule() {
    clearTimeout(timer);
    if (stopped || pending || broken || transport.signal.aborted) return;
    // Clock-only updates never create a card and stop at run terminal.
    const clockDeadline = messageId && lastRenderedAt !== undefined && runEndedAt === undefined
      ? lastRenderedAt + clockRefreshMs : Infinity;
    const deadline = Math.min(dirty ? nextEdit : Infinity, clockDeadline);
    if (!Number.isFinite(deadline)) return;
    const delay = deadline - performance.now();
    if (delay <= 0) flush();
    else {
      timer = setTimeout(schedule, Math.ceil(delay));
      timer.unref?.();
    }
  }

  function requestUpdate() {
    dirty = true;
    schedule();
  }

  const options = {
    // Let the SDK replace standalone tool progress with structured progress;
    // don't opt into optional/silent or suppressed source delivery.
    suppressDefaultToolProgressMessages: true,
    progressRequiresReply: true,
    preserveProgressCallbackStartOrder: true,
    onPreparedAgentRunStart({ runId }) {
      if (stopped) return;
      if (!preparedRunId) preparedRunId = runId;
      else if (preparedRunId !== runId) stopObserving();
      // Never claim the host's completion/delivery ownership.
    },
    onQueuedFollowupAdmitted() {
      // Progress callbacks have no run ID; don't carry this card into a later
      // queued or collected turn, even if admission overlaps dispatch cleanup.
      stopObserving();
    },
    onAgentRunTerminalOutcome(outcome) {
      if (stopped || !preparedRunId || runEndedAt !== undefined || (outcome !== "completed" && outcome !== "failed")) return;
      runEndedAt = performance.now();
      dirty = false;
      clearTimeout(timer);
    },
    onItemEvent(item) {
      if (stopped || !preparedRunId || transport.signal.aborted || (item.kind !== "tool" && !item.toolCallId)) return false;
      const fallback = item.itemId?.startsWith("tool:") ? item.itemId.slice(5) : undefined;
      const id = item.toolCallId || fallback;
      if (!id) return false;
      if (item.hideFromChannelProgress || item.suppressChannelProgress) {
        hidden.add(id);
        if (tools.delete(id)) requestUpdate();
        return false;
      }
      if (runEndedAt !== undefined || item.kind !== "tool" || hidden.has(id)) return false;
      const before = tools.get(id);
      const status = readToolStatus(item);
      if (!status || (before && before.status !== "Running" && status === "Running")) return false;
      // The SDK tool display name comes from its name-only formatter.
      const presentation = !before && item.name ? params.toolPresentation(item.name) : undefined;
      const label = before?.label ?? literal(presentation?.label ?? "", 65);
      if (!label) return false;
      // The released SDK sets progressText on tool updates explicitly marked
      // channel/public. Never substitute title, meta, summary, args or output.
      const detail = mode === "detailed" && status === "Running"
        ? (item.phase === "update" ? literal(item.progressText ?? "", 96) : "") || before?.detail
        : undefined;
      if (before?.status === status && before.detail === detail) return false;
      tools.set(id, { label, icon: before?.icon ?? presentation?.icon, detail, status,
        order: before && status === "Running" ? before.order : ++order });
      requestUpdate();
      // A scheduled write is not an SDK visibility receipt.
      return false;
    },
  } satisfies Partial<GetReplyOptions>;

  if (!transport.signal.aborted) transport.signal.addEventListener("abort", stopObserving, { once: true });

  return {
    options,
    close(confirmedFinal?: ConfirmedFinalReply) {
      if (closing) return closing;
      const append = params.summaryPlacement === "append";
      const eligible = !stopped && preparedRunId && confirmedFinal;
      const summaryText = eligible ? renderSummary(runEndedAt ?? performance.now()) : "";
      const recapText = eligible ? renderRecap(append ? "" : summaryText) : "";
      const editedText = append && summaryText && confirmedFinal?.text !== undefined
        ? confirmedFinal.text + "\n\n" + summaryText : "";
      stopObserving();
      closing = (async () => {
        // Wait for an in-flight POST/PATCH so a late POST receipt cannot orphan
        // a known card and no edit can race the deletion.
        await pending;
        if (messageId && !transport.signal.aborted) {
          try {
            await transport.deleteMessage(target, messageId);
          } catch {
            if (!transport.signal.aborted) params.onError("status_card_delete_failed");
          }
        }
        if (!confirmedFinal || transport.signal.aborted) return;
        const sendReply = async (text: string) => {
          if (!text || transport.signal.aborted) return;
          try {
            await transport.send(target, text, confirmedFinal.id, { silent: true, signal: AbortSignal.timeout(3_000) });
          } catch {
            if (!transport.signal.aborted) params.onError("status_card_recap_failed");
          }
        };
        if (append && summaryText) {
          if (editedText && editedText.length <= messageTextLimit) {
            try {
              await transport.editText(target, confirmedFinal.id, editedText);
            } catch {
              // A failed acknowledgement may mean the edit applied. Do not
              // resend the same summary as a reply or retry the edit.
              if (!transport.signal.aborted) params.onError("status_card_summary_edit_failed");
            }
          } else {
            await sendReply(summaryText);
          }
        }
        await sendReply(recapText);
      })();
      return closing;
    },
  };
}
