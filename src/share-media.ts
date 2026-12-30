import { streaming } from "./live-stream.ts";
import { playback } from "./live-playback.ts";
import { microphone } from "./live-voice.ts";
import { createRequire } from "node:module";
import type { Hold, ScreenRequest } from "./share-screencast.ts";
import type { Bridge, Capture, Check, ScreenOptions } from "./share-call.ts";
import { untilAborted } from "./abortable-wait.ts";

function dimensions({ resolution }: ScreenOptions) {
  return resolution === "720p" ? { width: 1280, height: 720 } : { width: 1920, height: 1080 };
}
type RequestBrowser = (method: "browser.request", options: { timeoutMs: number }, params: object,
  authority: { scopes: ["operator.admin"]; signal: AbortSignal }) => Promise<any>;

export function decodePacket(data: Buffer) {
  const size = data.readUInt32BE();
  if (!size || size > 65536 || size + 6 > data.length) throw new Error("Malformed screencast");
  const metadata = JSON.parse(data.toString("utf8", 4, size + 4));
  const jpeg = data.subarray(size + 4);
  if (typeof metadata.url !== "string" || jpeg.length > 2000000 || jpeg.readUInt16BE() !== 0xffd8) {
    throw new Error("Invalid browser frame");
  }
  return jpeg;
}

// Only the initial page can come from the tool. Always create a new managed tab;
// its identity, profile, viewer ticket and Gateway address are never model inputs.
export async function openCapture(url: string, requestBrowser: RequestBrowser, viewer: (url: string) => WebSocket,
  signal: AbortSignal, check: Check, fail: () => void, sessionKey: string,
  video: ScreenOptions = {}, pageUrl?: string): Promise<Capture> {
  const { width, height } = dimensions(video);
  const zoom = (video.zoom ?? 100) / 100;
  const first = Promise.withResolvers<void>();
  const lost = new AbortController();
  const startup = AbortSignal.any([signal, lost.signal, AbortSignal.timeout(15000)]);
  let socket: WebSocket | undefined, latest: Buffer | undefined;
  let closed = false, ready = false;
  function close() {
    if (closed) return;
    closed = true;
    latest = undefined;
    signal.removeEventListener("abort", close);
    socket?.close();
  }
  function stop() {
    if (closed) return;
    lost.abort();
    close();
    fail();
  }
  const guard = () => { startup.throwIfAborted(); check(); };
  const request = (path: string, body: object) => {
    guard();
    return requestBrowser("browser.request", { timeoutMs: 14000 }, {
      method: "POST", path, query: { profile: "openclaw" }, target: "host",
      ...(path === "/tabs/open" ? { tabScope: { sessionKey } } : {}), body,
    }, { scopes: ["operator.admin"], signal: startup });
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    return await untilAborted(startup, async () => {
      const tab = await request("/tabs/open", { url: "about:blank", managedOnly: true });
      const targetId = tab?.targetId;
      if (tab?.resolvedProfile !== "openclaw" || typeof targetId !== "string" || !/^[0-9A-F]{32}$/.test(targetId)) {
        throw new Error("Managed tab required");
      }
      // Set the layout before navigation so responsive pages load at the desired size.
      await request("/act", { kind: "resize", targetId,
        width: Math.round(width / zoom), height: Math.round(height / zoom) });
      if (pageUrl) await request("/navigate", { targetId, url: pageUrl });
      const ticket = await request("/screencast", { targetId, maxWidth: width, maxHeight: height, quality: video.quality ?? 90 });
      guard();
      if (ticket?.targetId !== targetId || typeof ticket.wsPath !== "string" ||
          !/^\/browser\/screencast\?token=[0-9a-f]{48}$/.test(ticket.wsPath)) throw new Error("Invalid ticket");
      socket = viewer(url + ticket.wsPath);
      socket.binaryType = "arraybuffer";
      socket.onerror = socket.onclose = stop;
      socket.onmessage = ({ data }) => {
        if (closed) return;
        try {
          if (typeof data === "string") {
            const event = JSON.parse(data);
            if (event.type === "ready" && event.targetId === targetId && !ready) ready = true;
            else if (!ready || event.type !== "meta" || (event.targetId && event.targetId !== targetId)) return stop();
            if (event.navigated) latest = undefined;
          } else {
            if (!ready || !(data instanceof ArrayBuffer)) return stop();
            latest = decodePacket(Buffer.from(data));
            first.resolve();
          }
        } catch { stop(); }
      };
      await first.promise;
      guard();
      return { targetId, close, take() { const jpeg = latest; latest = undefined; return jpeg; } };
    });
  } catch {
    close();
    throw new Error("Browser capture unavailable");
  }
}

