import { untilAborted } from "./abortable-wait.ts";
import { behaviorOverrides } from "./behavior.ts";
import type { Account } from "./channel.ts";
import type { Presence, Roster } from "./meeting-occupancy.ts";
import { callSettings, createCall, type Bridge } from "./share-call.ts";
import { voiceBridge } from "./share-media.ts";
import type { ActiveShare } from "./share-tool.ts";
import type { Transport } from "./transport.ts";

export type AutoJoin = {
  readonly signal: AbortSignal;
  readonly paused: boolean;
  watch(update: (occupied: boolean) => void): { stop(): void };
  join(startup: AbortSignal): Promise<ActiveShare["call"]>;
  cancel(): void;
};
type Run = {
  account: Account;
  share?: ActiveShare;
  voiceConnected?: (call: ActiveShare["call"]) => void;
};

// An occupancy transition and a native transcript start may arrive in either
// order. Share the in-flight join, not a second connection or a tool session.
export function autoJoinRoom(run: Run, transport: Transport, roster: Roster,
  current: () => Account | undefined, warn: (event: string) => void, bridge?: Bridge): AutoJoin | undefined {
  const { account } = run;
  const settings = callSettings(account, account.voiceCall?.agentId);
  if (!settings || account.voiceCall?.autoJoin !== true || !transport.voiceGateway || !transport.voiceHuman) return;
  const policy = settings;
  const { guildId, channelId } = policy;
  const human = (user: string, signal: AbortSignal, display?: (name: string) => void) =>
    transport.voiceHuman!(guildId, user, signal, display);
  const check = () => {
    const active = current();
    if (transport.signal.aborted || active?.voiceCall?.autoJoin !== true ||
        active.origin !== account.origin || active.token !== account.token ||
        JSON.stringify(callSettings(active, policy.agentId)) !== JSON.stringify(policy)) {
      throw new Error("Automatic voice authorization changed");
    }
  };
  // One decision for both consumers. A missing roster is not a vacancy.
  // Each occupied visit can cause at most one return after an old call ends.
  let room: { state: Presence | "paused" } = { state: "unknown" };
  const watchers = new Set<(occupied: boolean) => void>();
  function transition(next: Presence | "paused") {
    if (next === room.state || (room.state === "paused" && next !== "empty")) return;
    room = { state: next };
    if (next === "occupied") joinOccupied();
    for (const update of watchers) update(next === "occupied");
  }
  let attempt = new AbortController();
  let meeting: AbortSignal | undefined;
  const existingCall = () => run.share?.call;
  let joining: Promise<ActiveShare["call"]> | undefined;
  async function connect(signal: AbortSignal) {
    check();
    const previous = existingCall();
    if (previous?.signal.aborted) {
      // leave() shares the pending cleanup, including the gateway ACK.
      if (!await previous.leave()) throw new Error("Fluxer departure unconfirmed");
      signal.throwIfAborted();
      check();
    }
    if (run.share) return run.share.call;
    const startup = AbortSignal.any([signal, transport.signal, AbortSignal.timeout(55_000)]);
    const info = await untilAborted(startup, async () => transport.resolveCommunityChannelMetadata?.(channelId, guildId));
    check();
    startup.throwIfAborted();
    if (info?.kind !== "voice") throw new Error("Expected a voice room");
    const existing = existingCall();
    if (existing) return existing;
    if (room.state !== "occupied" && (!meeting || meeting.aborted)) throw new Error("Voice room emptied");
    const voice = behaviorOverrides(account.behaviorConfig, { guildId, channelId, metadata: info }).voice;
    const visit = room;
    const call = createCall(transport.voiceGateway!(), transport.botId,
      { ...policy, screenShare: false, video: undefined }, transport.signal,
      bridge ?? voiceBridge(), check, confirmed => {
        if (run.share?.call === call) run.share = undefined;
        if (!confirmed) warn("fluxer_voice_cleanup_unconfirmed");
      }, undefined, { ...voice, leaveWhenAlone: true }, human, () => {
        // LiveKit's empty grace expired. A newer verified visit can arrive
        // before its media participant does. Reuse the same in-flight join.
        void call.leave().then(confirmed => {
          if (confirmed && room !== visit && room.state === "occupied") joinOccupied();
        });
      });
    run.share = { call, automatic: true };
    await call.run("join", check, startup);
    signal.throwIfAborted();
    run.voiceConnected?.(call);
    return call;
  }
  function join() {
    const { signal } = attempt;
    return joining ??= connect(signal).finally(() => {
      if (!signal.aborted) { joining = undefined; meeting = undefined; }
    });
  }
  function joinOccupied() {
    const { signal } = attempt;
    void join().catch(() => {
      if (!signal.aborted && room.state === "occupied" && !transport.signal.aborted) warn("voice_auto_join_failed");
    });
  }
  roster.subscribe({
    onOccupied: () => transition("occupied"),
    onEmpty: () => transition("empty"),
    onUnknown: () => transition("unknown"),
  }, transport.botId, human, transport.signal);
  return {
    get signal() { return attempt.signal; },
    get paused() { return room.state === "paused"; },
    watch(update) {
      watchers.add(update);
      update(room.state === "occupied");
      return { stop() { watchers.delete(update); } };
    },
    join(startup) {
      meeting = startup;
      return join();
    },
    cancel() {
      // Withdraw occupancy before ending capture so Core cancels its retry.
      if (room.state !== "empty") transition("paused");
      attempt.abort();
      attempt = new AbortController();
      joining = undefined;
      meeting = undefined;
    },
  };
}
