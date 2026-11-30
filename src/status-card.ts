import type { GetReplyOptions } from "openclaw/plugin-sdk/reply-runtime";
import type { Transport } from "./transport.ts";

export const statusCardModes = ["off", "plain", "icons"] as const;
type StatusCardMode = typeof statusCardModes[number];
type Item = Parameters<NonNullable<GetReplyOptions["onItemEvent"]>>[0];
type Plan = NonNullable<Parameters<NonNullable<GetReplyOptions["onPlanUpdate"]>>[0]["steps"]>;
type ToolStatus = "Running" | "Succeeded" | "Failed" | "Blocked" | "Skipped" | "Cancelled" | "Unknown";
type RunStatus = "Running" | "Completed" | "Failed" | "Outcome unavailable";
type ToolRow = { label: string; status: ToolStatus; order: number };

const toolIcons: Record<ToolStatus, string> = {
  Running: "▶️", Succeeded: "✅", Failed: "❌", Blocked: "⏸️", Skipped: "⏭️", Cancelled: "⏹️", Unknown: "❔",
};
const runIcons: Record<RunStatus, string> = {
  Running: "🔄", Completed: "✅", Failed: "❌", "Outcome unavailable": "❔",
};
const planMarkers = {
  pending: ["Pending", "⏳"], in_progress: ["In progress", "▶️"], completed: ["Completed", "✅"],
} as const;

function literal(text: string, limit: number) {
  const clean = text.replace(/[\r\n\t]/g, " ").replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
  const clipped = clean.length > limit
    ? clean.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…"
    : clean;
  return clipped.replace(/[\\`*_~|<>\[\]]/g, "\\$&");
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
  transport: Pick<Transport, "send" | "editText" | "signal">;
  target: string;
  replyTo: string;
  toolLabel: (name: string) => string | undefined;
  onError: () => void;
}) {
  const { mode, recap, transport, target, replyTo } = params;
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
  const show = (label: string, icon: string) => mode === "icons" ? `${icon} ${label}` : label;
  const acceptsProgress = () =>
    !closed && !broken && !transport.signal.aborted && !!preparedRunId && runStatus === "Running";

  function render() {
    const rows = [...tools.values()];
    const visible = rows.filter(row => row.status === "Running").slice(0, 5);
    visible.push(...rows.filter(row => row.status !== "Running")
      .sort((a, b) => b.order - a.order).slice(0, 5 - visible.length));
    const lines = [`OpenClaw · ${show(runStatus, runIcons[runStatus])}`, ...plan];
    if (visible.length) {
      lines.push("", show("Tools", "🛠️"), ...visible.map(row =>
        `${show(row.status, toolIcons[row.status])}: ${row.label}`));
      lines.push(`Visible tool calls: ${tools.size}`);
    }
    if (recap && runStatus !== "Running" && rows.length) {
      const groups = new Map<string, number>();
      for (const row of rows) {
        const key = `${show(row.status, toolIcons[row.status])}: ${row.label}`;
        groups.set(key, (groups.get(key) ?? 0) + 1);
      }
      lines.push("", show("Tool recap", "📋"));
      for (const [label, count] of groups) {
        const line = `${label} ×${count}`;
        // Preserve whole rows and leave space for an omission marker.
        if (lines.join("\n").length + line.length >= 1890) {
          lines.push("…");
          break;
        }
        lines.push(line);
      }
    }
    return lines.join("\n");
  }

  function flush() {
    if (pending || broken || transport.signal.aborted) return;
    if (!lastText && !plan.length && !tools.size) return;
    const content = render();
    if (content === lastText) return;
    lastText = content;
    nextEdit = Date.now() + 1_250;
    // One bounded request at a time. An ambiguous create is never retried.
    pending = Promise.resolve().then(async () => {
      if (transport.signal.aborted) return;
      if (messageId) await transport.editText(target, messageId, content);
      else messageId = await transport.send(target, content, replyTo, {
        silent: true, signal: AbortSignal.timeout(3_000),
      });
    }).catch(() => {
      broken = true;
      if (!transport.signal.aborted) params.onError();
    }).finally(() => {
      pending = undefined;
      if (!closed) schedule();
    });
  }

  function schedule() {
    if (pending || timer || broken || transport.signal.aborted || render() === lastText) return;
    const delay = runStatus === "Running" ? nextEdit - Date.now() : 0;
    if (delay <= 0) flush();
    else timer = setTimeout(() => {
      timer = undefined;
      flush();
    }, delay);
  }

  function stopObserving() {
    closed = true;
    settle("Outcome unavailable");
  }

  function settle(status: RunStatus) {
    if (runStatus !== "Running") return;
    runStatus = status;
    for (const row of tools.values()) {
      if (row.status === "Running") row.status = "Unknown";
    }
    clearTimeout(timer);
    timer = undefined;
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
      schedule();
    },
    onItemEvent(item) {
      if (!acceptsProgress() || (item.kind !== "tool" && !item.toolCallId)) return false;
      const fallback = item.itemId?.startsWith("tool:") ? item.itemId.slice(5) : undefined;
      const id = item.toolCallId || fallback;
      if (!id) return false;
      if (item.hideFromChannelProgress || item.suppressChannelProgress) {
        hidden.add(id);
        if (tools.delete(id)) schedule();
        return false;
      }
      if (hidden.has(id)) return false;
      const before = tools.get(id);
      const status = readToolStatus(item);
      if (!status || (before && before.status !== "Running" && status === "Running")) return false;
      // Only SDK tool display names, never title/meta/summary (may contain
      // arguments, paths, results, or command text).
      const label = before?.label ?? (item.name ? literal(params.toolLabel(item.name) ?? "", 65) : "");
      if (!label || before?.status === status) return false;
      tools.set(id, { label, status, order: before && status === "Running" ? before.order : ++order });
      schedule();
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
      schedule();
      return false;
    },
  } satisfies Partial<GetReplyOptions>;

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
