import { ChannelType, GuildOperations, PermissionFlags, Routes } from "@fluxerjs/core";
import {
  acceptsChannel, acceptsCommunity, configurationError, isId, listAccountIds,
  normalizeTarget, resolveChannelAccount, type Account,
} from "./channel.ts";
import { channelNameFromHandle, requestedRoom, targetPrefix } from "./identity.ts";
import { orderedOverwrites } from "./channel-permissions.ts";
import { createStatusReader, permissionBits } from "./transport.ts";

type Kind = "user" | "group";
type Entry = { kind: Kind; id: string; name: string; handle: string };
type Context = { cfg: unknown; accountId?: string | null };
type Read = (route: string) => Promise<unknown>;
type Row = Record<string, unknown>;

// A partial search could turn two matches into one. Abort the whole lookup
// rather than returning a prefix on a timeout or incomplete provider data.
function unavailable(): never {
  throw new Error("Fluxer directory unavailable; use an explicit ID");
}
function row(value: unknown): Row {
  if (!value || typeof value !== "object" || Array.isArray(value)) unavailable();
  return value as Row;
}
function rows(value: unknown) {
  if (!Array.isArray(value)) unavailable();
  return value.map(row);
}
function label(value: unknown) {
  if (typeof value !== "string" || !value.trim()) unavailable();
  return value;
}

async function peers(read: Read, recipients: string[]): Promise<Entry[]> {
  const self = row(await read(Routes.currentUser())).id;
  if (!isId(self)) unavailable();
  const result: Entry[] = [];
  for (const id of new Set(recipients)) {
    if (id === self) continue;
    const user = row(await read(Routes.user(id)));
    if (user.id !== id) unavailable();
    const name = label(user.username);
    result.push({ kind: "user", id: "user:" + id, name, handle: "@" + name });
  }
  return result;
}

// Guild permissions already include the bot's roles. Apply channel overrides
// by precedence, not wire order: everyone, combined roles, member.
function writable(guild: Row, member: Row, channel: Row) {
  const self = row(member.user).id;
  const roles = member.roles;
  if (!isId(self) || !Array.isArray(roles) || !roles.every(isId)) unavailable();
  if (member.communication_disabled_until != null) {
    const until = Date.parse(label(member.communication_disabled_until));
    if (!Number.isFinite(until)) unavailable();
    if (until > Date.now()) return false;
  }
  if (guild.owner_id === self) return true;
  let bits = permissionBits(guild.permissions) ?? unavailable();
  if (bits & PermissionFlags.Administrator) return true;
  const rules = orderedOverwrites(channel.permission_overwrites, guild.id as string, self, new Set(roles));
  if (!rules) unavailable();
  for (const rule of rules) bits = (bits & ~BigInt(rule.deny)) | BigInt(rule.allow);
  const required = PermissionFlags.ViewChannel | PermissionFlags.SendMessages;
  return (bits & required) === required;
}

async function groups(read: Read, account: Account, names?: string[]): Promise<Entry[]> {
  const result: Entry[] = [];
  let after: string | undefined;
  for (;;) {
    const page = rows(await read(Routes.currentUserGuilds() + "?limit=200" + (after ? "&after=" + after : "")));
    for (const guild of page) {
      const id = guild.id;
      if (!isId(id) || (after && BigInt(id) <= BigInt(after))) unavailable();
      after = id;
      if (names && typeof guild.name === "string") names.push(guild.name);
      if (!acceptsCommunity(account, id)) continue;
      const disabled = guild.disabled_operations ?? 0;
      if (typeof disabled !== "number") unavailable();
      if (disabled & GuildOperations.SendMessage) continue;
      const member = row(await read(Routes.guildMemberMe(id)));
      for (const channel of rows(await read(Routes.guildChannels(id)))) {
        if (channel.type !== ChannelType.GuildText) continue;
        if (!isId(channel.id) || channel.guild_id !== id) unavailable();
        if (!acceptsChannel(account, channel.id) || !writable(guild, member, channel)) continue;
        const name = label(channel.name);
        result.push({ kind: "group", id: channel.id, name, handle: label(guild.name) + "/#" + name });
      }
    }
    if (!page.length) return result;
  }
}

async function entries(ctx: Context, kind: Kind, names?: string[]): Promise<{ items: Entry[]; miss?: string }> {
  const ids = listAccountIds(ctx.cfg);
  const account = resolveChannelAccount(ctx.cfg, ctx.accountId ?? (ids.length === 1 ? ids[0] : undefined));
  if (!account.enabled || configurationError(account)) return { items: [] };
  const key = kind === "user" ? "dms" : "channels";
  if (!account.directory[key]) {
    return { items: [], miss: `Fluxer plugin: name lookup is disabled (directory.${key}).` };
  }
  if (kind === "user" && !account.outboundDmRecipients.length) {
    return { items: [], miss: "Fluxer plugin: DM lookup requires approved recipients (dm.outboundRecipients)." };
  }
  // Directory resolution has no requester identity. A filtered match must
  // be indistinguishable from an absent name, even for qualified handles.
  const miss = kind === "user"
    ? "No match among approved DM recipients. Check the exact username or recipient access."
    : "No match among allowed, writable channels. Check the name, plugin scope and bot permissions.";
  return { items: await readDirectory(account, kind, names), miss };
}

