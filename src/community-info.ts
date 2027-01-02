import { ChannelType, GuildOperations, PermissionFlags, Routes } from "@fluxerjs/core";
import {
  acceptsChannel, acceptsCommunity, acceptsCommunitySender, configurationError, isId, type Account,
} from "./channel.ts";
import { channelPermissions } from "./channel-permissions.ts";
import { createStatusReader, record } from "./transport.ts";

type Row = Record<string, unknown>;
type Access = ReturnType<NonNullable<ReturnType<typeof channelPermissions>>>;
type Request = {
  action: "channel-info" | "channel-list" | "member-info" | "role-info" | "permissions" | "history-access";
  account: Account;
  botId: string;
  channelId: string;
  guildId: string;
  senderId?: string;
  params: Row;
  signal?: AbortSignal;
};

// Threads have different membership and parent semantics. Never treat a
// thread's own (possibly empty) overwrite array as evidence of visibility.
const channelTypes = new Set<number>([
  ChannelType.GuildText, ChannelType.GuildVoice, ChannelType.GuildCategory, ChannelType.GuildAnnouncement,
  ChannelType.GuildStageVoice, ChannelType.GuildForum, ChannelType.GuildMedia, ChannelType.GuildLink,
]);

function unavailable(): never {
  throw new Error("Fluxer community information unavailable or not visible");
}

function channelInfo(room: Row, parent?: Row) {
  return {
    id: room.id, type: room.type,
    ...(typeof room.name === "string" && { name: room.name }),
    ...(typeof room.topic === "string" && { topic: room.topic }),
    ...(parent?.type === ChannelType.GuildCategory && {
      parent: { id: parent.id, ...(typeof parent.name === "string" && { name: parent.name }) },
    }),
  };
}

function roleInfo(role: Row) {
  if (!isId(role.id) || typeof role.name !== "string") unavailable();
  return {
    id: role.id, name: role.name,
    ...(Number.isInteger(role.color) && { color: role.color }),
    ...(Number.isInteger(role.position) && { position: role.position }),
    ...(typeof role.hoist === "boolean" && { hoist: role.hoist }),
    ...(typeof role.mentionable === "boolean" && { mentionable: role.mentionable }),
    ...(typeof role.managed === "boolean" && { managed: role.managed }),
  };
}

function permissionInfo(access: Access, operations: unknown) {
  // SEND_POLLS is not named in @fluxerjs/core 3.5.0. Fluxer checks both it
  // and SEND_MESSAGES; neither proves that the server supports polls.
  // https://github.com/fluxerapp/fluxer/blob/089e10f/fluxer_common/js/fluxer-constants/src/ChannelConstants.ts
  const sendPolls = 1n << 49n;
  const check = (required: bigint, communicate = false) => !access ? "unknown" :
    (!communicate || !access.muted) && access.permissions.has(required) ? "allowed" : "denied";
  const disabled = (flag: number) => access && typeof operations === "number" && Number.isInteger(operations) &&
    operations >= 0 && operations <= 0x7fffffff ? !!(operations & flag) : "unknown";
  return {
    permissions: {
      viewChannel: check(PermissionFlags.ViewChannel),
      sendMessages: check(PermissionFlags.SendMessages, true),
      readMessageHistory: check(PermissionFlags.ReadMessageHistory),
      addReactions: check(PermissionFlags.ReadMessageHistory | PermissionFlags.AddReactions, true),
      createPolls: check(PermissionFlags.SendMessages | sendPolls, true),
    },
    communicationTimeout: access?.muted ?? "unknown",
    plugin: { targetAccess: "allowed" },
    server: {
      sendMessagesDisabled: disabled(GuildOperations.SendMessage),
      reactionsDisabled: disabled(GuildOperations.Reactions),
      pollAvailability: "unknown",
    },
  };
}

function memberQuery(account: Account, params: Row) {
  if (params.fluxerMemberName === undefined && params.fluxerMemberChannelId === undefined) return;
  if (!account.directory.members) throw new Error("Fluxer plugin: member name lookup is disabled (directory.members).");
  const { fluxerMemberName: name, fluxerMemberChannelId: destination } = params;
  if (typeof name !== "string" || !name.trim() || name.length > 128 || params.userId !== undefined ||
      (destination !== undefined && !isId(destination))) {
    throw new Error("Use one exact Fluxer member name instead of userId, and a numeric destination channel ID if needed.");
  }
  return { name: name.trim().normalize().toLowerCase(), destination };
}

