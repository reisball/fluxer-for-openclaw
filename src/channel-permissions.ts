import { Client, Guild, GuildChannel, GuildMember, OverwriteType, PermissionFlags } from "@fluxerjs/core";
import { isId } from "./channel.ts";
import { permissionBits, record } from "./transport.ts";

type ChannelData = ConstructorParameters<typeof GuildChannel>[1];
type Overwrite = NonNullable<ChannelData["permission_overwrites"]>[number];

// The SDK applies overwrites in array order. Fluxer combines all matching
// roles (allows win) between the everyone and member overwrites.
// https://docs.fluxer.com/http-api/permissions/
export function orderedOverwrites(value: unknown, guildId: string, botId: string, roles: Set<string>) {
  if (!Array.isArray(value)) return;
  const seen = new Set<string>();
  let everyone: Overwrite | undefined;
  let member: Overwrite | undefined;
  let combined: Overwrite | undefined;
  for (const raw of value) {
    const entry = record(raw);
    if (!entry || !isId(entry.id) || seen.has(entry.id)) return;
    seen.add(entry.id);
    const { id, type } = entry;
    const allow = permissionBits(entry.allow);
    const deny = permissionBits(entry.deny);
    if (allow === undefined || deny === undefined || (allow & deny) !== 0n) return;
    if (type !== OverwriteType.Role && type !== OverwriteType.Member) return;
    const rule = { id, type, allow: String(allow), deny: String(deny) };
    if (type === OverwriteType.Member) {
      if (id === botId) member = rule;
    } else if (id === guildId) everyone = rule;
    else if (roles.has(id)) {
      combined ??= { id, type, allow: "0", deny: "0" };
      combined.allow = String(BigInt(combined.allow) | allow);
      combined.deny = String(BigInt(combined.deny) | deny);
    }
  }
  return [everyone, combined, member].filter((rule): rule is Overwrite => !!rule);
}

// Hydrate only the SDK objects needed by permissionsIn. The client never
// receives a token, logs in, or fetches missing data from its own REST API.
export function guildPermissions(guildId: string, botId: string, guildData: unknown, memberData: unknown) {
  const data = record(guildData);
  const member = record(memberData);
  if (data?.id !== guildId || !isId(data.owner_id) || !Array.isArray(data.roles) ||
      !member || record(member.user)?.id !== botId || !Array.isArray(member.roles) ||
      !member.roles.every(isId) || (member.guild_id != null && member.guild_id !== guildId)) return;
  const roles = new Set<string>([guildId, ...member.roles]);
  const found = new Set<string>();
  for (const role of data.roles) {
    if (!isId(role?.id) || found.has(role.id) || permissionBits(role.permissions) === undefined) return;
    found.add(role.id);
  }
  if ([...roles].some(id => !found.has(id))) return;
  const timeout = member.communication_disabled_until;
  if (timeout != null && (typeof timeout !== "string" || !Number.isFinite(Date.parse(timeout)))) return;
  const client = new Client();
  const guild = new Guild(client, { id: guildId, owner_id: data.owner_id, roles: data.roles });
  const bot = new GuildMember(client, {
    ...member, roles: [...roles],
  } as ConstructorParameters<typeof GuildMember>[1], guild);
  return (channel: Record<string, unknown>) => {
    const overwrites = orderedOverwrites(channel.permission_overwrites, guildId, botId, roles);
    if (!overwrites) return "incomplete";
    const permissions = bot.permissionsIn(new GuildChannel(client, {
      id: channel.id, type: channel.type, guild_id: guildId, permission_overwrites: overwrites,
    } as ChannelData));
    if (!permissions.has(PermissionFlags.ViewChannel)) return "cannot_view";
    if (!permissions.has(PermissionFlags.SendMessages)) return "cannot_send";
    if (bot.communicationDisabledUntil && bot.communicationDisabledUntil.getTime() > Date.now()) return "muted";
    return "allowed";
  };
}