// A setup-time read does not opt the account into runtime directory lookups.
export function listSetupChannels(account: Account) {
  return readDirectory(account, "group");
}

async function readDirectory(account: Account, kind: Kind, names?: string[]) {
  let diagnostic: string | undefined;
  try {
    const request = createStatusReader(account.origin, account.token!);
    const signal = AbortSignal.timeout(15_000);
    const read: Read = async route => {
      const result = await request(route, signal);
      // Discovery is public; no credentials or directory request have been sent yet.
      if ("discovery" in result) diagnostic = `Public instance discovery failed (HTTP ${result.status}).`;
      else if (result.status === 403) diagnostic = "Fluxer denied a directory request (HTTP 403).";
      else if (result.status === 401) diagnostic = "Fluxer rejected directory authentication (HTTP 401).";
      if (result.status !== 200) unavailable();
      return result.data;
    };
    return kind === "user" ? await peers(read, account.outboundDmRecipients) : await groups(read, account, names);
  } catch {
    if (diagnostic) throw new Error("Fluxer directory unavailable: " + diagnostic);
    unavailable();
  }
}

function list(kind: Kind) {
  return async (ctx: Context & { query?: string | null; limit?: number | null }) => {
    // Core caches directory queries and accepts substrings before calling
    // resolveTarget. Only expose unfiltered listings here. Name lookups use
    // the uncached resolver below, including on a cached directory miss.
    if (ctx.query != null) return [];
    const { items } = await entries(ctx, kind);
    return items.slice(0, ctx.limit ?? items.length);
  };
}
// Plain listings also feed cross-context send markers. Those must never
// depend on live lookups or disclose a source name in another conversation.
export const directory = {
  listGroups: async () => [],
  listPeers: async () => [],
  listGroupsLive: list("group"),
  listPeersLive: list("user"),
};

function native(input: string) {
  const trimmed = input.trim();
  return trimmed.startsWith(targetPrefix) ? trimmed.slice(targetPrefix.length) : trimmed;
}

function matches(all: Entry[], input: string) {
  const key = input.toLowerCase();
  const short = channelNameFromHandle(key);
  // Handles already include the @username or the full Community/#channel.
  return all.filter(({ name, handle, kind }) => handle.toLowerCase() === key ||
    (kind === "group" && short !== undefined && name.toLowerCase() === short));
}

// Use one snapshot for both the name boundary and exact, writable handle.
export async function resolveRequestedRoom(ctx: Context, body: string) {
  const names: string[] = [];
  const { items, miss } = await entries(ctx, "group", names);
  if (!items.length && miss) throw new Error(miss);
  const handle = requestedRoom(body, names);
  if (!handle) return;
  const found = items.filter(item => item.handle.toLowerCase() === handle);
  return found.length === 1 ? found[0].id : undefined;
}

export const resolver = {
  async resolveTargets(ctx: Context & { inputs: string[]; kind: Kind }) {
    const { items: all, miss } = await entries(ctx, ctx.kind);
    return ctx.inputs.map(input => {
      const raw = native(input);
      const id = ctx.kind === "user" && isId(raw) ? "user:" + raw : normalizeTarget(input.trim());
      const prefix = ctx.kind === "user" ? "@" : "#";
      const found = id ? all.filter(entry => entry.id === id)
        : matches(all, raw.startsWith(prefix) || raw.includes("/#") ? raw : prefix + raw);
      if (found.length !== 1) return { input, resolved: false, note: found.length ? "Ambiguous; use an ID" : miss ?? "No match" };
      return { input, resolved: true, id: found[0].id, name: found[0].name };
    });
  },
};

type NamedTarget = Context & { input: string; preferredKind?: string };

// OpenClaw replaces null with its generic unknown-target error. Only claim
// recognized names here; the poll adapter still validates all aliases itself.
export function resolveMessageTarget(ctx: NamedTarget) {
  return resolveNamedTarget(ctx, { explainMiss: true });
}

export async function resolveNamedTarget(ctx: NamedTarget, options?: { explainMiss: boolean }) {
  const input = native(ctx.input);
  if (normalizeTarget(ctx.input) || !input) return null;
  const user = input.startsWith("@");
  if (!user && !input.startsWith("#") && !input.includes("/#")) return null;
  if (ctx.preferredKind && (ctx.preferredKind === "user") !== user) return null;
  const kind = user ? "user" : "group";
  const { items, miss } = await entries(ctx, kind);
  const found = matches(items, input);
  if (found.length > 1) throw new Error("Ambiguous Fluxer destination; specify a community or an explicit ID");
  if (!found.length) {
    if (miss && options?.explainMiss) throw new Error(miss);
    return null;
  }
  return { to: found[0].id, kind, display: found[0].handle, source: "directory" as const };
}
