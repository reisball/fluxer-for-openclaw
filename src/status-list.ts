import type { ChannelProgressDraftCompositorSnapshot, ChannelStreamingProgressConfig } from "openclaw/plugin-sdk/channel-outbound";
import type { Behavior } from "./behavior.ts";
import type { ProgressSdk } from "./progress-draft.ts";
import { clipLiteral, formatElapsed } from "./status-summary.ts";

export type StatusOptions = NonNullable<Behavior["fluxer"]>["status"];
type Lines = ChannelProgressDraftCompositorSnapshot["lines"];
type Item = Parameters<ReturnType<ProgressSdk["createChannelProgressDraftCompositor"]>["pushItemEvent"]>[0];

// One list per editable draft. The SDK owns preamble completion, directive
// stripping and line identity. Apply the shared limit after SDK grouping.
export function createStatusList(sdk: ProgressSdk, options: NonNullable<StatusOptions>,
  progress: ChannelStreamingProgressConfig, seed: string, startedAt: number) {
  const entry = { streaming: { mode: "progress" as const, progress } };
  const historySlots = sdk.resolveChannelProgressDraftMaxLines(entry);
  // An explicit note limit still includes the pinned note. It cannot add slots.
  const { maxLines = historySlots + 1, icon = "💬", timestamp = "off" } = options;
  const title = sdk.formatChannelProgressDraftText({ entry, seed, lines: [] });
  const currentLimit = options.currentMaxChars ?? progress.maxLineChars ?? 300;
  const historyLimit = options.historyMaxChars ?? sdk.resolveChannelProgressDraftMaxLineChars(entry);
  const activityEntry = { streaming: { mode: "progress" as const, progress: { ...progress, label: false as const, labels: [] } } };
  const notesEntry = { streaming: { mode: "progress" as const,
    progress: { ...progress, label: false as const, commentary: true, maxLines } } };
  const notes = sdk.createChannelProgressDraftCompositor({
    entry: notesEntry, mode: "progress", active: true, seed, preparedItems: true,
    commentaryItalics: false, commentaryLinePrefix: "", update: () => {},
  });
  // One monotonic order per draft, independent of clock resolution and edit throttling.
  let sequence = 0;
  const rows = new Map<string, { text: string; stamp: string; order: number }>();
  type Activity = { text: string; status?: string; order: number; approval: boolean };
  let activity = new Map<Lines[number], Activity>();
  let visible: Activity[] = [];
  let availableSlots = historySlots;
  let hasHeadline = false;

  // A work row can be buffered before the first SDK update. Date it at
  // arrival without exposing it until the SDK actually displays it.
  function record(lines: Lines) {
    const next = new Map<Lines[number], Activity>();
    const occurrences = new Map<string, number>();
    for (const line of lines) {
      const text = sdk.formatChannelProgressDraftText({ entry: activityEntry, lines: [line] });
      // The SDK retains id-less objects across snapshots. Their rendered
      // labels can repeat, so only bare strings need an occurrence number.
      let key: Lines[number];
      if (typeof line === "string") {
        const index = occurrences.get(line) ?? 0;
        occurrences.set(line, index + 1);
        key = `text:${index}:${line}`;
      } else {
        key = line.id == null ? line : "id:" + line.id;
      }
      const status = typeof line === "string" ? undefined : line.status;
      const previous = activity.get(key);
      const order = previous?.text === text && previous.status === status ? previous.order : ++sequence;
      const approval = typeof line !== "string" && (line.kind === "approval" || !!line.id?.startsWith("fluxer:approval:"));
      next.set(key, { text, status, order, approval });
    }
    activity = next;
  }

  // Match only the SDK-selected rows, before badges. A model wait can
  // precede the activity block, and a shared plan can hide older rows.
  function observe(text: string, lines: Lines, headline = false, sharedPlanSteps = 0) {
    record(lines);
    hasHeadline = headline;
    const byText = new Map<string, { values: Activity[]; used: number }>();
    for (const row of activity.values()) {
      const matches = byText.get(row.text) ?? { values: [], used: 0 };
      matches.values.push(row);
      byText.set(row.text, matches);
    }
    // Consume only an exact activity prefix, never a plan or other suffix.
    const prefix = [];
    for (const row of text.split("\n").slice(hasHeadline ? 2 : 0)) {
      const matches = byText.get(row);
      if (!matches || matches.used === matches.values.length) break;
      matches.used++;
      prefix.push(matches);
    }
    // When identical rows compete for space, the SDK keeps the tail.
    visible = prefix.map(matches => matches.values[matches.values.length - matches.used--]);
    // A compacted checklist can leave room for SDK-prioritized activity.
    availableSlots = Math.max(visible.length, historySlots - sharedPlanSteps);
  }

  function render(heading: string, text: string, budget: number) {
    const retained = [...rows.values()];
    const lines = text.split("\n");
    const wait = hasHeadline ? lines.shift() : undefined;
    if (wait && lines[0] === "") lines.shift();
    const tools = visible.map(({ order, approval }) => ({ order, approval, line: lines.shift()! }));
    const reserved = tools.filter(row => row.approval).length;
    const rest = lines.join("\n").trimStart();
    const format = (note: typeof retained[number], current: boolean) =>
      (icon ? icon + " " : "") + (current ? "" : "✅ ") + note.stamp +
      clipLiteral(note.text, current ? currentLimit : historyLimit);
    const layout = () => {
      const current = retained.at(-1);
      const history = retained.slice(0, -1).map(note => ({ order: note.order, approval: false, line: format(note, false) }));
      let remaining = availableSlots - reserved;
      const body = [...tools, ...history].sort((a, b) => b.order - a.order)
        .filter(row => row.approval || remaining-- > 0).map(row => row.line).join("\n");
      return [heading, current && format(current, true), wait, body, rest].filter(Boolean).join("\n\n");
    };
    // Preserve native activity, approvals and checklist before optional notes.
    while (retained.length && (text || retained.length > 1) && layout().length > budget) retained.shift();
    return layout();
  }

  function put(id: string, value?: string) {
    const text = value?.replace(/\s+/gu, " ").trim();
    if (!text) return rows.delete(id);
    if (rows.get(id)?.text === text) return;
    const time = timestamp === "elapsed" ? formatElapsed(performance.now() - startedAt) :
      timestamp === "time" ? new Date().toTimeString().slice(0, 5) : "";
    const stamp = time ? time + " · " : "";
    rows.delete(id); // Reinsert changed notes in timestamp order; Map.set alone keeps the old position.
    rows.set(id, { text, stamp, order: ++sequence });
    if (rows.size > maxLines) rows.delete(rows.keys().next().value!);
  }
  function status(id: string, text?: string, format?: "plain" | "markdown") {
    // The SDK headline formatter clips narration at 280 before we can apply
    // either list budget. Escape plain Markdown punctuation without that cap.
    put(id, format === "plain" ? text?.replace(/[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/g, "\\$&") : text);
  }
  return {
    title,
    get size() { return rows.size; },
    record, observe, render,
    status,
    async preamble(item: Item) {
      const before = notes.getSnapshot().lines;
      if (item.hideFromChannelProgress) {
        await notes.pushCommentaryProgress("", { itemId: item.itemId });
      } else {
        await notes.pushItemEvent(item);
      }
      const after = notes.getSnapshot().lines;
      // Only process changes. Replaying a snapshot would resurrect notes
      // already evicted by a plan explanation or narration update.
      for (const old of before) {
        if (typeof old !== "string" && old.id && !after.some(row => typeof row !== "string" && row.id === old.id)) {
          rows.delete(old.id);
        }
      }
      for (const row of after) {
        if (typeof row === "string" || !row.id) continue;
        const previous = before.find(old => typeof old !== "string" && old.id === row.id);
        if (previous && typeof previous !== "string" && previous.text === row.text) continue;
        // SDK edits keep their original slot. Move an edited line to the
        // tail there too, so both bounded histories evict in the same order.
        if (previous && row !== after.at(-1)) {
          await notes.pushItemEvent({ itemId: row.id, hideFromChannelProgress: true });
          await notes.pushItemEvent(item);
        }
        put(row.id, row.text);
      }
    },
    cancel: () => notes.cancel(),
  };
}
