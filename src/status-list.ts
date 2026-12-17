import type { ChannelStreamingProgressConfig } from "openclaw/plugin-sdk/channel-outbound";
import type { Behavior } from "./behavior.ts";
import type { ProgressSdk } from "./progress-draft.ts";
import { clipLiteral, formatElapsed } from "./status-summary.ts";

export type StatusOptions = NonNullable<Behavior["fluxer"]>["status"];
type Item = Parameters<ReturnType<ProgressSdk["createChannelProgressDraftCompositor"]>["pushItemEvent"]>[0];

// One list per editable draft. The SDK owns preamble completion, directive
// stripping and line identity. Keep its rows out of the native tool budget.
export function createStatusList(sdk: ProgressSdk, options: NonNullable<StatusOptions>,
  progress: ChannelStreamingProgressConfig, seed: string, startedAt: number) {
  const { maxLines = 3, icon = "💬", timestamp = "off" } = options;
  const entry = { streaming: { mode: "progress" as const, progress } };
  const title = sdk.formatChannelProgressDraftText({ entry, seed, lines: [] });
  const limit = sdk.resolveChannelProgressDraftMaxLineChars(entry);
  const notesEntry = { streaming: { mode: "progress" as const,
    progress: { ...progress, label: false as const, commentary: true, maxLines } } };
  const notes = sdk.createChannelProgressDraftCompositor({
    entry: notesEntry, mode: "progress", active: true, seed, preparedItems: true,
    commentaryItalics: false, commentaryLinePrefix: "", update: () => {},
  });
  const rows = new Map<string, { text: string; line: string }>();
  function put(id: string, value?: string) {
    const text = value?.replace(/\s+/gu, " ").trim();
    if (!text) return rows.delete(id);
    if (rows.get(id)?.text === text) return;
    const time = timestamp === "elapsed" ? formatElapsed(performance.now() - startedAt) :
      timestamp === "time" ? new Date().toTimeString().slice(0, 5) : "";
    const line = (icon ? icon + " " : "") + (time ? time + " · " : "") + clipLiteral(text, limit);
    rows.delete(id); // Reinsert changed notes in timestamp order; Map.set alone keeps the old position.
    rows.set(id, { text, line });
    if (rows.size > maxLines) rows.delete(rows.keys().next().value!);
  }
  function status(id: string, text?: string, format?: "plain" | "markdown") {
    put(id, text && sdk.formatChannelProgressDraftText({
      entry: notesEntry, lines: [], narration: text, narrationFormat: format === "plain" ? format : undefined,
    }));
  }
  return {
    title,
    get size() { return rows.size; },
    lines: () => Array.from(rows.values(), row => row.line),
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
