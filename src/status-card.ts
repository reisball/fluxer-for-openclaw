import type { GetReplyOptions } from "openclaw/plugin-sdk/reply-runtime";
import type { Transport } from "./transport.ts";

export const statusCardModes = ["off", "plain", "icons", "detailed"] as const;
export const statusCardToolRows = { default: 5, minimum: 1, maximum: 12 } as const;
type StatusCardMode = typeof statusCardModes[number];
type Item = Parameters<NonNullable<GetReplyOptions["onItemEvent"]>>[0];
type Plan = NonNullable<Parameters<NonNullable<GetReplyOptions["onPlanUpdate"]>>[0]["steps"]>;
type ToolStatus = "Running" | "Succeeded" | "Failed" | "Blocked" | "Skipped" | "Cancelled" | "Unknown";
type RunStatus = "Running" | "Completed" | "Failed" | "Outcome unavailable";
export type StatusToolPresentation = { label: string; icon?: string };
type ToolRow = StatusToolPresentation & { detail?: string; status: ToolStatus; order: number };

const toolIcons: Record<ToolStatus, string> = {
  Running: "⏳", Succeeded: "✅", Failed: "❌", Blocked: "⏸️", Skipped: "⏭️", Cancelled: "⏹️", Unknown: "❔",
};
const runIcons: Record<RunStatus, string> = {
  Running: "🔄", Completed: "✅", Failed: "❌", "Outcome unavailable": "❔",
};
const planMarkers = {
  pending: ["Pending", "⏳"], in_progress: ["In progress", "⏳"], completed: ["Completed", "✅"],
} as const;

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
  recap: boolean;
  toolRowLimit?: number;
  transport: Pick<Transport, "send" | "editText" | "signal">;
  target: string;
  replyTo: string;
  toolPresentation: (name: string) => StatusToolPresentation | undefined;
  onError: () => void;
}) {
  const { mode, recap, transport, target, replyTo, toolRowLimit = statusCardToolRows.default } = params;
  const startedAt = performance.now();
  const tools = new Map<string, ToolRow>();
  // A privacy retraction can follow a public start; don't resurrect that call.
  const hidden = new Set<string>();
  let plan: string[] = [];
  let order = 0;
  let preparedRunId: string | undefined;
  let runStatus: RunStatus = "Running";
  let closed = false;
  let broken = false;
  let messageId: string | undefined;
  let lastText: string | undefined;
  let pending: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let nextEdit = 0;
  let lastRenderedAt: number | undefined;
  let settledAt: number | undefined;
  let dirty = false;
  const icons = mode !== "plain";
  const show = (label: string, icon: string) => icons ? `${icon} ${label}` : label;
  const renderTool = (row: ToolRow) => icons
    ? `${row.icon ?? "🛠️"} ${toolIcons[row.status]} ${row.label}`
    : `${row.status}: ${row.label}`;
  const acceptsProgress = () =>
    !closed && !broken && !transport.signal.aborted && !!preparedRunId && runStatus === "Running";

  function render(now: number) {
    const elapsed = formatElapsed((settledAt ?? now) - startedAt);
    const rows = [...tools.values()];
    // The plan and tool caps and escaped label widths keep the fixed sections
    // within the text budget at the maximum configured row limit.
    const visible = rows.filter(row => row.status === "Running").slice(0, toolRowLimit);
    visible.push(...rows.filter(row => row.status !== "Running")
      .sort((a, b) => b.order - a.order).slice(0, toolRowLimit - visible.length));
    const lines = [`OpenClaw · ${show(runStatus, runIcons[runStatus])}`, ...plan];
    if (visible.length) {
      lines.push("");
      if (!icons) lines.push("Tools");
    }
    const firstToolLine = lines.length;
    lines.push(...visible.map(renderTool));
    const duration = "Elapsed since dispatch: " + elapsed;
    lines.push("", icons ? `⏱️ ${elapsed} · ${tools.size} ${tools.size === 1 ? "call" : "calls"}`
      : duration + " · Visible tool calls: " + tools.size);
    // Budget live detail separately so it cannot displace existing rows or the footer.
    const detailCount = visible.filter(row => row.detail).length;
    if (detailCount) {
      const detailLimit = Math.floor((cardTextLimit - lines.join("\n").length) / detailCount) - 3;
      if (detailLimit > 0) {
        visible.forEach((row, index) => {
          if (row.detail) lines[firstToolLine + index] += " · " + clipLiteral(row.detail, detailLimit);
        });
      }
    }
    if (recap && runStatus !== "Running") {
      const groups = new Map<string, number>();
      for (const row of rows) {
        const key = renderTool(row);
        groups.set(key, (groups.get(key) ?? 0) + 1);
      }
      lines.push("", icons ? "📋 Tool recap" : "Tool recap · " + duration);
      let length = lines.join("\n").length;
      for (const [label, count] of groups) {
        const line = `${label} ×${count}`;
        // Preserve whole rows and leave space for an omission marker.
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

  function clearTimer() {
    clearTimeout(timer);
    timer = undefined;
  }

  function flush(now = performance.now()) {
    if (pending || broken || transport.signal.aborted) return;
    dirty = false;
    if (!lastText && !plan.length && !tools.size) return;
    // Off-screen changes must not turn into clock-only edits at the progress throttle rate.
    if (lastRenderedAt !== undefined && now < lastRenderedAt + clockRefreshMs && render(lastRenderedAt) === lastText) {
      schedule();
      return;
    }
    // One bounded request at a time. An ambiguous create is never retried.
    pending = Promise.resolve().then(async () => {
      if (transport.signal.aborted) return;
      // Reconcile any retractions received before invoking the transport.
      dirty = false;
      if (!messageId && !plan.length && !tools.size) return;
      const content = render(now);
      if (content === lastText) return;
      lastRenderedAt = now;
      lastText = content;
      nextEdit = now + minEditIntervalMs;
      if (messageId) await transport.editText(target, messageId, content);
      else messageId = await transport.send(target, content, replyTo, {
        silent: true, signal: AbortSignal.timeout(3_000),
      });
    }).catch(() => {
      broken = true;
      clearTimer();
      transport.signal.removeEventListener("abort", stopObserving);
      if (!transport.signal.aborted) params.onError();
    }).finally(() => {
      pending = undefined;
      if (!closed) schedule();
    });
  }

  function schedule() {
    clearTimer();
    if (closed || pending || broken || transport.signal.aborted) return;
    if (runStatus !== "Running") {
      if (dirty) flush();
      return;
    }
    // Clock-only updates never create a card; wait for a confirmed message ID.
    const clockDeadline = messageId && lastRenderedAt !== undefined ? lastRenderedAt + clockRefreshMs : Infinity;
    const deadline = Math.min(dirty ? nextEdit : Infinity, clockDeadline);
    if (!Number.isFinite(deadline)) return;
    const now = performance.now();
    if (deadline <= now) flush(now);
    else {
      timer = setTimeout(schedule, Math.ceil(deadline - now));
      timer.unref?.();
    }
  }

  function requestUpdate() {
    dirty = true;
    schedule();
  }

  function stopObserving() {
    closed = true;
    settle("Outcome unavailable");
  }

  function settle(status: RunStatus) {
    if (runStatus !== "Running") return;
    runStatus = status;
    settledAt = performance.now();
    for (const row of tools.values()) {
      if (row.status === "Running") row.status = "Unknown";
      row.detail = undefined;
    }
    clearTimer();
    transport.signal.removeEventListener("abort", stopObserving);
  }

  const options = {
    // Let the SDK replace standalone tool progress with structured progress;
    // don't opt into optional/silent or suppressed source delivery.
    suppressDefaultToolProgressMessages: true,
    progressRequiresReply: true,
    preserveProgressCallbackStartOrder: true,
    onPreparedAgentRunStart({ runId }) {
      if (closed) return;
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
      if (!acceptsProgress() || (outcome !== "completed" && outcome !== "failed")) return;
      settle(outcome === "completed" ? "Completed" : "Failed");
      requestUpdate();
    },
    onItemEvent(item) {
      if (!acceptsProgress() || (item.kind !== "tool" && !item.toolCallId)) return false;
      const fallback = item.itemId?.startsWith("tool:") ? item.itemId.slice(5) : undefined;
      const id = item.toolCallId || fallback;
      if (!id) return false;
      if (item.hideFromChannelProgress || item.suppressChannelProgress) {
        hidden.add(id);
        if (tools.delete(id)) requestUpdate();
        return false;
      }
      if (item.kind !== "tool" || hidden.has(id)) return false;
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
    onPlanUpdate({ phase, steps }) {
      if (!acceptsProgress() || phase !== "update") return false;
      plan = (steps ?? []).slice(0, 5).flatMap(({ step, status }: Plan[number]) => {
        if (!Object.hasOwn(planMarkers, status)) return [];
        const label = literal(step, 75);
        const [word, icon] = planMarkers[status];
        return label ? [`${show(word, icon)}: ${label}`] : [];
      });
      requestUpdate();
      return false;
    },
  } satisfies Partial<GetReplyOptions>;

  if (!transport.signal.aborted) transport.signal.addEventListener("abort", stopObserving, { once: true });

  return {
    options,
    async close() {
      stopObserving();
      await pending;
      flush();
      await pending;
    },
  };
}
