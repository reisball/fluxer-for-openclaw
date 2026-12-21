import { channel } from "./identity.ts";
import { createRequire } from "node:module";
import { messageTextLimit } from "./transport.ts";

const requireSdk = createRequire(import.meta.url);

// The SDK protects grapheme clusters, but has no hook for channel-specific
// atomic spans. Represent each renderable token as one equal-UTF-16-width
// grapheme for its single SDK pass, then restore it. Five base-100 combining
// digits cover more IDs than a JS string can hold, even for the shortest
// spelling (<:a:1>). Reserve authored prefixes so literal input cannot alias.
function protectEmoji(markdown: string, limit: number) {
  const tokens = markdown.matchAll(/<a?:\w+:\d+>/g);
  const marker = /\uE000[\u0300-\u0363]{5}/g;
  const taken = new Set(markdown.includes("\uE000") ? markdown.replace(/\s/g, "").match(marker) ?? [] : []);
  const originals = new Map<string, string>();
  const { findCodeRegions } = requireSdk("openclaw/plugin-sdk/text-chunking") as typeof import("openclaw/plugin-sdk/text-chunking");
  const code = findCodeRegions(markdown);
  const parts: string[] = [];
  let id = 0, pos = 0, region = 0;
  for (const match of tokens) {
    while (region < code.length && code[region].end <= match.index) region++;
    if (region < code.length && code[region].start <= match.index) continue;
    const token = match[0];
    if (token.length > limit) throw new RangeError("Text chunk limit too small for custom emoji");
    let key: string;
    do {
      let n = id++;
      key = "\uE000";
      for (let i = 0; i < 5; i++, n = Math.floor(n / 100)) key += String.fromCharCode(0x300 + n % 100);
    } while (taken.has(key));
    originals.set(key, token);
    parts.push(markdown.slice(pos, match.index), key.padEnd(token.length, "\u0364"));
    pos = match.index + token.length;
  }
  parts.push(markdown.slice(pos));
  return {
    markdown: parts.join(""),
    restore(pieces: string[]) {
      // The SDK may hard-cut even a grapheme when adjacent combining marks
      // make the cluster larger than the limit. Realign only those cuts.
      const joined = pieces.join("");
      const restored: string[] = [];
      const cuts: number[] = [];
      let end = 0;
      for (const piece of pieces) cuts.push(end += piece.length);
      let cut = 0, start = 0;
      const content: string[] = [];
      function emit(at: number) {
        content.push(joined.slice(start, at));
        const chunk = content.join("");
        if (chunk) restored.push(chunk);
        content.length = 0;
        start = at;
      }
      for (const match of joined.matchAll(marker)) {
        const token = originals.get(match[0]);
        if (!token) continue;
        while (cut < cuts.length && cuts[cut] <= match.index) emit(cuts[cut++]);
        const end = match.index + token.length;
        const split = cuts[cut] < end;
        if (split) emit(match.index);
        content.push(joined.slice(start, match.index), token);
        start = end;
        if (split) {
          while (cuts[cut] < end) cut++;
          emit(end);
        }
      }
      while (cut < cuts.length) emit(cuts[cut++]);
      return restored;
    },
  };
}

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
    const emoji = markdown.length > limit && /<a?:\w+:\d+>/.test(markdown) ? protectEmoji(markdown, limit) : null;
    const parts = chunkMarkdownTextWithMode(emoji?.markdown ?? markdown, limit, "length");
    for (const chunk of emoji ? emoji.restore(parts) : parts) {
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

// Match the host's default text-mode chunker when a presentation marker
// delegates the whole community text to sendPayload instead of sendText.
type Chunking = typeof import("openclaw/plugin-sdk/reply-chunking");
export function routedTextChunks(text: string, cfg: Parameters<Chunking["resolveTextChunkLimit"]>[0],
  accountId?: string, formatting?: { chunkMode?: string; textLimit?: number }) {
  const { resolveTextChunkLimit, resolveChunkMode, chunkByParagraph } = requireSdk("openclaw/plugin-sdk/reply-chunking") as Chunking;
  const limit = formatting?.textLimit ?? resolveTextChunkLimit(cfg, channel, accountId, { fallbackLimit: messageTextLimit });
  const mode = formatting?.chunkMode ?? resolveChunkMode(cfg, channel, accountId);
  const paragraphs = mode === "newline" ? chunkByParagraph(text, limit, { splitLongParagraphs: false }) : [text];
  return (paragraphs.length ? paragraphs : [text]).flatMap(part => chunkFluxerMarkdown(part, limit));
}
