import test, { after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { WebSocketManager } from "@fluxerjs/ws";
import { dispose, LocalVideoTrack, RoomEvent, TrackSource } from "@livekit/rtc-node";
import { publishPattern, share, testFrame } from "./share.mjs";

after(() => dispose());

const config = { bot: "11", guild: "22", channel: "33", mediaOrigin: "wss://rtc.invalid" };
const ready = { user: { id: "11", bot: true }, guilds: [{ id: "22", unavailable: true }], session_id: "one" };
const grant = { guild_id: "22", channel_id: "33", connection_id: "abc",
  endpoint: "wss://rtc.invalid/", token: "fake-grant" };

function fixture(options = {}) {
  const events = [], updates = [], connections = [], tracks = [];
  let dispatch, socket;
  class Socket extends EventEmitter {
    readyState = 1;
    constructor() {
      super();
      socket = this;
      if (options.opening) {
        this.readyState = 0;
        queueMicrotask(() => options.opening(this));
        return;
      }
      const receive = message => this.emit("message", JSON.stringify(message));
      let seq = 0;
      dispatch = (t, d) => receive({ op: 0, t, d, s: ++seq });
      queueMicrotask(() => {
        this.emit("open");
        receive({ op: 10, d: { heartbeat_interval: 45000 } });
      });
    }
    send(raw) {
      const { op, d } = JSON.parse(raw);
      if (op === 2) {
        dispatch("READY", { ...ready, ...options.ready });
        if (!options.unavailable) dispatch("GUILD_CREATE", { id: "22", voice_states: [] });
      }
      if (op === 1) this.emit("message", JSON.stringify({ op: 11, d: null }));
      if (op !== 4) return;
      updates.push(d);
      if (!d.connection_id) {
        if (options.denied) return dispatch("VOICE_STATE_ACK", {
          mutation_id: d.mutation_id, error_code: "denied", error_message: "secret" });
        return dispatch("VOICE_SERVER_UPDATE", { ...grant, ...options.grant });
      }
      if (options.noLeave && d.channel_id === null) return;
      if (options.noStream && d.self_stream) return;
      dispatch("VOICE_STATE_UPDATE", { ...d, user_id: "11", session_id: "one" });
    }
    close() { this.readyState = 3; events.push("destroy"); }
  }
  const gateway = new WebSocketManager({
    WebSocket: Socket, token: "fake", debug: false, version: "1", e2eeCapable: false,
    rest: { get: async () => ({ url: "wss://gateway.invalid", shards: 1 }) },
  });
  const state = extra => dispatch("VOICE_STATE_UPDATE", {
    guild_id: "22", channel_id: "33", user_id: "11", session_id: "one",
    connection_id: "abc", self_mute: true, self_stream: false, ...extra,
  });
  const room = Object.assign(new EventEmitter(), {
    connect: async (...args) => {
      connections.push(args);
      if (options.error) throw new Error("sensitive RTC error");
      state(options.join);
      if (options.hang) await new Promise(() => {});
    },
    localParticipant: {
      publishTrack: async (track, opts) => {
        tracks.push({ track, opts });
        return { sid: "local" };
      },
      unpublishTrack: async sid => events.push("unpublish:" + sid),
    },
    disconnect: async () => events.push("disconnect"),
  });
  const run = () => share({ ...config, gateway, room, deadline: 150, frames: 2, interval: 1,
    linger: 1, camera: options.camera, publish: options.publish, signal: options.signal,
    report(step) {
      events.push(step);
      if (step === "sharing") options.during?.({ room, gateway, state, dispatch, socket });
    },
  });
  return { run, events, updates, connections, tracks };
}

test("aborting an opening socket tolerates a late handshake error after destruction", async () => {
  const controller = new AbortController();
  let socket;
  const f = fixture({ signal: controller.signal, opening(ws) {
    socket = ws;
    controller.abort();
  } });
  await assert.rejects(f.run(), { message: "Failed: ready" });
  assert.deepEqual(f.events, ["disconnect", "destroy"]);
  assert.deepEqual(f.updates, []);
  assert.doesNotThrow(() => socket.emit("error", new Error("handshake cancelled")));
});

test("generated frames move and wrap", () => {
  const first = testFrame(0);
  assert.equal(first.width, 640);
  assert.equal(first.height, 360);
  assert.notDeepEqual(first.data, testFrame(4).data);
  assert.deepEqual(first.data, testFrame(80).data);
});

test("HTTPS media grant maps to the pinned secure WebSocket origin, preserving the path", async () => {
  const f = fixture({ grant: { endpoint: "https://rtc.invalid/livekit" } });
  await f.run();
  assert.equal(f.connections[0][0], "wss://rtc.invalid/livekit");
});

for (const camera of [false, true]) {
  test(camera ? "camera comparison" : "silent screen track, stop in room, scoped leave", async () => {
    const f = fixture({ camera });
    await f.run();
    assert.deepEqual(f.connections, [[grant.endpoint, grant.token, { autoSubscribe: false }]]);
    assert.equal(f.tracks.length, 1);
    assert.ok(f.tracks[0].track instanceof LocalVideoTrack);
    assert.equal(f.tracks[0].opts.source, camera ? TrackSource.SOURCE_CAMERA : TrackSource.SOURCE_SCREENSHARE);
    assert.deepEqual(f.events, ["connected", "sharing", "unpublish:local", "stopped", "disconnect", "destroy", "left"]);
    assert.deepEqual(f.updates.map(d => [d.channel_id, d.connection_id, d.self_stream, d.self_video]), [
      ["33", undefined, false, false], ["33", "abc", !camera, camera],
      ["33", "abc", false, false], [null, "abc", false, false],
    ]);
    assert.ok(f.updates.every(d => d.guild_id === "22" && d.self_mute && !d.self_deaf));
    assert.equal(new Set(f.updates.map(d => d.mutation_id)).size, 4);
  });
}

for (const [name, opts, phase] of [
  ["wrong bot", { ready: { user: { id: "44", bot: true } } }, "ready"],
  ["already joined", { ready: { guilds: [{ id: "22", voice_states: [{ user_id: "11", channel_id: "77" }] }] } }, "ready"],
  ["guild unavailable", { unavailable: true }, "ready"],
  ["join denied", { denied: true }, "join"],
  ["wrong room", { grant: { channel_id: "77" } }, "join"],
  ["wrong HTTPS origin", { grant: { endpoint: "https://other.invalid" } }, "connect"],
  ["insecure media server", { grant: { endpoint: "http://rtc.invalid" } }, "connect"],
  ["untrusted media server", { grant: { endpoint: "wss://rtc.invalid.example" } }, "connect"],
  ["P2P", { grant: { p2p: true } }, "connect"],
  ["encrypted", { grant: { e2ee_key: "secret" } }, "connect"],
  ["RTC stuck despite state confirmation", { hang: true }, "connect"],
  ["RTC failure", { error: true }, "connect"],
  ["wrong session", { join: { session_id: "two" } }, "connect"],
  ["other participant", { join: { user_id: "44" } }, "connect"],
  ["no confirmation", { noStream: true }, "announce"],
]) {
  test(name, async () => {
    const f = fixture(opts);
    await assert.rejects(f.run(), { message: "Failed: " + phase });
    if (phase !== "announce") assert.equal(f.tracks.length, 0);
    if (opts.grant || phase === "ready") assert.equal(f.connections.length, 0);
    if (phase === "ready") assert.equal(f.updates.length, 0);
    if (phase === "join") assert.equal(f.updates.length, 1);
    assert.deepEqual(f.events.slice(-2), ["disconnect", "destroy"]);
  });
}

for (const [name, during] of [
  ["permission revoked", ({ state }) => state({ self_stream: false })],
  ["channel changed", ({ state }) => state({ channel_id: "77" })],
  ["media disconnect", ({ room }) => room.emit(RoomEvent.Disconnected)],
  ["track removed", ({ room }) => room.emit(RoomEvent.LocalTrackUnpublished)],

]) {
  test(name, async () => {
    const f = fixture({ during });
    await assert.rejects(f.run(), /Failed: sharing/);
    assert.deepEqual(f.events.slice(-3), ["unpublish:local", "disconnect", "destroy"]);
    assert.equal(f.updates.at(-1).connection_id, "abc");
    assert.equal(f.updates.at(-1).channel_id, null);
  });
}

test("gateway lost: no mutation on a new session or false leave confirmation", async () => {
  const f = fixture({ during: ({ gateway }) => gateway.emit("close") });
  await assert.rejects(f.run(), { message: "Failed: sharing, leave" });
  assert.equal(f.updates.length, 2);
  assert.deepEqual(f.events.slice(-3), ["destroy", "unpublish:local", "disconnect"]);
});

test("socket error after the first frame stops sharing without claiming a confirmed leave", async () => {
  const frames = [];
  let socket;
  const f = fixture({
    during(context) { socket = context.socket; },
    async publish(room, camera) {
      const video = await publishPattern(room, camera);
      return {
        ...video,
        frame(index) {
          video.frame(index);
          frames.push(index);
          if (index === 0) socket.emit("error", new Error("private transport detail"));
        },
      };
    },
  });
  await assert.rejects(f.run(), { message: "Failed: sharing, leave" });
  assert.deepEqual(frames, [0]);
  assert.deepEqual(f.events, ["connected", "sharing", "destroy", "unpublish:local", "disconnect"]);
  assert.deepEqual(f.updates.map(d => d.self_stream), [false, true]);
  assert.doesNotThrow(() => socket.emit("error", new Error("late socket error")));
});

test("missing leave confirmation is reported", async () => {
  const f = fixture({ noLeave: true });
  await assert.rejects(f.run(), { message: "Failed: leave" });
  assert.deepEqual(f.events.slice(-2), ["disconnect", "destroy"]);
});

test("abort stops frame generation immediately and releases the source once", async () => {
  const controller = new AbortController();
  const calls = [];
  const f = fixture({ signal: controller.signal, publish: async () => ({
    frame(i) { calls.push(i); controller.abort(); },
    close() { calls.push("closed"); },
  }) });
  await assert.rejects(f.run(), /Failed: sharing/);
  assert.deepEqual(calls, [0, "closed"]);
  assert.equal(f.updates.at(-1).channel_id, null);
});
