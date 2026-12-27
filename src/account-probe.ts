import { ChannelType, Routes } from "@fluxerjs/core";
import type { ChannelAccountSnapshot, ChannelStatusIssue } from "openclaw/plugin-sdk/status-helpers";
import { acceptsCommunity, configurationError, isId, type Account } from "./channel.ts";
import { guildPermissions } from "./channel-permissions.ts";
import { channel } from "./identity.ts";
import { createStatusReader, record, validBotToken } from "./transport.ts";

const reasons = {
  discovery: "Fluxer instance discovery failed before authentication. Check the instance origin.",
  invalid_token: "Invalid bot token format.",
  unauthorized: "Fluxer rejected authentication (HTTP 401). Check the bot token.",
  forbidden: "Fluxer denied access (HTTP 403).",
  missing: "Fluxer could not find the requested resource (HTTP 404).",
  rate_limited: "Fluxer rate limit reached (HTTP 429). Try again later.",
  timeout: "The Fluxer check timed out.",
  unavailable: "The Fluxer API is unavailable. Check the instance and its discovery endpoints.",
  identity: "Fluxer did not return a valid bot identity.",
  inactive: "Account disabled or not configured.",
  no_targets: "No explicit access.channelIds configured.",
  unsupported: "Only community text channels are checked.",
  outside: "Community excluded by access.communityIds.",
  incomplete: "Missing or inconsistent channel, membership or role data.",
  cannot_view: "Missing View Channel permission.",
  cannot_send: "Missing Send Messages permission.",
  muted: "The bot has a communication timeout.",
};
type Reason = keyof typeof reasons;
const denied = (reason: Reason) => reason === "cannot_send" || reason === "cannot_view" || reason === "muted";
export type Probe = { ok: true } | { ok: false; reason: Reason; error: string };
type Result = { channelId: string; result: "allowed" | "denied" | "unchecked"; reason?: Reason };
export type Audit = { ok?: boolean; channels: Result[]; reason?: Reason };
type Reader = ReturnType<typeof createStatusReader>;

// Core passes the probe directly to the audit. Keep the authenticated reader
// and the shared deadline out of the serializable status snapshot.
const contexts = new WeakMap<Probe, { account: Account; botId: string; username?: string; read: Reader; signal: AbortSignal }>();

// Setup can show the verified bot without adding identity to status snapshots.
export function probeIdentity(probe: Probe) {
  const context = contexts.get(probe);
  if (context) return { id: context.botId, username: context.username };
}

function deadline(timeoutMs: number) {
  // Leave time for Core to assemble the snapshot before its own deadline.
  const ms = Math.floor(Math.min(timeoutMs, 10_000) * 0.9);
  return Number.isFinite(ms) && ms > 0 ? AbortSignal.timeout(ms) : AbortSignal.abort();
}

class CheckError extends Error {
  readonly reason: Reason;
  constructor(reason: Reason) {
    super(reasons[reason]);
    this.reason = reason;
  }
}

async function get(read: Reader, path: string, signal: AbortSignal) {
  const response = await read(path, signal);
  signal.throwIfAborted();
  // Instance discovery is public. A rejection there says nothing about the token.
  if ("discovery" in response && response.status !== 429) throw new CheckError("discovery");
  switch (response.status) {
    case 200: return response.data;
    case 401: throw new CheckError("unauthorized");
    case 403: throw new CheckError("forbidden");
    case 404: throw new CheckError("missing");
    case 429: throw new CheckError("rate_limited");
    default: throw new CheckError("unavailable");
  }
}

function failure(error: unknown, signal: AbortSignal): Reason {
  return signal.aborted ? "timeout" : error instanceof CheckError ? error.reason : "unavailable";
}

