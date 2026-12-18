import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  LocalVideoTrack, RoomEvent, TrackPublishOptions, TrackSource,
  VideoBufferType, VideoFrame, VideoSource,
} from "@livekit/rtc-node";

const width = 640, height = 360;

// Generated pixels only. No desktop, tab, microphone or other participants.
export function testFrame(index) {
  const pixels = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const cursor = Math.abs(x - (index * 8) % width) < 9;
      pixels[offset] = cursor ? 255 : 24;
      pixels[offset + 1] = cursor ? 255 : 48 + 20 * Math.floor(x / 80);
      pixels[offset + 2] = y < height / 2 ? 185 : 82;
      pixels[offset + 3] = 255;
    }
  }
  return new VideoFrame(pixels, width, height, VideoBufferType.RGBA);
}

export async function publishPattern(room, camera = false) {
  const video = await publishVideo(room, camera, width, height);
  return { frame: index => video.capture(testFrame(index)), close: video.close };
}

export async function publishVideo(room, camera, width, height) {
  const source = new VideoSource(width, height);
  let track;
  try {
    track = LocalVideoTrack.createVideoTrack("screen-test", source);
    const participant = room.localParticipant;
    const pub = await participant.publishTrack(track, new TrackPublishOptions({
      source: camera ? TrackSource.SOURCE_CAMERA : TrackSource.SOURCE_SCREENSHARE, simulcast: false,
    }));
    return {
      capture: frame => source.captureFrame(frame),
      async close() {
        try { await participant.unpublishTrack(pub.sid, false); }
        finally { await track.close(); }
      },
    };
  } catch (error) {
    if (track) await track.close();
    else await source.close();
    throw error;
  }
}

// One dedicated, single-shard test connection. No reconnect or automatic retry.
export class ShareError extends Error {}

