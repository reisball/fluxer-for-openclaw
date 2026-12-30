import type { TranscriptOccupancyWatchRequest, TranscriptSourceProvider } from "./meeting-types.ts";
import { setTimeout as sleep } from "node:timers/promises";
import { defaultAccountId, isId } from "./channel.ts";
import type { IsHuman } from "./share-audience.ts";

type Config = NonNullable<TranscriptOccupancyWatchRequest["cfg"]>;
type Watch = NonNullable<TranscriptSourceProvider["watchOccupancy"]>;
type Target = { accountId: string; guildId: string; channelId: string };
type Wire = Record<string, unknown>;
function object(value: unknown): Wire | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Wire;
}

// A failed member lookup can be transient. Retry once while this exact
// connection is present, never treat an unknown identity as a human.
export async function resolveMeetingMember(verify: IsHuman, user: string, signal: AbortSignal) {
  const human = await verify(user, signal).catch(() => undefined);
  if (human !== undefined || signal.aborted) return human;
  await sleep(1000, undefined, { signal });
  signal.throwIfAborted();
  return verify(user, signal);
}

// A configured conversation may also use this roster without a transcript source.
// OpenClaw owns auto-start, empty-room grace, resume and shutdown policy.
export function watchesRoom(cfg: Config, target?: Target) {
  return cfg.transcripts?.enabled !== false && cfg.transcripts?.autoStart?.some(rule =>
    rule.providerId === "fluxer-voice" && rule.whenOccupied === true && (!target ||
      ((rule.accountId ?? defaultAccountId(cfg)) === target.accountId &&
        rule.guildId === target.guildId && rule.channelId === target.channelId))) === true;
}

export type Presence = "unknown" | "empty" | "occupied";

export function meetingRoster({ guildId, channelId }: Target) {
  const members = new Map<string, Set<string>>();
  const listeners = new Set<() => void>();
  let online = false;
  let snapshotKnown = true;
  function update(data: unknown, snapshot = false) {
    const d = object(data);
    if (!d || (!snapshot && d.guild_id !== guildId) || (snapshot && d.guild_id != null && d.guild_id !== guildId) ||
        typeof d.user_id !== "string" || !isId(d.user_id) ||
        (d.channel_id !== null && typeof d.channel_id !== "string")) return;
    const user = d.user_id;
    const connection = typeof d.connection_id === "string" ? d.connection_id : "";
    const devices = members.get(user) ?? new Set<string>();
    if (d.channel_id === channelId) {
      devices.add(connection);
      members.set(user, devices);
    } else {
      if (!connection) devices.clear();
      else { devices.delete(connection); devices.delete(""); }
      if (!devices.size) members.delete(user);
    }
  }
  function guild(data: unknown) {
    const d = object(data);
    if (d?.id !== guildId) return;
    members.clear();
    const states = d.unavailable !== true && Array.isArray(d.voice_states) ? d.voice_states : undefined;
    snapshotKnown = !!states;
    if (states) for (const state of states) update(state, true);
  }
  function changed() { for (const refresh of listeners) refresh(); }
  return {
    dispatch(event: string, data: unknown) {
      const d = object(data);
      if (event === "READY") {
        members.clear();
        snapshotKnown = false;
        if (Array.isArray(d?.guilds)) for (const row of d.guilds) guild(row);
      } else if (event === "GUILD_CREATE") guild(d);
      else if (event === "GUILD_DELETE" && d?.id === guildId) { members.clear(); snapshotKnown = false; }
      else if (event === "VOICE_STATE_UPDATE" && d?.guild_id === guildId) update(d);
      else return;
      changed();
    },
    ready(value: boolean) {
      online = value;
      changed();
    },
    subscribe(request: Pick<TranscriptOccupancyWatchRequest, "onOccupied" | "onEmpty" | "abortSignal"> & { onUnknown?(): void }, bot: string, verify: IsHuman, lifetime: AbortSignal) {
      const signal = request.abortSignal ? AbortSignal.any([lifetime, request.abortSignal]) : lifetime;
      signal.throwIfAborted();
      const tracked = new Map<string, { controller: AbortController; human?: boolean }>();
      let previous: Presence | undefined;
      let stopped = false;
      function report() {
        if (stopped || signal.aborted) return;
        const people = [...tracked.values()];
        const empty = online && snapshotKnown && people.every(p => p.human === false);
        // The native two-state watcher needs only eligibility, not vacancy.
        const presence = people.some(p => p.human) ? "occupied" : empty || !request.onUnknown ? "empty" : "unknown";
        if (previous === presence) return;
        previous = presence;
        if (presence === "occupied") request.onOccupied();
        else if (presence === "empty") request.onEmpty();
        else request.onUnknown?.();
      }
      function refresh() {
        for (const [user, entry] of tracked) {
          if (!online || !members.has(user)) { tracked.delete(user); entry.controller.abort(); }
        }
        if (online) for (const user of members.keys()) {
          if (user === bot || tracked.has(user)) continue;
          const controller = new AbortController();
          const entry: { controller: AbortController; human?: boolean } = { controller };
          tracked.set(user, entry);
          void resolveMeetingMember(verify, user, controller.signal).then(result => {
            if (controller.signal.aborted) return;
            entry.human = result;
            report();
          }).catch(() => { /* An unknown account cannot start a meeting. */ });
        }
        report();
      }
      function stop() {
        stopped = true;
        listeners.delete(refresh);
        signal.removeEventListener("abort", stop);
        for (const entry of tracked.values()) entry.controller.abort();
        tracked.clear();
      }
      signal.addEventListener("abort", stop, { once: true });
      listeners.add(refresh);
      refresh();
      return { stop };
    },
  };
}

export type Roster = ReturnType<typeof meetingRoster>;
export async function awaitAccount<R extends { ready: boolean; transport?: unknown }>(
  lookup: () => R | undefined, request: Pick<Parameters<Watch>[0], "startupWaitMs" | "abortSignal">,
) {
  const until = Date.now() + (request.startupWaitMs ?? 0);
  while (!request.abortSignal?.aborted) {
    const run = lookup();
    if (run?.ready && run.transport) return run;
    if (Date.now() >= until) return;
    try { await sleep(Math.min(100, until - Date.now()), undefined, { signal: request.abortSignal }); }
    catch { return; }
  }
}