// The indexed moderation search requires elevated privileges. Use the bot's
// guild membership instead. Keep only a potential match, never cache a roster.
// https://docs.fluxer.com/http-api/guild-members/
async function findMember(guildId: string, room: Row, guild: Row, name: string, viewers: Pick<Request, "botId" | "senderId">, source: Row,
  read: (path: string) => Promise<unknown>) {
  const scope = { guildId, channelId: room.id };
  const noMatch = { ...scope, status: "no-visible-match" };
  const match = (raw: unknown) => {
    const member = record(raw);
    const user = record(member?.user);
    if (!member || !user || !isId(user.id) || typeof user.username !== "string" || !user.username.trim() ||
        (member.guild_id != null && member.guild_id !== guildId) ||
        (user.global_name != null && typeof user.global_name !== "string") ||
        (member.nick != null && typeof member.nick !== "string")) unavailable();
    // A later roster page may already reflect a role removal that the
    // individual membership lookup did not see. Never ignore that evidence.
    if (user.id === viewers.botId || user.id === viewers.senderId) {
      const current = channelPermissions(guildId, user.id, guild, member);
      if (!current?.(source)?.permissions.has(PermissionFlags.ViewChannel) ||
          (source !== room && !current(room)?.permissions.has(PermissionFlags.ViewChannel))) unavailable();
    }
    const matches = [user.username, user.global_name, member.nick].some(value =>
      typeof value === "string" && value.trim().normalize().toLowerCase() === name);
    if (!matches) return { id: user.id, visible: false };
    const access = channelPermissions(guildId, user.id, guild, member)?.(room);
    if (!access) unavailable();
    return { id: user.id, visible: access.permissions.has(PermissionFlags.ViewChannel) };
  };

  let after: string | undefined;
  let found: string | undefined;
  for (;;) {
    const path = Routes.guildMembers(guildId) + "?limit=1000" + (after ? "&after=" + after : "");
    const page = await read(path);
    if (!Array.isArray(page) || page.length > 1000) unavailable();
    if (!page.length) break;
    for (const raw of page) {
      const row = match(raw);
      if (after && BigInt(row.id) <= BigInt(after)) unavailable();
      after = row.id;
      if (!row.visible) continue;
      if (found) return { ...scope, status: "ambiguous", clarification: "Ask for a unique name or user ID. Do not send." };
      found = row.id;
    }
  }
  if (!found) return noMatch;
  // The list and the single-member endpoint can disagree during a rename or leave.
  const fresh = match(await read(Routes.guildMember(guildId, found)));
  if (fresh.id !== found || !fresh.visible) unavailable();
  return { ...scope, status: "matched", member: { id: found } };
}

