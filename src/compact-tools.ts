import type { ChannelProgressDraftCompositorSnapshot, ChannelStreamingProgressConfig } from "openclaw/plugin-sdk/channel-outbound";
import type { ProgressSdk } from "./progress-draft.ts";
import { toolIcons } from "./status-summary.ts";

function badge(status?: string) {
  switch (status) {
    case "running": return toolIcons.Running;
    case "completed": return toolIcons.Succeeded;
    case "failed": case "error": return toolIcons.Failed;
    case "blocked": return toolIcons.Blocked;
    case "skipped": return toolIcons.Skipped;
    case "cancelled": return toolIcons.Cancelled;
    default: return toolIcons.Unknown;
  }
}

// Use the identifier only to verify boundaries. Display only words already
// present in the SDK label; don't expand a custom title or guess at aliases.
function shortLabel(name: string, label: string) {
  const match = /^(mcp__)?([a-z0-9]+(?:[_-][a-z0-9]+)*)__([a-z0-9]+(?:[_-][a-z0-9]+)*)$/i.exec(name);
  if (!match) return label;
  const [, prefix, server, operation] = match;
  const words = label.split(" ");
  const normalized = (s: string) => s.toLowerCase().replace(/[_-]/g, " ");
  const start = prefix ? 1 : 0;
  const size = normalized(server).split(" ").length;
  if (!normalized(operation).startsWith(normalized(server) + " ") ||
      label.replace(/ ×\d+$/, "").toLowerCase() !== (prefix ? "mcp " : "") + normalized(server) + " " + normalized(operation)) return label;
  return words.slice(start, start + size).join(" ") + ": " + words.slice(start + 2 * size).join(" ");
}

export function compactTools(sdk: ProgressSdk, progress: ChannelStreamingProgressConfig,
  text: string, lines: ChannelProgressDraftCompositorSnapshot["lines"]) {
  // The compositor groups calls before update. Project each grouped row with
  // the SDK and only decorate exact visible matches in the activity block.
  const entry = { streaming: { mode: "progress" as const, progress: { ...progress, label: false as const, labels: [] } } };
  const limit = sdk.resolveChannelProgressDraftMaxLineChars(entry);
  const rows = new Map<string, string>();
  for (const line of lines) {
    if (typeof line === "string" || !line.toolName || !line.icon ||
        !["tool", "item", "operation-status"].includes(line.kind)) continue;
    const original = sdk.formatChannelProgressDraftText({ entry, lines: [line] });
    const prefix = line.icon + " ";
    if (!original.startsWith(prefix)) continue;
    let body = original.slice(prefix.length);
    if (!line.detail && line.status && body === line.label + ": " + line.status) body = line.label;
    if (body === line.label || body.startsWith(line.label + ": ")) {
      body = shortLabel(line.toolName, line.label) + body.slice(line.label.length);
    }
    const row = sdk.compactChannelProgressDraftLine(prefix + badge(line.status) + " " + body, limit);
    rows.set(original, rows.has(original) && rows.get(original) !== row ? original : row);
  }
  const boundary = text.lastIndexOf("\n\n");
  const start = boundary < 0 ? 0 : boundary + 2;
  return text.slice(0, start) + text.slice(start).split("\n").map(row => rows.get(row) ?? row).join("\n");
}