export async function share({ gateway, room, bot, guild, channel, mediaOrigin,
  signal, camera = false, publish = publishPattern, frames = 300, interval = 100, linger = 5000,
  deadline = 15000, report = () => {} }) {
  const controller = new AbortController();
  const stopped = controller.signal;
  let gatewayLost = false;
  let session, connection, video, expected, waiting, phase = "ready";
  const notify = () => waiting?.resolve();
  const fail = () => controller.abort();
  const guildReady = snapshot => {
    if (!snapshot || snapshot.unavailable) return;
    if (snapshot.voice_states?.some(v => v.user_id === bot && v.channel_id)) return fail();
    notify();
  };
  const onDispatch = ({ shardId, payload }) => {
    if (gatewayLost || shardId !== 0 || payload?.op !== 0) return;
    const { t, d } = payload;
    if (!d) return;
    if (t === "READY") {
      if (phase !== "ready" || session) return loseGateway();
      if (!d.user?.bot || d.user.id !== bot || !d.session_id) return fail();
      if (d.guilds?.some(g => g.voice_states?.some(v => v.user_id === bot && v.channel_id))) return fail();
      session = d.session_id;
      return guildReady(d.guilds?.find(g => g.id === guild));
    }
    if (t === "GUILD_CREATE" && session && phase === "ready" && d.id === guild) {
      return guildReady(d);
    }
    if (t === "VOICE_STATE_ACK" && expected && d.mutation_id === expected && d.error_code) return fail();
    if (t === "GUILD_DELETE" && d.id === guild) return fail();
    if (d.guild_id !== guild) return;
    if (t === "VOICE_SERVER_UPDATE" && d.channel_id === channel) {
      if (connection && d.connection_id === connection) return;
      if (phase !== "join" || connection || typeof d.connection_id !== "string" || !d.connection_id) return fail();
      connection = d.connection_id;
      return waiting?.resolve(d);
    }
    if (t !== "VOICE_STATE_UPDATE" || !connection ||
        d.user_id !== bot || d.connection_id !== connection) return;
    if (d.session_id != null && d.session_id !== session) return fail();
    if (phase === "leave" && d.channel_id === null) return notify();
    if (d.channel_id !== channel || d.self_mute !== true || d.p2p || d.suppress) return fail();
    const active = camera ? d.self_video : d.self_stream;
    if (camera ? d.self_stream : d.self_video) return fail();
    if (phase === "connect" && !active) notify();
    if (phase === "standby" && active) return fail();
    if (phase === "announce" && active === true) notify();
    if (phase === "sharing" && active !== true) fail();
    if (phase === "stop" && active === false) notify();
  };
  const send = (stream, leave = false) => {
    expected = randomUUID();
    return gateway.send(0, { op: 4, d: {
      guild_id: guild, channel_id: leave ? null : channel, mutation_id: expected,
      ...(connection ? { connection_id: connection } : {}),
      self_mute: true, self_deaf: false, self_video: camera && stream, self_stream: !camera && stream,
    } });
  };
  async function exchange(step, action, cleanup = false) {
    phase = step;
    const event = Promise.withResolvers();
    waiting = event;
    const limit = Promise.withResolvers();
    const cancel = () => limit.reject(new Error(step));
    const timeout = setTimeout(cancel, cleanup ? Math.min(2500, deadline) : deadline);
    try {
      if (!cleanup) {
        stopped.throwIfAborted();
        stopped.addEventListener("abort", cancel, { once: true });
      }
      const work = Promise.resolve().then(() => {
        if (!cleanup) stopped.throwIfAborted();
        return action();
      });
      const [, value] = await Promise.race([Promise.all([work, event.promise]), limit.promise]);
      if (!cleanup) stopped.throwIfAborted();
      return value;
    } finally {
      clearTimeout(timeout);
      stopped.removeEventListener("abort", cancel);
      waiting = undefined;
    }
  }
  const lost = [RoomEvent.Disconnected, RoomEvent.Reconnecting, RoomEvent.Moved].filter(Boolean);
  for (const name of lost) room.on(name, fail);
  const revoked = () => { if (phase === "publish" || phase === "sharing" || phase === "announce") fail(); };
  room.on(RoomEvent.LocalTrackUnpublished, revoked);
  gateway.on("dispatch", onDispatch);
  const loseGateway = () => {
    if (gatewayLost) return;
    gatewayLost = true;
    fail();
    // Never replay mutations on a reconnected session.
    gateway.destroy();
  };
  for (const name of ["close", "error", "resumed"]) gateway.on(name, loseGateway);
  signal?.addEventListener("abort", fail, { once: true });
  let announced = false;
  const failures = [];
  async function cleanup(step, fn) {
    try { await fn(); } catch { failures.push(step); }
  }
  try {
    signal?.throwIfAborted();
    await exchange("ready", () => gateway.connect());
    const grant = await exchange("join", () => send(false));
    phase = "connect";
    if (grant.p2p || grant.e2ee_key || !grant.token || grant.shard != null) throw new Error("grant");
    const endpoint = new URL(grant.endpoint);
    // Some self-hosted gateways return the HTTPS base URL for LiveKit.
    if (endpoint.protocol === "https:") endpoint.protocol = "wss:";
    if (endpoint.protocol !== "wss:" || endpoint.origin !== mediaOrigin ||
        endpoint.username || endpoint.password) throw new Error("endpoint");
    await exchange("connect", () => room.connect(endpoint.href, grant.token, { autoSubscribe: false }));
    stopped.throwIfAborted();
    report("connected");
    phase = "publish";
    video = await publish(room, camera);
    stopped.throwIfAborted();
    announced = true;
    await exchange("announce", () => send(true));
    phase = "sharing";
    report("sharing");
    for (let i = 0; i < frames; i++) {
      stopped.throwIfAborted();
      if (await video.frame(i, stopped) === false) break;
      await sleep(interval, undefined, { signal: stopped });
    }
    phase = "unpublish";
    const current = video;
    video = undefined;
    await current.close();
    await exchange("stop", () => send(false));
    announced = false;
    phase = "standby";
    report("stopped");
    await sleep(linger, undefined, { signal: stopped });
  } catch {
    failures.push(phase);
  } finally {
    phase = "cleanup";
    if (video) await cleanup("unpublish", () => video.close());
    if (announced && !gatewayLost) await cleanup("stop", () => exchange("stop", () => send(false), true));
    if (connection) {
      if (gatewayLost) failures.push("leave");
      else await cleanup("leave", () => exchange("leave", () => send(false, true), true));
    }
    await cleanup("disconnect", () => room.disconnect());
    if (!gatewayLost) await cleanup("destroy", () => gateway.destroy());
    gateway.off("dispatch", onDispatch);
    // Closing an opening socket can emit an error after this single-use manager is destroyed.
    gateway.on("error", () => {});
    for (const name of ["close", "error", "resumed"]) gateway.off(name, loseGateway);
    for (const name of lost) room.off(name, fail);
    room.off(RoomEvent.LocalTrackUnpublished, revoked);
    signal?.removeEventListener("abort", fail);
  }
  if (failures.length) throw new ShareError("Failed: " + failures.join(", "));
  report("left");
}
