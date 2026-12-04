import { createRequire } from "node:module";
import { messageTextLimit } from "./transport.ts";

const requireSdk = createRequire(import.meta.url);

// Resolve the host peer only when a split is needed. Plugin inspection and
// fitting messages don't need to initialize the host's Markdown parser.
export function chunkFluxerMarkdown(text: string, requestedLimit = messageTextLimit): string[] {
  if (!Number.isSafeInteger(requestedLimit) || requestedLimit <= 0) throw new RangeError("Invalid text chunk limit");
  const limit = Math.min(requestedLimit, messageTextLimit);
  if (!text.trim()) return [];
  if (text.length <= limit) return [text];

  const { chunkMarkdownTextWithMode } = requireSdk("openclaw/plugin-sdk/reply-chunking") as typeof import("openclaw/plugin-sdk/reply-chunking");
  const chunks: string[] = [];
  function append(markdown: string) {
    if (!markdown.trim()) return;
    for (const chunk of chunkMarkdownTextWithMode(markdown, limit, "length")) {
      // Tiny custom limits can leave insufficient space for one Unicode
      // character plus its synthesized fence. Never send an oversized chunk.
      if (chunk.length > limit) throw new RangeError("Text chunk limit too small for Markdown content");
      if (chunk.trim()) chunks.push(chunk);
    }
  }

  let cursor = 0;
  if (text.includes("|")) {
    const { markdownToIRWithMeta, convertMarkdownTables } = requireSdk("openclaw/plugin-sdk/text-chunking") as typeof import("openclaw/plugin-sdk/text-chunking");
    const { getMarkdownTableSource } = requireSdk("openclaw/plugin-sdk/markdown-table-runtime") as {
      getMarkdownTableSource(table: unknown): { start: number; end: number; prefix: string };
    };
    const { tables } = markdownToIRWithMeta(text, { tableMode: "block", linkify: false, autolink: false });
    for (const table of tables) {
      // The SDK start points past the first line's indentation/quote prefix.
      // Include it so the isolated table retains its original container.
      const source = getMarkdownTableSource(table);
      const start = source.start - source.prefix.length;
      append(text.slice(cursor, start));
      const raw = text.slice(start, source.end);
      if (raw.length <= limit) chunks.push(raw);
      else append(convertMarkdownTables(raw, table.rows.length ? "bullets" : "code"));
      cursor = source.end;
    }
  }
  append(text.slice(cursor));
  return chunks;
}
