import { acceptsChannel, acceptsCommunity, configurationError, isId, type Account } from "./channel.ts";
import type { Stream } from "./live-stream.ts";
import type { Listen, Clip } from "./live-voice.ts";
import { watchMeeting, type ReportGap } from "./meeting-audio.ts";
import { voiceUserId } from "./live-voice.ts";
import { watchAudience, type IsHuman } from "./share-audience.ts";
import type { VoiceBehavior } from "./behavior.ts";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { WebSocketManager } from "@fluxerjs/ws";
import { untilAborted } from "./abortable-wait.ts";

export type ScreenOptions = { resolution?: "720p" | "1080p"; quality?: number; zoom?: number };
export type ShareConfig = {
  maxDurationMinutes?: number;
  agentId: string; guildId: string; channelId: string; mediaOrigin: string;
  screenShare: boolean; video?: ScreenOptions; liveSpeakerId?: string; liveSpeakerIds?: readonly string[];
};

// Pin the destination and both media grants by value, not by reference to
// mutable configuration. Sender filters govern messages, not joining a call.
export function callSettings(account: Account, agentId: string | undefined): ShareConfig | undefined {
  const value = account.voiceCall;
  // Destination conflicts disable calls without taking unrelated text channels offline.
  if (!account.enabled || value?.enabled !== true || configurationError(account) ||
      !agentId || value.agentId !== agentId || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(agentId) ||
      (account.agentId !== undefined && account.agentId !== agentId) ||
      !value.communityId || !acceptsCommunity(account, value.communityId) ||
      !value.channelId || !acceptsChannel(account, value.channelId) ||
      typeof value.mediaOrigin !== "string" || !value.mediaOrigin.startsWith("wss://") ||
      !URL.canParse(value.mediaOrigin) || new URL(value.mediaOrigin).origin !== value.mediaOrigin) return;
  const mic = value.microphone;
  const users = mic?.allowFrom;
  if (mic?.enabled === true && (!Array.isArray(users) || !users.length ||
      (mic.multiSpeaker !== true && users.length !== 1) || !users.every(id => isId(id)) ||
      new Set(users).size !== users.length)) return;
  const liveSpeakerIds = mic?.enabled === true ? users?.slice() : undefined;
  const liveSpeakerId = liveSpeakerIds?.length === 1 ? liveSpeakerIds[0] : undefined;
  return { agentId, guildId: value.communityId, channelId: value.channelId, mediaOrigin: value.mediaOrigin,
    maxDurationMinutes: value.maxDurationMinutes,
    screenShare: value.screenShare?.enabled === true, liveSpeakerId,
    ...(liveSpeakerIds && !liveSpeakerId && { liveSpeakerIds }),
    video: value.screenShare?.enabled ? { resolution: value.screenShare.resolution,
      quality: value.screenShare.quality, zoom: value.screenShare.zoom } : undefined };
}

export function speakers(config: ShareConfig) {
  return config.liveSpeakerIds ?? (config.liveSpeakerId ? [config.liveSpeakerId] : []);
}

export type Check = () => void;
export type Capture = { targetId: string; take(): Buffer | undefined; close(): void };
export type Video = { frame(jpeg: Buffer | undefined, check: Check): Promise<void>; close(): Promise<void> };
export type Media = {
  listen?: Listen;
  stream?: Stream;
  play?: import("./live-playback.ts").Play;
  connect(url: string, token: string): Promise<void>;
  watchParticipants(update: (ids: Iterable<string>) => void): () => void;
  publish(lost: () => void): Promise<Video>;
  disconnect(): Promise<void>;
};
export type Bridge = {
  media(fail: () => void, check?: Check): Promise<Media>;
  capture(signal: AbortSignal, check: Check, fail: () => void, pageUrl?: string): Promise<Capture>;
};

type Voice = { connection_id: string; token: string; endpoint: string; p2p?: boolean; e2ee_key?: string; shard?: unknown };
class UnmuteRefused extends Error {}
type Phase = "join" | "connect" | "joined" | "loading" | "publish" | "announce" | "sharing" | "stop" | "leave" | "closed";

