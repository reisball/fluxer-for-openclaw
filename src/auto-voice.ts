import { untilAborted } from "./abortable-wait.ts";
import { behaviorOverrides } from "./behavior.ts";
import type { Account } from "./channel.ts";
import type { Roster } from "./meeting-occupancy.ts";
import { callSettings, createCall, type Bridge } from "./share-call.ts";
import { voiceBridge } from "./share-media.ts";
import type { ActiveShare } from "./share-tool.ts";
import type { Transport } from "./transport.ts";

export type AutoJoin = {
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
  let occupied = false;
  // Gateway presence can precede LiveKit's participant event. Remember only
  // a new occupancy edge absorbed by the old automatic call, not its first join.
  let returningTo: ActiveShare["call"] | undefined;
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
    if (!occupied && (!meeting || meeting.aborted)) throw new Error("Voice room emptied");
    const voice = behaviorOverrides(account.behaviorConfig, { guildId, channelId, metadata: info }).voice;
    const call = createCall(transport.voiceGateway!(), transport.botId,
      { ...policy, screenShare: false, video: undefined }, transport.signal,
      bridge ?? voiceBridge(), check, (confirmed, reason) => {
        if (run.share?.call === call) run.share = undefined;
        if (!confirmed) warn("fluxer_voice_cleanup_unconfirmed");
        if (returningTo === call) {
          returningTo = undefined;
          // Consume the edge once. Never undo an owner leave or a failure.
          if (confirmed && reason === "empty" && occupied) joinOccupied();
        }
      }, undefined, { ...voice, leaveWhenAlone: true }, human);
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
      if (!signal.aborted && occupied && !transport.signal.aborted) warn("voice_auto_join_failed");
    });
  }
  const watch = roster.subscribe({
    onOccupied() {
      occupied = true;
      if (run.share?.automatic && !run.share.call.signal.aborted) returningTo = run.share.call;
      joinOccupied();
    },
    // LiveKit's verified audience and aloneTimeoutSeconds own actual leave.
    onEmpty() { occupied = false; returningTo = undefined; },
  }, transport.botId, human, transport.signal);
  return {
    join(startup) {
      if (watch.held) throw new Error("Owner left this voice room");
      meeting = startup;
      return join();
    },
    cancel() {
      // Cancel before awaiting the shared disconnect. Neither a remembered
      // return nor a waiter on the old call may outlive the owner's leave.
      watch.holdUntilEmpty();
      returningTo = undefined;
      attempt.abort();
      attempt = new AbortController();
      joining = undefined;
      meeting = undefined;
    },
  };
}