export function browserBridge(port: number, sessionKey: string, hold?: Hold, video: ScreenOptions = {}): Bridge {
  return {
    ...voiceBridge(video),
    async capture(signal, check, fail, pageUrl) {
      if (!hold) throw new Error("Screen capture unavailable");
      const { callGatewayTool } = await import("openclaw/plugin-sdk/agent-harness-runtime");
      // Only the frame viewer needs a persistent socket. Never retry with device credentials.
      const Viewer = createRequire(import.meta.url)("ws") as new (address: string, options: { maxPayload: number }) => WebSocket;
      const url = "ws://127.0.0.1:" + port;
      const stop = new AbortController();
      const lifetime = AbortSignal.any([signal, stop.signal]);
      const request: RequestBrowser = (method, options, params, authority) => {
        const { path, body } = params as { path: string; body: ScreenRequest };
        return path === "/screencast" ? hold(body, lifetime, check, fail)
          : callGatewayTool(method, options, params, authority);
      };
      try {
        const input = await openCapture(url, request,
          address => new Viewer(address, { maxPayload: 2100000 }), lifetime, check, fail, sessionKey, video, pageUrl);
        return { ...input, close() { stop.abort(); input.close(); } };
      } catch (error) {
        stop.abort();
        throw error;
      }
    },
  };
}

export function voiceBridge(video: ScreenOptions = {}): Bridge {
  const { width, height } = dimensions(video);
  return {
    async capture() { throw new Error("No browser in a voice-only call"); },
    async media(fail, check) {
      const rtc = await import("@livekit/rtc-node");
      const { default: sharp } = await import("sharp");
      const room = new rtc.Room();
      const { RoomEvent } = rtc;
      room.on(RoomEvent.Disconnected, fail);
      room.on(RoomEvent.Moved, fail);
      room.on(RoomEvent.Reconnecting, fail);
      let activeSid: string | undefined;
      let lostVideo: (() => void) | undefined;
      room.on(RoomEvent.LocalTrackUnpublished, publication => {
        if (activeSid && publication?.sid === activeSid) {
          const onLoss = lostVideo;
          lostVideo = undefined;
          onLoss?.();
        }
      });
      return {
        listen: microphone(room, rtc),
        play: playback(room, rtc, fail),
        stream: streaming(room, rtc, fail, check),
        connect: (url, token) => room.connect(url, token, { autoSubscribe: false, dynacast: false }),
        watchParticipants(update) {
          const snapshot = () => update(room.remoteParticipants.keys());
          room.on(RoomEvent.ParticipantConnected, snapshot);
          room.on(RoomEvent.ParticipantDisconnected, snapshot);
          snapshot();
          return () => {
            room.off(RoomEvent.ParticipantConnected, snapshot);
            room.off(RoomEvent.ParticipantDisconnected, snapshot);
          };
        },
        disconnect: () => room.disconnect(),
        async publish(lost = fail) {
          const participant = room.localParticipant!;
          const source = new rtc.VideoSource(width, height);
          let track: import("@livekit/rtc-node").LocalVideoTrack | undefined;
          try {
            track = rtc.LocalVideoTrack.createVideoTrack("browser", source);
            const pub = await participant.publishTrack(track, new rtc.TrackPublishOptions({
              source: rtc.TrackSource.SOURCE_SCREENSHARE, simulcast: false,
            }));
            const sid = pub.sid;
            if (!sid) throw new Error("Missing publication ID");
            activeSid = sid;
            lostVideo = lost;
            let frame: import("@livekit/rtc-node").VideoFrame | undefined;
            return {
              async frame(jpeg, check) {
                if (jpeg) {
                  const rgba = await sharp(jpeg, { limitInputPixels: 4000000 })
                    .resize(width, height, { fit: "contain" }).toColourspace("srgb").ensureAlpha().raw().toBuffer();
                  frame = new rtc.VideoFrame(new Uint8Array(rgba), width, height, rtc.VideoBufferType.RGBA);
                }
                check();
                if (!frame) throw new Error("Missing first frame");
                source.captureFrame(frame);
              },
              async close() {
                activeSid = undefined;
                lostVideo = undefined;
                try { await participant.unpublishTrack(sid, false); }
                finally { await track!.close(); }
              },
            };
          } catch {
            if (track) await track.close();
            else await source.close();
            throw new Error("Screen publication failed");
          }
        },
      };
    },
  };
}
