import type { TranscriptSourceProvider, TranscriptStartRequest } from "./meeting-types.ts";
import { accountConversationSessionKey, defaultAccountId, listAccountIds, resolveChannelAccount, type Account } from "./channel.ts";
import { channel } from "./identity.ts";
import { behaviorOverrides } from "./behavior.ts";
import { transcribeVoice } from "./inbound-voice.ts";
import { awaitAccount, watchesRoom, type Roster } from "./meeting-occupancy.ts";
import { emptyRecognition, type MeetingIssue } from "./meeting-issues.ts";
import { meetingChat, meetingOptions } from "./meeting-chat.ts";
import { meetingQueue, type ReportGap } from "./meeting-audio.ts";
import { callSettings, createCall, type Bridge } from "./share-call.ts";
import { voiceBridge } from "./share-media.ts";
import type { ActiveShare } from "./share-tool.ts";
import type { Transport } from "./transport.ts";
import { untilAborted } from "./abortable-wait.ts";

type Config = NonNullable<TranscriptStartRequest["cfg"]>;
type Source = TranscriptStartRequest["session"]["source"];
export type Meeting = {
  source: Source;
  sessionId: string;
  liveCall?: ActiveShare["call"];
  stop?: () => Promise<void>;
};
type Run = {
  autoJoin?: import("./auto-voice.ts").AutoJoin;
  voiceConnected?: (call: ActiveShare["call"]) => void;
  ready: boolean; account: Account; transport?: Transport; share?: ActiveShare; meeting?: Meeting; roster?: Roster;
};
type Dependencies = {
  available?: import("node:events").EventEmitter;
  lookup(id: string): Run | undefined;
  config(): Config;
  warn(event: string): void;
  bridge?: Bridge;
  transcribe?: typeof transcribeVoice;
  sessionKey?: typeof accountConversationSessionKey;
};
const id = "fluxer-voice";
const unavailable = { ok: false, error: "Fluxer voice meeting unavailable; check the account, voice room and transcription settings." } as const;

// Only liveIngress may use the meeting-owned call, after the notice and
// capture setup. Automatic conversations have separate ownership and consent.
export function conversationCall(run: Pick<Run, "share" | "meeting">) {
  const share = run.share;
  if (share && (share.sessionKey || (share.automatic && share.call.status().phase === "joined") ||
      share.call === run.meeting?.liveCall)) return share.call;
}

