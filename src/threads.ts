import { ChannelType, MessageType, PermissionFlags, Routes } from "@fluxerjs/core";
import { channel } from "./identity.ts";
import { channelPermissions } from "./channel-permissions.ts";
import { record, type FluxerMessage, type Transport } from "./transport.ts";
import { acceptsAgentBinding, acceptsChannel, acceptsCommunity, acceptsCommunitySender, accountConversationSessionKey, configurationError, isId, resolveChannelAccount, type Account } from "./channel.ts";

export type ThreadIdentity = { parentId: string; created: number; cutoff?: number };
type Read = (path: string) => Promise<unknown>;

// @fluxerjs/core 3.5.0 has the channel types but not this permission.
// https://docs.fluxer.com/http-api/permissions/ — SEND_MESSAGES_IN_THREADS
const sendInThreads = 1n << 38n;

export async function inspectThread(message: FluxerMessage, botId: string, read: Read) {
  if (!message.publicThread || !message.guildId) return;
  return (await inspectPublicThread(message.channelId, botId, read, message))?.thread;
}

// Core's outbound context does not carry an authenticated author. Verify bot
// permissions for delivery; inbound admission still requires both members.
export async function inspectPublicThread(channelId: string, botId: string, read: Read, message?: FluxerMessage) {
  const thread = message?.thread;
  const room = record(await read(Routes.channel(channelId)));
  const guildId = room?.guild_id;
  const meta = record(room?.thread_metadata);
  if (!room || room.id !== channelId || !isId(guildId) || (message && message.guildId !== guildId) || room.type !== ChannelType.PublicThread ||
      !isId(room.parent_id) || room.parent_id === channelId || meta?.archived !== false ||
      meta.locked !== false || typeof meta.create_timestamp !== "string") return;
  const parentId = room.parent_id;
  const created = Date.parse(meta.create_timestamp);
  if (!Number.isFinite(created) || (thread && (thread.parentId !== parentId || thread.created !== created))) return;
  const parent = record(await read(Routes.channel(parentId)));
  if (!parent || parent.id !== parentId || parent.guild_id !== guildId || parent.type !== ChannelType.GuildText) return;
  const [guildData, bot, author] = await Promise.all([
    read(Routes.guild(guildId)), read(Routes.guildMemberMe(guildId)), message && read(Routes.guildMember(guildId, message.senderId)),
  ]);
  const guild = record(guildData);
  if (!guild || guild.id !== guildId) return;
  // Core cannot bound a parent fork by Fluxer's history cutoff. Keep this
  // generation isolated, including after the server changes that cutoff.
  const cutoff = guild.message_history_cutoff == null ? undefined :
    typeof guild.message_history_cutoff === "string" ? Date.parse(guild.message_history_cutoff) : NaN;
  if ((cutoff !== undefined && !Number.isFinite(cutoff)) || (thread && thread.cutoff !== cutoff)) return;
  if (guild.roles === undefined) guild.roles = await read(Routes.guildRoles(guildId));
  const members: [string, unknown][] = [[botId, bot]];
  if (message) members.push([message.senderId, author]);
  for (const [id, member] of members) {
    const access = channelPermissions(guildId, id, guild, member)?.(parent);
    if (!access || access.muted ||
        !access.permissions.has(PermissionFlags.ViewChannel | PermissionFlags.ReadMessageHistory | sendInThreads)) return;
  }
  return { guildId, thread: { parentId, created, ...(cutoff !== undefined ? { cutoff } : {}) } };
}

export function threadPeerId(id: string, thread: ThreadIdentity) {
  return id + "-created-" + thread.created + (thread.cutoff !== undefined ? "-cutoff-" + thread.cutoff : "");
}

// A message action can carry the calling thread's session even when it
// explicitly addresses another channel. Only infer the matching destination.
export const isThreadSessionFor = (key: string | undefined, target: string) =>
  typeof key === "string" && key.includes(":" + channel + ":channel:") &&
  /-([1-9]\d{0,19})-created--?\d+(?:-cutoff--?\d+)?$/.exec(key)?.[1] === target;

type Config = Parameters<typeof accountConversationSessionKey>[0];

export async function checkThreadRoute(cfg: Config, account: Account, transport: Transport, target: string, sessionKey: string) {
  const destination = await transport.inspectOutboundThread?.(target);
  if (!destination) return;
  const { guildId, thread } = destination;
  const current = resolveChannelAccount(cfg, account.accountId);
  if (!current.enabled || configurationError(current) || current.origin !== account.origin || current.token !== account.token ||
      !acceptsCommunity(current, guildId) || !acceptsChannel(current, thread.parentId)) return;
  const { resolveAgentRoute } = await import("openclaw/plugin-sdk/routing");
  // As for DMs, make unbound lookups deterministic; a default is not a binding.
  const route = resolveAgentRoute({ cfg, channel, accountId: account.accountId, guildId, defaultAgentId: current.agentId ?? "main",
    peer: { kind: "channel", id: target }, parentPeer: { kind: "channel", id: thread.parentId } });
  if (!acceptsAgentBinding(current, route) ||
      sessionKey !== await accountConversationSessionKey(cfg, current, route.agentId, threadPeerId(target, thread))) return;
  return destination;
}

export async function readThreadStarter(message: FluxerMessage, account: Account, botId: string, read: Read) {
  const parentId = message.thread?.parentId;
  if (!parentId) return;
  // A thread started from a message shares the starter's ID. Standalone
  // threads have no such message; never substitute the latest parent post.
  const source = record(await read(Routes.channelMessage(parentId, message.channelId)));
  const author = record(source?.author);
  if (!source || source.id !== message.channelId || source.channel_id !== parentId ||
      (source.guild_id != null && source.guild_id !== message.guildId) || source.webhook_id != null ||
      (source.type !== MessageType.Default && source.type !== MessageType.Reply) ||
      !author || !isId(author.id) || !acceptsCommunitySender(account, parentId, author.id) ||
      (author.bot && author.id !== botId && !account.botAllowFrom.includes(author.id)) ||
      typeof source.content !== "string" || !source.content.trim()) return;
  const { truncateSanitizedExternalContent } = await import("openclaw/plugin-sdk/security-runtime");
  return truncateSanitizedExternalContent(source.content.trim(), 2_000).text;
}

export function acceptsThreadParent(account: Account, message: FluxerMessage) {
  const parentId = message.thread?.parentId;
  return !!parentId && acceptsChannel(account, parentId) && acceptsCommunitySender(account, parentId, message.senderId);
}

// Deferred and multipart delivery must not post into a replacement thread,
// implicitly unarchive it, or fall back to its parent.
export function threadDelivery(transport: Transport, message: FluxerMessage): Transport {
  async function check(id: string) {
    if (id !== message.channelId || !await transport.inspectThread?.(message)) {
      throw new Error("Fluxer thread no longer available");
    }
  }
  return {
    ...transport,
    async send(id, ...args) { await check(id); return transport.send(id, ...args); },
    async sendVoice(id, ...args) { await check(id); return transport.sendVoice(id, ...args); },
    async sendAttachments(id, ...args) { await check(id); return transport.sendAttachments(id, ...args); },
    async editText(id, ...args) { await check(id); return transport.editText(id, ...args); },
  };
}
