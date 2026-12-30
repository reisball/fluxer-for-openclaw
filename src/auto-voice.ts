import { untilAborted } from "./abortable-wait.ts";
import { behaviorOverrides } from "./behavior.ts";
import type { Account } from "./channel.ts";
import type { Roster } from "./meeting-occupancy.ts";
import { callSettings, createCall, type Bridge } from "./share-call.ts";
import { voiceBridge } from "./share-media.ts";
import type { ActiveShare } from "./share-tool.ts";
import type { Transport } from "./transport.ts";

type Run = {
  account: Account;
  share?: ActiveShare;
  voiceConnected?: (call: ActiveShare["call"]) => void;
};

// An occupancy transition and a native transcript start may arrive in either
// order. Share the in-flight join, not a second connection or a tool session.
export function autoJoinRoom(run: Run, transport: Transport, roster: Roster,
  current: () => Account | undefined, warn: (event: string) => void, bridge?: Bridge) {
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
  let meeting: AbortSignal | undefined;
  const existingCall = () => run.share?.call;
  let joining: Promise<ActiveShare["call"]> | undefined;
  async function connect() {
    check();
    if (run.share) return run.share.call;
    const startup = AbortSignal.any([transport.signal, AbortSignal.timeout(55_000)]);
    const info = await untilAborted(startup, async () => transport.resolveCommunityChannelMetadata?.(channelId, guildId));
    check();
    if (info?.kind !== "voice") throw new Error("Expected a voice room");
    const existing = existingCall();
    if (existing) return existing;
    if (!occupied && (!meeting || meeting.aborted)) throw new Error("Voice room emptied");
    const voice = behaviorOverrides(account.behaviorConfig, { guildId, channelId, metadata: info }).voice;
    const call = createCall(transport.voiceGateway!(), transport.botId,
      { ...policy, screenShare: false, video: undefined }, transport.signal,
      bridge ?? voiceBridge(), check, confirmed => {
        if (run.share?.call === call) run.share = undefined;
        if (!confirmed) warn("fluxer_voice_cleanup_unconfirmed");
      }, undefined, { ...voice, leaveWhenAlone: true }, human);
    run.share = { call, automatic: true };
    await call.run("join", check, startup);
    run.voiceConnected?.(call);
    return call;
  }
  function join() {
    return joining ??= connect().finally(() => { joining = undefined; meeting = undefined; });
  }
  roster.subscribe({
    onOccupied() {
      occupied = true;
      void join().catch(() => { if (occupied && !transport.signal.aborted) warn("voice_auto_join_failed"); });
    },
    // LiveKit's verified audience and aloneTimeoutSeconds own actual leave.
    onEmpty() { occupied = false; },
  }, transport.botId, human, transport.signal);
  return (startup: AbortSignal) => {
    meeting = startup;
    return join();
  };
}
