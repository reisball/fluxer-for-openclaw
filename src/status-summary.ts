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
type ToolRow = StatusToolPresentation & { name: string; status: ToolStatus };

const toolIcons: Record<ToolStatus, string> = {
  Running: "⏳", Succeeded: "✅", Failed: "❌", Blocked: "⏸️", Skipped: "⏭️", Cancelled: "⏹️", Unknown: "❔",
};
const cardTextLimit = 1_900;

function literal(text: string, limit: number) {
  const clean = text.replace(/[\r\n\t\u2028\u2029]/g, " ").replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
  const escaped = clean.replace(/[\\`*_~|<>\[\]]/g, "\\$&");
  return clipLiteral(escaped, limit);
}

export function clipLiteral(escaped: string, limit: number) {
  if (escaped.length <= limit) return escaped;
  // Budget escaped text without cutting a code point or a Markdown escape pair.
  let clipped = "";
  for (const [part] of escaped.matchAll(/\\.|./gsu)) {
    if (clipped.length + part.length >= limit) break;
    clipped += part;
  }
  return clipped + "…";
}

export function formatElapsed(ms: number) {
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

export type SummaryOptions = {
  mode: Exclude<StatusCardMode, "off">;
  summary: boolean;
  summaryPlacement?: typeof statusCardSummaryPlacements[number];
  recap: boolean;
  transport: Pick<Transport, "send" | "editText" | "deleteMessage" | "signal">;
  target: string;
  replyTo?: string;
  toolPresentation: (name: string) => StatusToolPresentation | undefined;
  onError: (event: "status_card_delivery_failed" | "status_card_delete_failed" | "status_card_recap_failed" | "status_card_summary_edit_failed") => void;
};

export function createStatusSummary(params: SummaryOptions) {
  const { mode, summary, recap, transport, target } = params;
  const startedAt = performance.now();
  const tools = new Map<string, ToolRow>();
  const icons = mode !== "plain";
  const renderTool = (row: ToolRow, status = row.status) => icons
    ? `${row.icon ?? "🛠️"} ${toolIcons[status]} ${row.label}`
    : `${status}: ${row.label}`;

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

  return {
    observe(id: string, item: Item) {
      if (item.hideFromChannelProgress) {
        tools.delete(id);
        return;
      }
      const before = tools.get(id);
      const name = before?.name ?? item.name;
      const status = readToolStatus(item);
      if (!name || !status || (before && before.status !== "Running" && status === "Running")) return;
      const presentation = before ?? params.toolPresentation(name);
      if (!presentation) return;
      const label = before?.label ?? literal(presentation.label, 65);
      tools.set(id, { name, label, icon: presentation.icon, status });
      return name;
    },
    async send(confirmedFinal: ConfirmedFinalReply, endedAt: number) {
      if (transport.signal.aborted) return;
      const append = params.summaryPlacement === "append";
      const summaryText = renderSummary(endedAt);
      const recapText = renderRecap(append ? "" : summaryText);
      const editedText = append && summaryText && confirmedFinal.text !== undefined
        ? confirmedFinal.text + "\n\n" + summaryText : "";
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
    },
  };
}
