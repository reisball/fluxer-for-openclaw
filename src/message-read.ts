import { Routes } from "@fluxerjs/core";
import { isId, normalizeTarget, type Account } from "./channel.ts";
import { createStatusReader, record } from "./transport.ts";

export function readInput(params: Record<string, unknown>, target: string, guildId?: string) {
  const { fluxerReadMode: mode, before, limit } = params;
  const id = params.messageId ?? params.message_id;
  if (!isId(target) || (params.guildId != null && params.guildId !== guildId) ||
      [params.channelId, params.target, params.to, params.chatId, params.roomId].some(v => v != null && normalizeTarget(v) !== target) ||
      ["threadId", "after", "around", "authorId", "authorIds", "channelIds", "userId", "scope", "query",
        "context_channel_id", "context_guild_id"].some(k => params[k] != null)) {
    throw new Error("Fluxer read supports only the current conversation without filters");
  }
  if (mode === "message") {
    if (!isId(id) || (params.message_id != null && params.message_id !== id) || before != null || limit != null) {
      throw new Error("Use one Fluxer messageId without pagination");
    }
    return { target, guildId, mode, id } as const;
  }
  if (mode !== "history" || id != null || (before != null && !isId(before))) {
    throw new Error("Use fluxerReadMode history with optional before ID, or message with messageId");
  }
  const size = typeof limit === "string" && /^[1-9]\d*$/.test(limit) ? Number(limit) : limit ?? 10;
  if (typeof size !== "number" || !Number.isInteger(size) || size < 1 || size > 20) {
    throw new Error("Fluxer history limit must be an integer from 1 to 20");
  }
  return { target, guildId, mode, before: before ?? undefined, size } as const;
}

// A page is atomic: never relay a partial or misrouted response. Do not
// expand embeds, quoted messages, forwarded snapshots or attachments.
export async function readMessages(account: Account, input: ReturnType<typeof readInput>, signal: AbortSignal) {
  const { target, guildId, mode } = input;
  const fail = (): never => { throw new Error("Fluxer messages unavailable for this conversation"); };
  const path = mode === "message" ? Routes.channelMessage(target, input.id)
    : Routes.channelMessages(target) + "?limit=" + input.size + (input.before ? "&before=" + input.before : "");
  const reader = createStatusReader(account.origin, account.token!);
  const response = await reader(path, signal).catch(fail);
  if (signal.aborted || response.status !== 200) return fail();
  const rows = mode === "message" ? [response.data] : response.data;
  if (!Array.isArray(rows) || (mode === "history" && rows.length > input.size)) return fail();
  let ceiling = mode === "history" && input.before ? BigInt(input.before) : undefined;
  const messages = rows.map(value => {
    const row = record(value);
    const author = record(row?.author);
    if (!row || row.channel_id !== target || (row.guild_id != null && row.guild_id !== guildId) ||
        !isId(row.id) || !isId(author?.id) || typeof row.content !== "string" ||
        (mode === "message" && row.id !== input.id) || (ceiling !== undefined && BigInt(row.id) >= ceiling)) return fail();
    ceiling = BigInt(row.id);
    const text = Array.from(row.content).slice(0, mode === "message" ? 4000 : 1000).join("");
    return { messageId: row.id, authorId: author.id, text, truncated: text.length !== row.content.length };
  });
  return { channelId: target, messages, ...(mode === "history" && messages.length === input.size
    ? { nextBefore: messages.at(-1)!.messageId } : {}) };
}