// The caller verifies the current text channel and binds delegated turns to
// their account, sender and agent. Only a trusted direct operator omits senderId.
export async function readCommunityInfo(request: Request) {
  const { action, account, channelId, guildId, senderId, params } = request;
  const accepted = (id: string) => acceptsChannel(account, id) &&
    (senderId === undefined || acceptsCommunitySender(account, id, senderId));
  if (!account.enabled || configurationError(account) || !acceptsCommunity(account, guildId) ||
      (senderId !== undefined && !isId(senderId)) || !accepted(channelId)) unavailable();
  if (action === "channel-list" && !account.directory.channels) {
    throw new Error("Fluxer channel-list requires directory.channels on this account");
  }
  const { userId } = params;
  const roleId = action === "role-info" ? params.roleId : undefined;
  const query = action === "member-info" ? memberQuery(account, params) : undefined;
  if (action === "member-info" && !query && !isId(userId)) throw new Error("A Fluxer member userId is required");
  if (roleId !== undefined && !isId(roleId)) throw new Error("Invalid Fluxer roleId");

  const deadline = AbortSignal.timeout(15_000);
  const signal = request.signal ? AbortSignal.any([deadline, request.signal]) : deadline;
  const reader = createStatusReader(account.origin, account.token!);
  async function read(path: string, optional = false) {
    const response = await reader(path, signal).catch(unavailable);
    if (signal.aborted) unavailable();
    if (optional && (response.status === 403 || response.status === 404)) return;
    if (query && path.includes("/members?limit=") &&
        (response.status === 401 || response.status === 403)) {
      throw new Error(`Fluxer denied member lookup (HTTP ${response.status}). No member could be verified.`);
    }
    if (response.status !== 200) unavailable();
    return response.data;
  }

  const bot = record(await read(Routes.currentUser()));
  if (!isId(bot?.id) || bot.id !== request.botId || bot.bot !== true) unavailable();
  async function accessFor(guildId: string) {
    const guild = record(await read(Routes.guild(guildId)));
    if (guild?.id !== guildId) unavailable();
    if (guild.roles === undefined) guild.roles = await read(Routes.guildRoles(guildId));
    const self = record(await read(Routes.guildMemberMe(guildId)));
    if (!self || record(self.user)?.id !== request.botId || (self.guild_id != null && self.guild_id !== guildId)) unavailable();
    const requester = senderId === undefined ? self : await read(Routes.guildMember(guildId, senderId));
    const botAccess = channelPermissions(guildId, request.botId, guild, self);
    const requesterAccess = senderId === undefined ? botAccess : channelPermissions(guildId, senderId, guild, requester);
    const visible = (room: Row) => botAccess?.(room)?.permissions.has(PermissionFlags.ViewChannel) &&
      requesterAccess?.(room)?.permissions.has(PermissionFlags.ViewChannel);
    return { guild, self, requester, botAccess, requesterAccess, visible };
  }
  const { guild, self, requester, botAccess, requesterAccess, visible } = await accessFor(guildId);

  if (action === "channel-list") {
    const rows = await read(Routes.guildChannels(guildId));
    if (!Array.isArray(rows)) unavailable();
    const seen = new Set<string>();
    const channels = new Map<string, Row>();
    for (const raw of rows) {
      const room = record(raw);
      if (!room || !isId(room.id) || !accepted(room.id)) continue;
      if (seen.has(room.id)) unavailable();
      seen.add(room.id);
      if (room.guild_id === guildId && typeof room.type === "number" && channelTypes.has(room.type) &&
          visible(room)) channels.set(room.id, room);
    }
    if (channels.get(channelId)?.type !== ChannelType.GuildText) unavailable();
    return { guildId, channels: [...channels.values()].map(room =>
      channelInfo(room, isId(room.parent_id) ? channels.get(room.parent_id) : undefined)) };
  }

  const room = record(await read(Routes.channel(channelId)));
  if (room?.id !== channelId || room.guild_id !== guildId || room.type !== ChannelType.GuildText) unavailable();
  const access = botAccess?.(room);
  if (senderId !== undefined && !requesterAccess?.(room)?.permissions.has(PermissionFlags.ViewChannel)) unavailable();
  if (access && !access.permissions.has(PermissionFlags.ViewChannel)) unavailable();
  if (action === "history-access") {
    const required = PermissionFlags.ViewChannel | PermissionFlags.ReadMessageHistory;
    if (!senderId || !access?.permissions.has(required) || !requesterAccess?.(room)?.permissions.has(required)) unavailable();
    return { allowed: true };
  }
  if (action === "permissions") return { guildId, channelId, ...permissionInfo(access, guild.disabled_operations) };
  if (!access) unavailable();

  if (query) {
    const destination = query.destination ?? channelId;
    if (!accepted(destination)) unavailable();
    const other = destination !== channelId;
    if (other && !account.directory.channels) {
      throw new Error("Fluxer plugin: looking up members in another room requires directory.channels.");
    }
    const target = other ? record(await read(Routes.channel(destination))) : room;
    if (target?.id !== destination || target.type !== ChannelType.GuildText ||
        !isId(target.guild_id) || !acceptsCommunity(account, target.guild_id)) unavailable();
    if (target.guild_id !== guildId) {
      // Room overwrites and roles are guild-local. Never evaluate the source
      // room with a destination membership (even for the same requester).
      const remote = await accessFor(target.guild_id);
      if (!remote.visible(target)) unavailable();
      return findMember(target.guild_id, target, remote.guild, query.name, request, target, read);
    }
    if (!visible(target)) unavailable();
    return findMember(guildId, target, guild, query.name, request, room, read);
  }

  if (action === "channel-info") {
    const id = room.parent_id;
    let parent: Row | undefined;
    if (isId(id) && accepted(id)) {
      const category = record(await read(Routes.channel(id), true));
      if (category?.id === id && category.guild_id === guildId &&
          category.type === ChannelType.GuildCategory && visible(category)) parent = category;
    }
    return { guildId, channel: channelInfo(room, parent) };
  }

  // Numeric ID lookups do not need a member list or a global user lookup.
  if (!Array.isArray(guild.roles)) unavailable();
  const roles = guild.roles.map(roleInfo);
  const byId = new Map(roles.map(role => [role.id, role]));
  if (action === "role-info") {
    if (roleId === undefined) return { guildId, roles };
    return { guildId, role: byId.get(roleId) ?? unavailable() };
  }
  if (action !== "member-info" || !isId(userId)) unavailable();
  const member = record(userId === bot.id ? self : userId === senderId ? requester :
    await read(Routes.guildMember(guildId, userId)));
  const user = record(member?.user);
  if (!member || (member.guild_id != null && member.guild_id !== guildId) ||
      user?.id !== userId || typeof user.username !== "string" || !Array.isArray(member.roles)) unavailable();
  return { guildId, member: {
    id: userId, username: user.username,
    ...(typeof member.nick === "string" && { nick: member.nick }),
    roles: member.roles.map(id => {
      const role = byId.get(id) ?? unavailable();
      return { id: role.id, name: role.name };
    }),
  } };
}
