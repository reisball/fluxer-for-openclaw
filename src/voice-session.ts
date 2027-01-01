import { ChannelType, PermissionFlags, Routes } from "@fluxerjs/core";
import { channelPermissions } from "./channel-permissions.ts";
import { acceptsAgentBinding, acceptsChannel, acceptsCommunitySender, accountConversationSessionKey,
  isId, resolveChannelAccount, type Account } from "./channel.ts";
import { channel, channelNameFromHandle } from "./identity.ts";
import { callSettings, speakers, type ShareConfig } from "./share-call.ts";
import { permissionBits, record, type Transport } from "./transport.ts";

type Config = Parameters<typeof accountConversationSessionKey>[0];
type Read = (path: string) => Promise<unknown>;
export type VoiceSession = {
  channelId: string;
  sessionKey: string;
  check(): void;
  verify(): Promise<void>;
};

function unavailable(): never {
  throw new Error("Cannot continue this text session in the configured voice room");
}

// Room chat can remain visible to people who aren't in LiveKit. Within
// one guild, equal view/history overwrites apply to the same base roles.
// Ignore unrelated differences such as Connect or Speak.
function visibility(room: Record<string, unknown>) {
  if (!Array.isArray(room.permission_overwrites)) unavailable();
  const mask = PermissionFlags.ViewChannel | PermissionFlags.ReadMessageHistory;
  const rules: string[] = [];
  for (const raw of room.permission_overwrites) {
    const rule = record(raw);
    const allow = permissionBits(rule?.allow);
    const deny = permissionBits(rule?.deny);
    if (!rule || !isId(rule.id) || allow === undefined || deny === undefined) unavailable();
    if ((allow | deny) & mask) rules.push([rule.type, rule.id, allow & mask, deny & mask].join(":"));
  }
  return rules.sort().join(",");
}

export async function inspectVoiceSession(policy: ShareConfig, source: string, bot: string, read: Read) {
  const { guildId, channelId } = policy;
  const rows = await read(Routes.guildChannels(guildId));
  if (!Array.isArray(rows)) unavailable();
  const rooms = rows.map(record).filter(r => r && r.guild_id === guildId && isId(r.id));
  const voice = rooms.find(r => r?.id === channelId);
  const target = /^<#([1-9][0-9]{0,19})>$/.exec(source)?.[1] ?? source;
  const name = channelNameFromHandle(source) ?? source;
  const matches = rooms.filter(r => r?.type === ChannelType.GuildText &&
    (isId(target) ? r.id === target : r.name === name));
  const text = matches[0];
  if (!voice || voice.type !== ChannelType.GuildVoice || matches.length !== 1 || !text ||
      !isId(text.id) || visibility(voice) !== visibility(text)) unavailable();

  const guild = record(await read(Routes.guild(guildId)));
  if (!guild || guild.id !== guildId) unavailable();
  if (guild.roles === undefined) guild.roles = await read(Routes.guildRoles(guildId));
  const required = PermissionFlags.ViewChannel | PermissionFlags.ReadMessageHistory;
  await Promise.all([bot, ...speakers(policy)].map(async id => {
    const member = record(await read(id === bot ? Routes.guildMemberMe(guildId) : Routes.guildMember(guildId, id)));
    const access = channelPermissions(guildId, id, guild, member);
    const rights = access?.(text);
    if (!rights?.permissions.has(required) || !access?.(voice)?.permissions.has(PermissionFlags.ViewChannel) ||
        (id !== bot && (record(member?.user)?.bot === true || rights.muted ||
          !rights.permissions.has(PermissionFlags.SendMessages)))) unavailable();
  }));
  return text.id;
}

// The session owning the controls never changes. Only speech uses the
// invited session. Neither the command nor the model supplies a session key.
export async function inviteVoiceSession(source: string, controlKey: string, config: () => Config,
  account: Account, policy: ShareConfig, transport: Transport): Promise<VoiceSession> {
  const { agentId, guildId, channelId } = policy;
  const ids = account.voiceCall?.textSessionChannels;
  const users = speakers(policy);
  if (!Array.isArray(ids) || !ids.length || !ids.every(isId) || !users.length || users.includes(transport.botId) ||
      !source.trim() || !transport.voiceSessionSource) unavailable();
  const cfg = config();
  const { resolveAgentRoute } = await import("openclaw/plugin-sdk/routing");
  const key = (id: string) => accountConversationSessionKey(cfg, account, agentId, id);
  const here = source === "here";
  const candidates = here ? await Promise.all(ids.map(async id => await key(id) === controlKey ? id : undefined)) : [];
  const requested = here ? candidates.find(Boolean) : source;
  if (!requested || (!here && await key(channelId) !== controlKey)) unavailable();
  const textId = await transport.voiceSessionSource(policy, requested);
  if (!ids.includes(textId) || textId === channelId || (here && textId !== requested)) unavailable();
  const sessionKey = await key(textId);
  function check() {
    const current = config();
    const active = resolveChannelAccount(current, account.accountId);
    const allowed = active.voiceCall?.textSessionChannels;
    if (!Array.isArray(allowed) || !allowed.includes(textId) || active.origin !== account.origin ||
        active.token !== account.token || JSON.stringify(callSettings(active, agentId)) !== JSON.stringify(policy)) unavailable();
    for (const id of [channelId, textId]) {
      const route = resolveAgentRoute({ cfg: current, channel, accountId: account.accountId,
        guildId, peer: { kind: "channel", id } });
      if (!acceptsChannel(active, id) || !acceptsAgentBinding(active, route) || route.agentId !== agentId ||
          users.some(user => !acceptsCommunitySender(active, id, user))) unavailable();
    }
  }
  check();
  return { channelId: textId, sessionKey, check, async verify() {
    check();
    if (await transport.voiceSessionSource?.(policy, textId) !== textId) unavailable();
    check();
  } };
}