// Own exactly one voice connection, never the account WebSocket or the process-wide RTC runtime.
export function createCall(gateway: WebSocketManager, bot: string, config: ShareConfig & { linked?: import("./voice-session.ts").VoiceSession }, lifetime: AbortSignal,
  bridge: Bridge, authorized: Check, finished: (confirmed: boolean) => void, deadline = 15000,
  policy: VoiceBehavior = {}, isHuman: IsHuman = async () => undefined, onAlone?: () => void) {
  const { guildId, channelId } = config;
  const shard = gateway.getShard(0);
  const session = shard?.session;
  if (!shard || !session || gateway.getShardCount() !== 1) throw new Error("Unsupported Fluxer session");
  lifetime.throwIfAborted();
  const controller = new AbortController();
  const signal = controller.signal;
  let phase: Phase = "join";
  let connection: string | undefined, mutation: string | undefined;
  let pending: ReturnType<typeof Promise.withResolvers<Voice | undefined>> | undefined;
  let media: Media | undefined, video: Video | undefined, capture: Capture | undefined;
  let stream: AbortController | undefined;
  let speech: AbortController | undefined;
  let realtime: AbortSignal | undefined;
  let muted = true, switchingMute = false;
  let disconnected = false, joinSent = false, busy = false;
  let closing: Promise<boolean> | undefined;
  const current = () => !disconnected && !lifetime.aborted && gateway.getShard(0) === shard && shard.session === session;
  const check = () => {
    signal.throwIfAborted();
    if (!current()) throw new Error("Fluxer session ended");
    authorized();
  };
  let unwatch: (() => void) | undefined;
  const audience = watchAudience(bot, policy, isHuman, signal, shouldLeave => {
    if (shouldLeave) { if (onAlone) onAlone(); else void leave(); }
    else if (speech) speech.abort(); // stop video immediately after remute
    else void call.run("stop", check).catch(fail);
  });
  function fail() { void leave(); }
  function lost() { disconnected = true; pending?.reject(new Error("Session lost")); fail(); }
  function dispatch({ shardId, payload }: { shardId: number; payload: any }) {
    if (shardId !== 0 || payload?.op !== 0 || disconnected) return;
    const { t, d } = payload;
    if (t === "READY" || t === "RESUMED") return lost();
    if (!d) return;
    if (t === "VOICE_STATE_ACK" && mutation && d.mutation_id === mutation && d.error_code) {
      // An explicit rejection leaves the previous mute state intact. Keep the
      // consent signal live so delivery can report the failure to the sender.
      if (switchingMute && !muted && pending && !closing) {
        muted = true;
        return pending.reject(new UnmuteRefused("Voice unmute refused"));
      }
      if (phase === "announce" && pending && !closing) {
        // An explicit NACK means there is no stream flag to roll back.
        phase = "publish";
        return pending.reject(new Error("Video announcement refused"));
      }
      pending?.reject(new Error("Voice request refused"));
      return fail();
    }
    if (t === "GUILD_DELETE" && d.id === guildId) return fail();
    if (d.guild_id !== guildId) return;
    if (t === "VOICE_SERVER_UPDATE" && d.channel_id === channelId) {
      if (connection && d.connection_id === connection) return;
      if (phase !== "join" || connection || !joinSent || typeof d.connection_id !== "string" || !d.connection_id) return fail();
      connection = d.connection_id;
      return pending?.resolve(d);
    }
    if (t !== "VOICE_STATE_UPDATE" || d.user_id !== bot) return;
    if (!connection || d.connection_id !== connection) {
      if (d.channel_id && connection) fail();
      return;
    }
    if (d.session_id != null && d.session_id !== session) return fail();
    if (phase === "leave") {
      if (d.channel_id === null) pending?.resolve(undefined);
      return;
    }
    if (d.channel_id !== channelId || (d.self_mute !== muted && !switchingMute) || d.self_video || d.p2p || d.suppress) return fail();
    if (!muted && d.mute) return fail();
    if (switchingMute) {
      if (!!d.self_stream !== (phase === "sharing")) return fail();
      if (d.self_mute === muted) pending?.resolve(undefined);
      return;
    }
    if (phase === "announce" && d.self_stream === true) {
      phase = "sharing";
      pending?.resolve(undefined);
    }
    if (phase === "sharing" && d.self_stream !== true) fail();
    if (phase === "stop" && d.self_stream === false) {
      phase = "joined";
      pending?.resolve(undefined);
    }
    if (["connect", "joined", "loading", "publish"].includes(phase)) {
      if (d.self_stream) return fail();
      if (phase === "connect") pending?.resolve(undefined);
    }
  }

  async function exchange(next: Phase, effect: () => void | Promise<void>) {
    phase = next;
    const event = Promise.withResolvers<Voice | undefined>();
    pending = event;
    const timeout = AbortSignal.timeout(next === "leave" ? Math.min(2500, deadline) : deadline);
    const bound = next === "leave" ? timeout : AbortSignal.any([signal, timeout]);
    try {
      return await untilAborted(bound, async () => {
        const [, result] = await Promise.all([Promise.resolve().then(() => {
          bound.throwIfAborted();
          return effect();
        }), event.promise]);
        return result;
      });
    } finally {
      if (pending === event) pending = undefined;
    }
  }
  function send(sharing: boolean, leaving = false) {
    if (!current()) throw new Error("Stale Fluxer voice connection");
    mutation = randomUUID();
    joinSent = true;
    shard!.send({ op: 4, d: {
      guild_id: guildId, channel_id: leaving ? null : channelId, mutation_id: mutation,
      ...(connection ? { connection_id: connection } : {}),
      self_mute: leaving || muted, self_deaf: false, self_video: false, self_stream: sharing,
    } });
  }
  async function join(guard: Check) {
    const room = await bridge.media(fail, check);
    if (signal.aborted) { await room.disconnect(); return signal.throwIfAborted(); }
    media = room;
    const grant = await exchange("join", () => { guard(); send(false); });
    if (!grant || grant.p2p || grant.e2ee_key || !grant.token || grant.shard != null) throw new Error("Unsupported grant");
    const endpoint = new URL(grant.endpoint);
    if (endpoint.protocol === "https:") endpoint.protocol = "wss:";
    if (endpoint.protocol !== "wss:" || endpoint.origin !== config.mediaOrigin ||
        endpoint.username || endpoint.password) throw new Error("Unexpected media server");
    await exchange("connect", async () => {
      guard();
      await room.connect(endpoint.href, grant.token);
      if (signal.aborted) await room.disconnect();
    });
    guard();
    if (config.linked || (config.screenShare && policy.stopShareWhenAlone !== false) || policy.leaveWhenAlone) {
      const trusted = new Set(speakers(config));
      let occupied = false;
      unwatch = room.watchParticipants(ids => {
        if (!config.linked) return audience.participants(ids);
        // A linked talk ends with its audience. Do not pass an invitation
        // to the next occupants, an unknown identity, or an unlisted bot.
        const snapshot = [...ids];
        const users = snapshot.map(voiceUserId);
        if ((occupied && !users.length) || users.some(id => !id || !trusted.has(id))) {
          fail();
          return;
        }
        occupied = users.length > 0;
        audience.participants(snapshot);
      });
      // watchParticipants delivers the initial snapshot synchronously.
      if (signal.aborted) unwatch();
      guard();
    }
    phase = "joined";
    // Only the original join owns the deadline. Additional media borrow it.
    if (config.maxDurationMinutes !== undefined) {
      limit = setTimeout(fail, config.maxDurationMinutes * 60_000);
    }
  }
  // A share started on an existing voice call borrows it. Only a
  // standalone /share owns the connection and should leave on video loss.
  function stopLostVideo() {
    if (!busy && !signal.aborted && stream?.signal.aborted && phase === "sharing") {
      void call.run("stop", check).catch(fail);
    }
  }
  async function start(guard: Check, borrowed: boolean, pageUrl?: string) {
    const room = media!;
    phase = "loading";
    const source = new AbortController();
    stream = source;
    const active = AbortSignal.any([signal, source.signal]);
    const lost = () => {
      if (active.aborted) return;
      if (!borrowed) return fail();
      source.abort();
      stopLostVideo();
    };
    const input = await bridge.capture(active, guard, lost, pageUrl);
    if (active.aborted) { input.close(); return active.throwIfAborted(); }
    capture = input;
    guard();
    phase = "publish";
    const track = await room.publish(lost);
    if (signal.aborted) { await track.close(); return signal.throwIfAborted(); }
    video = track;
    active.throwIfAborted();
    await exchange("announce", () => { active.throwIfAborted(); guard(); send(true); });
    guard();
    phase = "sharing";
    const live = () => { active.throwIfAborted(); check(); };
    await track.frame(input.take(), () => { live(); guard(); });
    live();
    guard();
    // Subsequent frames use the lifetime of the share,
    // not the already completed tool invocation. Never queue browser repaints.
    void (async () => {
      while (!active.aborted) {
        await sleep(100, undefined, { signal: active });
        live();
        await track.frame(input.take(), live);
      }
    })().catch(lost);
  }
  async function unpublish() {
    stream?.abort();
    stream = undefined;
    const input = capture, track = video;
    capture = video = undefined;
    input?.close();
    if (track) await untilAborted(AbortSignal.timeout(2500), track.close);
  }
  async function stopSharing(guard: Check = check) {
    const announced = phase === "sharing";
    phase = "stop";
    await unpublish();
    if (announced) await exchange("stop", () => { guard(); send(false); });
    check();
    phase = "joined";
  }
  function leave() {
    if (closing) return closing;
    closing = Promise.resolve().then(async () => {
      let ok = !joinSent || !!connection;
      try { await unpublish(); } catch { ok = false; }
      if (connection) {
        try { await exchange("leave", () => send(false, true)); } catch { ok = false; }
      }
      try {
        if (media) await untilAborted(AbortSignal.timeout(2500), media.disconnect);
      } catch { ok = false; }
      phase = "closed";
      clearInterval(watch);
      clearTimeout(limit);
      lifetime.removeEventListener("abort", lost);
      gateway.off("dispatch", dispatch);
      for (const name of lossEvents) gateway.off(name, lost);
      finished(ok);
      return ok;
    });
    controller.abort();
    unwatch?.();
    return closing;
  }
  const lossEvents = ["close", "error", "resumed"] as const;
  gateway.on("dispatch", dispatch);
  for (const name of lossEvents) gateway.on(name, lost);
  lifetime.addEventListener("abort", lost, { once: true });
  const watch = setInterval(() => { try { check(); } catch { fail(); } }, 1000);
  let limit: ReturnType<typeof setTimeout> | undefined;

  // Share and mute requests use one gateway mutation slot. Preserve video
  // state during speech and never leave the bot unmuted after an error.
  async function setMuted(value: boolean) {
    switchingMute = true;
    muted = value;
    try {
      await exchange(phase, () => { check(); send(phase === "sharing"); });
    } catch (error) {
      if (error instanceof UnmuteRefused) throw error;
      fail();
      // eslint-disable-next-line preserve-caught-error -- Do not propagate private gateway diagnostics into reply delivery.
      throw new Error("Voice mute change unconfirmed");
    } finally {
      switchingMute = false;
    }
  }
  // A persistent stream owns audio, not the gateway mutation slot. Screen
  // sharing can change between mute requests, including during a reply.
  async function streamMute(value: boolean) {
    busy = true;
    audience.pause();
    try { await setMuted(value); }
    finally {
      busy = false;
      stopLostVideo();
      if (!busy && !signal.aborted) audience.settled(phase === "sharing");
    }
  }
  let remuting: Promise<void> | undefined;
  async function releaseStream() {
    // If a video mutation is in flight, run() remutes when it settles.
    if (busy || !realtime?.aborted) return;
    realtime = undefined;
    if (!signal.aborted && !muted) {
      remuting = streamMute(true);
      try { await remuting; } finally { remuting = undefined; }
    }
  }
  const openStream: Stream = async (consent, failed) => {
    // The last speaker may still be returning the shared mute slot.
    const previous = remuting;
    if (previous) await untilAborted(consent, () => previous);
    check();
    consent.throwIfAborted();
    const open = media?.stream;
    if (!open || busy || realtime || closing || (phase !== "joined" && phase !== "sharing")) {
      throw new Error("Live stream unavailable");
    }
    const stop = new AbortController();
    const active = AbortSignal.any([signal, consent, stop.signal]);
    realtime = active;
    try {
      await streamMute(false);
      check();
      active.throwIfAborted();
      const output = await untilAborted(AbortSignal.any([active, AbortSignal.timeout(deadline)]),
        () => open(active, () => {
          if (active.aborted) return;
          stop.abort();
          failed();
        }));
      check();
      active.throwIfAborted();
      active.addEventListener("abort", () => { void releaseStream().catch(fail); }, { once: true });
      return output;
    } catch (error) {
      stop.abort();
      await releaseStream();
      throw error;
    }
  };
  const call = {
    linked: config.linked,
    stream: speakers(config).some(id => id !== bot) ? openStream : undefined,
    async play(pcm: Buffer, consent: AbortSignal, policy?: import("./live-floor.ts").PlaybackPolicy) {
      check();
      consent.throwIfAborted();
      if (!media?.play || busy || realtime || closing || (phase !== "joined" && phase !== "sharing")) {
        throw new Error("Live playback unavailable");
      }
      busy = true;
      // Each genuine resume gets a fresh playout budget; many brief pauses
      // must not exhaust the stuck-transport watchdog and tear down the call.
      const watchdog = new AbortController();
      const timeout = watchdog.signal;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stopVideo = new AbortController();
      speech = stopVideo;
      const active = AbortSignal.any([signal, consent, timeout, stopVideo.signal]);
      try {
        await setMuted(false);
        check();
        active.throwIfAborted();
        // The gateway unmute exchange has its own deadline. Don't charge it
        // against the media/subscription budget or a legitimate floor wait.
        timer = setTimeout(() => watchdog.abort(),
          Math.ceil(pcm.length / 48) + deadline + (policy?.timeoutMs ?? 15000));
        const player = media.play;
        const result = await untilAborted(AbortSignal.any([signal, timeout]), () =>
          player(pcm, active, policy && { ...policy, resumed: () => { if (!active.aborted) timer?.refresh(); } }));
        active.throwIfAborted();
        return result;
      } finally {
        try {
          clearTimeout(timer);
          if (timeout.aborted) fail();
          if (!signal.aborted && !muted) await setMuted(true);
        } finally {
          speech = undefined;
          busy = false;
          if (stopVideo.signal.aborted && !signal.aborted) void call.run("stop", check).catch(fail);
          else stopLostVideo();
        }
      }
    },
    watchSpeakers(update: (ids: Iterable<string>) => void) {
      check();
      if (!media || (phase !== "joined" && phase !== "sharing")) throw new Error("Voice room unavailable");
      const stop = media.watchParticipants(update);
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop, { once: true });
    },
    meeting(consent: AbortSignal, submit: (id: string, clip: Clip, name?: string) => void,
      warn: ReportGap, joined?: () => void) {
      check();
      if (!media || (phase !== "joined" && phase !== "sharing")) throw new Error("Voice room unavailable");
      return watchMeeting(media, bot, isHuman, AbortSignal.any([signal, consent]), submit, warn, joined);
    },
    listen: ((userId, consent, emit, failed, options) => {
      check();
      if (!media?.listen || userId === bot || !speakers(config).includes(userId) ||
          (phase !== "joined" && phase !== "sharing")) throw new Error("Live voice unavailable");
      media.listen(userId, AbortSignal.any([signal, consent]), emit, failed, options);
    }) satisfies Listen,
    signal,
    status: () => ({ phase: closing ? "leaving" : phase === "loading" ? "publish" : phase, targetId: capture?.targetId }),
    leave: () => leave(),
    async run(action: "join" | "start" | "stop", assertCurrent: Check, abort?: AbortSignal, pageUrl?: string) {
      if (action === "start" && config.screenShare !== true) throw new Error("Screen sharing disabled");
      if (busy || closing || (action === "join" && phase !== "join") ||
          (action === "stop" && phase !== "sharing") ||
          (action === "start" && phase !== "joined" && phase !== "join")) throw new Error("Invalid voice transition");
      busy = true;
      audience.pause();
      const borrowed = action === "start" && phase === "joined";
      const bound = AbortSignal.any([signal, AbortSignal.timeout(deadline * 3), ...(abort ? [abort] : [])]);
      const guard = () => { bound.throwIfAborted(); check(); assertCurrent(); };
      try {
        await untilAborted(bound, async () => {
          guard();
          if (phase === "join") await join(guard);
          guard();
          if (action === "start") await start(guard, borrowed, pageUrl);
          if (action === "stop") await stopSharing(guard);
          guard();
        });
        guard();
        return this.status();
      } catch {
        // A cancelled page load has no pending LiveKit publication. Abort its
        // capture and recheck the call independently of the cancelled tool.
        const recoverable = (state: Phase) => state === "loading" ||
          (!bound.aborted && (state === "publish" || state === "sharing"));
        if (borrowed && !pending && !closing && recoverable(phase)) {
          const restored = await stopSharing().then(() => true, () => false);
          if (restored) throw new Error("Screen sharing failed; voice call remains connected");
        }
        const confirmed = await leave();
        throw new Error(confirmed ? "Voice action failed" : "Voice action failed; cleanup unconfirmed");
      } finally {
        busy = false;
        if (realtime?.aborted) await releaseStream();
        stopLostVideo();
        if (!busy && !signal.aborted) audience.settled(this.status().phase === "sharing");
      }
    },
  };
  return call;
}