export function fluxerMeetings({ lookup, config, warn, bridge, available, transcribe = transcribeVoice,
  sessionKey = accountConversationSessionKey }: Dependencies): TranscriptSourceProvider {
  return {
    id, name: "Fluxer Voice", sourceKinds: ["live-audio"],
    accessControl: {
      channelId: channel,
      resolveAccountId({ cfg = config(), source }) {
        const accountId = source.accountId ?? defaultAccountId(cfg);
        return listAccountIds(cfg).includes(accountId)
          ? { ok: true, value: accountId }
          : { ok: false, error: "Select a configured Fluxer account." };
      },
      async authorize({ caller }) {
        return caller.kind === "operator" ? { ok: true, value: undefined }
          : { ok: false, error: "Fluxer meeting transcripts require an OpenClaw operator." };
      },
    },
    // Do not open a gateway, subscribe to audio or treat bot-only rooms as
    // occupied. The channel's authenticated gateway supplies the snapshot.
    watchOccupancy: watchesRoom(config()) ? async request => {
      const { providerId, accountId, guildId, channelId } = request.source;
      if (!accountId || !guildId || !channelId || providerId !== id ||
          !watchesRoom(config(), { accountId, guildId, channelId })) return unavailable;
      await awaitAccount(() => lookup(accountId), request);
      if (request.abortSignal?.aborted) return unavailable;
      // The SDK watch belongs to the configured account, not to one socket.
      // Report vacancy at teardown and bind the next run's fresh snapshot.
      let detach: (() => void) | undefined;
      let occupied: boolean | undefined;
      let stopped = false;
      const update = (value: boolean) => {
        if (stopped || occupied === value || request.abortSignal?.aborted) return;
        occupied = value;
        if (value) request.onOccupied(); else request.onEmpty();
      };
      const bind = () => {
        detach?.();
        const run = lookup(accountId);
        const transport = run?.transport;
        if (stopped || !run?.roster || !transport?.voiceHuman || transport.signal.aborted ||
            !watchesRoom(config(), { accountId, guildId, channelId })) return false;
        const policy = callSettings(run.account, run.account.voiceCall?.agentId);
        if (!policy || guildId !== policy.guildId || channelId !== policy.channelId) return false;
        const handle = run.autoJoin?.watch(update) ?? run.roster.subscribe(
          { ...request, onOccupied: () => update(true), onEmpty: () => update(false) },
          transport.botId, (user, signal) => transport.voiceHuman!(guildId, user, signal), transport.signal);
        const lost = () => {
          transport.signal.removeEventListener("abort", lost);
          handle.stop();
          detach = undefined;
          update(false);
        };
        detach = lost;
        transport.signal.addEventListener("abort", lost, { once: true });
        return true;
      };
      const stop = () => {
        stopped = true;
        available?.off(accountId, bind);
        request.abortSignal?.removeEventListener("abort", stop);
        detach?.();
      };
      if (!bind()) return unavailable;
      available?.on(accountId, bind);
      request.abortSignal?.addEventListener("abort", stop, { once: true });
      if (request.abortSignal?.aborted) stop();
      return { ok: true, value: { stop } };
    } : undefined,
    async status(source) {
      return listAccountIds(config()).flatMap(accountId => {
        const meeting = lookup(accountId)?.meeting;
        return meeting?.stop && (!source.accountId || source.accountId === accountId) &&
          (!source.guildId || source.guildId === meeting.source.guildId) &&
          (!source.channelId || source.channelId === meeting.source.channelId)
          ? [{ source: meeting.source, sessionId: meeting.sessionId, active: true }] : [];
      });
    },
    async stop({ sessionId, source }) {
      const meeting = source.accountId && lookup(source.accountId)?.meeting;
      if (!meeting || !meeting.stop || source.providerId !== id || meeting.sessionId !== sessionId ||
          source.guildId !== meeting.source.guildId || source.channelId !== meeting.source.channelId) {
        return { ok: false, error: "No matching active Fluxer meeting." };
      }
      await meeting.stop();
      return { ok: true, sessionId, stoppedAt: new Date().toISOString() };
    },
    async start(request) {
      const { session, abortSignal } = request;
      const { accountId, guildId, channelId, providerId } = session.source;
      if (!accountId) return unavailable;
      // Startup can precede registration. Keep the first room signal even if /leave rotates it.
      let departure: AbortSignal | undefined;
      const run = await awaitAccount(() => {
        const current = lookup(accountId);
        departure ??= current?.autoJoin?.signal;
        return current;
      }, request);
      if (!run || run.meeting || !run.ready || providerId !== id ||
          abortSignal?.aborted || !run.transport?.voiceGateway || !run.transport.voiceHuman) return unavailable;
      const transport = run.transport;
      const account = run.account;
      const policy = callSettings(account, account.voiceCall?.agentId);
      if (!policy || guildId !== policy.guildId || channelId !== policy.channelId) return unavailable;
      const options = meetingOptions(account.voiceCall);
      const meeting: Meeting = { source: { ...session.source, kind: "live-audio" }, sessionId: session.sessionId };
      run.meeting = meeting;
      const check = () => {
        const cfg = config();
        const current = resolveChannelAccount(cfg, accountId);
        if (lookup(accountId) !== run || run.meeting !== meeting || !run.ready || transport.signal.aborted ||
            cfg.transcripts?.enabled === false || cfg.tools?.media?.audio?.enabled === false ||
            JSON.stringify(meetingOptions(current.voiceCall)) !== JSON.stringify(options) ||
            current.origin !== account.origin || current.token !== account.token ||
            JSON.stringify(callSettings(current, policy.agentId)) !== JSON.stringify(policy)) {
          throw new Error("Meeting authorization changed");
        }
      };
      // Normally borrow the automatic call. After /leave, a new capture
      // owns its call without re-enabling automatic conversation.
      const auto = run.autoJoin?.paused ? undefined : run.autoJoin;
      const owned = !run.share && !auto;
      let call = run.share?.call;
      const chat = meetingChat(options, transport, channelId, check, warn);
      let started = false;
      let close: (() => void) | undefined;
      let queue: ReturnType<typeof meetingQueue> | undefined;
      let watch: ReturnType<typeof setInterval> | undefined;
      let ending: Promise<void> | undefined;
      const lifetime = new AbortController();
      const lost = () => { void finish(false, true); };
      const finish = (drain: boolean, notify: boolean) => {
        return ending ??= Promise.resolve().then(async () => {
          meeting.liveCall = undefined;
          clearInterval(watch);
          call?.signal.removeEventListener("abort", lost);
          abortSignal?.removeEventListener("abort", lost);
          if (drain) close?.();
          else chat.cancel();
          lifetime.abort();
          const stopped = queue?.stop(drain);
          if (owned && call) await call.leave();
          await stopped;
          if (started) await chat.finish(() => run.ready && lookup(accountId) === run && run.transport === transport);
          else chat.cancel();
          if (run.meeting === meeting) run.meeting = undefined;
          if (notify) {
            try { await request.onStatus?.({ active: false, sessionId: session.sessionId, source: meeting.source }); }
            catch { warn("fluxer_meeting_status_failed"); }
          }
        });
      };
      try {
        check();
        const startup = AbortSignal.any([transport.signal, AbortSignal.timeout(55_000),
          ...(departure ? [departure] : []), ...(abortSignal ? [abortSignal] : [])]);
        const key = await untilAborted(startup, () => sessionKey(config(), account, policy.agentId, channelId));
        const info = await untilAborted(startup, async () => transport.resolveCommunityChannelMetadata?.(channelId, guildId));
        startup.throwIfAborted();
        check();
        if (info?.kind !== "voice") throw new Error("Voice room changed");
        if (auto && (!call || run.share?.automatic)) {
          call = await untilAborted(startup, () => auto.join(startup));
          check();
        }
        if (run.share?.call !== call) throw new Error("Voice room changed");
        if (!call) {
          const voice = behaviorOverrides(account.behaviorConfig, { guildId, channelId, metadata: info }).voice;
          call = createCall(transport.voiceGateway!(), transport.botId,
            { ...policy, screenShare: false, video: undefined }, transport.signal,
            bridge ?? voiceBridge(), check, confirmed => {
              if (run.share?.call === call) run.share = undefined;
              if (!confirmed) warn("fluxer_voice_cleanup_unconfirmed");
            }, undefined, voice, (user, signal, display) => transport.voiceHuman!(guildId, user, signal, display));
          // Do not assign a tool session: /listen only opts in the sender,
          // it cannot transfer ownership or start a browser share.
          run.share = { call };
          await call.run("join", check, startup);
        }
        check();
        const ready = AbortSignal.any([startup, call.signal]);
        const noticeError = await chat.start(ready);
        if (noticeError) {
          await finish(false, false);
          return { ok: false, error: noticeError };
        }
        started = true;
        ready.throwIfAborted();
        check();
        const gap: ReportGap = issue => {
          warn("fluxer_meeting_transcription_gap reason=" + issue);
          if (issue !== "track-ended" && issue !== "no-speech") chat.warning(issue);
        };
        queue = meetingQueue(request, async (slot, clip, signal) => {
          check();
          let missing: MeetingIssue | undefined;
          const text = await transcribe(`meeting:${accountId}:${slot}`, { format: "wav", bytes: clip.bytes },
            config(), { agentId: policy.agentId, sessionKey: key }, "channel", signal, undefined, false, check,
            decision => { missing = emptyRecognition(decision); });
          return missing ? { missing } : text;
        }, gap, chat.posted);
        close = call.meeting(lifetime.signal, queue.submit, gap, chat.joined);
        call.signal.addEventListener("abort", lost, { once: true });
        abortSignal?.addEventListener("abort", lost, { once: true });
        watch = setInterval(() => { try { check(); } catch { lost(); } }, 1000);
        if (owned) {
          meeting.liveCall = call;
          if (!run.autoJoin) run.voiceConnected?.(call);
        }
        meeting.stop = () => finish(true, false);
        return { ok: true, session: { ...session, source: meeting.source } };
      } catch {
        await finish(false, false);
        return unavailable;
      }
    },
  };
}
