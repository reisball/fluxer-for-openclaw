import { Routes } from "@fluxerjs/core";
import { isId, normalizeTarget, type Account } from "./channel.ts";
import { createStatusReader, record } from "./transport.ts";

function bounded(value: unknown, fallback: number, max: number) {
  if (value == null) return fallback;
  const n = typeof value === "string" && /^[1-9]\d*$/.test(value) ? Number(value) : value;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > max) {
    throw new Error("Fluxer search supports limit 1–25 and fluxerSearchPage 1–400");
  }
  return n;
}

export function searchInput(params: Record<string, unknown>, target: string, guildId?: string) {
  if (!isId(target) || (params.guildId != null && params.guildId !== guildId) ||
      [params.channelId, params.target, params.to, params.chatId, params.roomId].some(v => v != null && normalizeTarget(v) !== target) ||
      ["threadId", "before", "after", "around", "authorId", "authorIds", "channelIds", "userId", "scope",
        "context_channel_id", "context_guild_id"].some(k => params[k] != null)) {
    throw new Error("Fluxer search supports only the current conversation and text query");
  }
  const query = typeof params.query === "string" ? params.query.trim() : "";
  if (!query || query.length > 1024) throw new Error("Fluxer search requires a query of 1–1024 characters");
  return { scope: "current", context_channel_id: target, content: query,
    hits_per_page: bounded(params.limit, 5, 25), page: bounded(params.fluxerSearchPage, 1, 400),
    sort_by: "timestamp", sort_order: "desc" };
}

// Never return provider totals, nested quotes, mentions, attachments or channel
// metadata. A malformed or mixed page must not be interpreted as no matches.
export async function searchMessages(account: Account, input: ReturnType<typeof searchInput>,
  guildId: string | undefined, signal: AbortSignal) {
  const fail = (): never => { throw new Error("Fluxer message search unavailable for this conversation"); };
  const reader = createStatusReader(account.origin, account.token!);
  const response = await reader(Routes.searchMessages(), signal, input).catch(fail);
  const data = record(response.data);
  if (!data || signal.aborted || (response.status !== 200 && response.status !== 202)) return fail();
  if (data.indexing === true) return { status: "indexing" };
  const { page, hits_per_page: limit, context_channel_id: channelId } = input;
  if (response.status !== 200 || data.page !== page || data.hits_per_page !== limit ||
      !Array.isArray(data.messages) || data.messages.length > limit) return fail();
  const base = new URL(account.origin).origin + "/channels/" + (guildId ?? "@me") + "/" + channelId + "/";
  const matches = data.messages.map(value => {
    const row = record(value);
    if (!row || row.channel_id !== channelId || !isId(row.id) ||
        (row.guild_id != null && row.guild_id !== guildId) || typeof row.content !== "string") return fail();
    const text = row.content.replace(/\s+/gu, " ").trim();
    const prefix = Array.from(text).slice(0, 240).join("");
    return { messageId: row.id, url: base + row.id, excerpt: prefix + (prefix.length < text.length ? "…" : "") };
  });
  return { status: "complete", page, matches,
    ...(page < 400 && matches.length === limit ? { nextPage: page + 1 } : {}) };
}