export async function probeAccount({ account, timeoutMs }: { account: Account; timeoutMs: number }): Promise<Probe> {
  const signal = deadline(timeoutMs);
  try {
    if (!account.enabled || configurationError(account)) throw new CheckError("inactive");
    if (!validBotToken(account.token)) throw new CheckError("invalid_token");
    const read = createStatusReader(account.origin, account.token);
    const bot = record(await get(read, Routes.currentUser(), signal));
    if (!isId(bot?.id) || bot.bot !== true) throw new CheckError("identity");
    const probe = { ok: true } as const;
    contexts.set(probe, { account, botId: bot.id, read, signal,
      username: typeof bot.username === "string" ? bot.username : undefined });
    return probe;
  } catch (error) {
    const reason = failure(error, signal);
    return { ok: false, reason, error: reasons[reason] };
  }
}

export async function auditAccount({ account, timeoutMs, probe, onTarget }: {
  account: Account; timeoutMs: number; probe?: Probe;
  onTarget?: (channelId: string, guildId: string) => void;
}): Promise<Audit | undefined> {
  if (!probe?.ok) return;
  const context = contexts.get(probe);
  if (!context || context.account !== account) return { channels: [], reason: "incomplete" };
  contexts.delete(probe);
  const targets = account.channelIds ?? [];
  if (!targets.length) return { channels: [], reason: "no_targets" };
  const signal = AbortSignal.any([context.signal, deadline(timeoutMs)]);
  const read = (path: string) => get(context.read, path, signal);
  const loadGuild = async (id: string) => {
    const guild = await read(Routes.guild(id));
    const member = await read(Routes.guildMember(id, "@me"));
    return guildPermissions(id, context.botId, guild, member);
  };
  const guilds = new Map<string, ReturnType<typeof loadGuild>>();
  async function check(id: string) {
    const target = record(await read(Routes.channel(id)));
    if (target?.id !== id) return "incomplete";
    if (target.type !== ChannelType.GuildText) return "unsupported";
    const guildId = target.guild_id;
    if (!isId(guildId)) return "incomplete";
    if (!acceptsCommunity(account, guildId)) return "outside";
    onTarget?.(id, guildId);
    if (!guilds.has(guildId)) guilds.set(guildId, loadGuild(guildId));
    const permissions = await guilds.get(guildId);
    return permissions?.(target) ?? "incomplete";
  }
  const channels: Result[] = [];
  let stopped: Reason | undefined;
  for (const channelId of targets) {
    let reason: Reason | "allowed";
    try {
      reason = stopped ?? await check(channelId);
    } catch (error) {
      reason = failure(error, signal);
      if (reason !== "missing" && reason !== "forbidden") stopped = reason;
    }
    if (reason === "allowed") channels.push({ channelId, result: "allowed" });
    else channels.push({ channelId, result: denied(reason) ? "denied" : "unchecked", reason });
  }
  const ok = channels.some(row => row.result === "denied") ? false :
    channels.every(row => row.result === "allowed") ? true : undefined;
  return { ok, channels };
}

export function probeIssues(account: ChannelAccountSnapshot, accountId: string, issues: ChannelStatusIssue[]) {
  const probe = account.probe as Probe | undefined;
  const audit = account.audit as Audit | undefined;
  if (probe?.ok === false && Object.hasOwn(reasons, probe.reason)) {
    const auth = probe.reason === "unauthorized" || probe.reason === "invalid_token";
    issues.push({ channel, accountId, kind: auth ? "auth" : "runtime",
      message: reasons[probe.reason] });
  }
  if (!audit) return;
  if (audit.reason && Object.hasOwn(reasons, audit.reason)) {
    issues.push({ channel, accountId, kind: "permissions", message: "Posting permissions unchecked. " + reasons[audit.reason] });
  }
  if (!Array.isArray(audit.channels)) return;
  const groups = new Map<Reason, string[]>();
  for (const row of audit.channels) {
    if (!row?.reason || !Object.hasOwn(reasons, row.reason) || !isId(row.channelId)) continue;
    const ids = groups.get(row.reason) ?? [];
    ids.push(row.channelId);
    groups.set(row.reason, ids);
  }
  for (const [reason, ids] of groups) {
    const list = ids.slice(0, 5).join(", ") + (ids.length > 5 ? " and " + (ids.length - 5) + " more" : "");
    issues.push({ channel, accountId, kind: "permissions",
      message: "Posting " + (denied(reason) ? "denied" : "unchecked") + " in " + list + ". " + reasons[reason] });
  }
}
