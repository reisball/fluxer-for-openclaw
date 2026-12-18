import WebSocket from "ws";

// Restricted demonstration: never forward a login page, an arbitrary redirect or the viewer.
function checkUrl(url) {
  if (url !== "https://example.com/" && url !== "https://example.org/") throw new Error("outside fixture");
}

export function parseFrame(data) {
  const size = data.readUInt32BE();
  if (!size || size > 65536 || size + 6 > data.length) throw new Error("invalid frame");
  const { url } = JSON.parse(data.toString("utf8", 4, size + 4));
  checkUrl(url);
  const jpeg = data.subarray(size + 4);
  if (jpeg.length > 2000000 || jpeg.readUInt16BE() !== 0xffd8) throw new Error("invalid JPEG");
  const packet = Buffer.allocUnsafe(jpeg.length + 4);
  packet.writeUInt32BE(jpeg.length);
  jpeg.copy(packet, 4);
  return packet;
}

// Keep the requesting GatewayClient alive until the single-use viewer closes.
// Only a length-prefixed JPEG stream goes to stdout. No URLs, metadata or tickets.
export async function capture(GatewayClient, targetId, output = process.stdout) {
  if (typeof targetId !== "string" || !/^[0-9A-F]{32}$/.test(targetId)) throw new Error("expected exact Chromium target");
  const url = "ws://127.0.0.1:18789";
  const result = Promise.withResolvers();
  let ws, started = false, ready = false, seen = false, latest, finished = false;
  function stop(ok = false) {
    if (finished) return;
    finished = true;
    if (ok && seen) {
      output.write(Buffer.alloc(4));
      result.resolve();
    } else result.reject(new Error("capture failed"));
  }
  const fail = () => stop();
  const client = new GatewayClient({
    url, clientName: "cli", mode: "cli", sharedStateMode: "read-only", scopes: ["operator.admin"],
    onConnectError: fail, onClose: fail,
    onHelloOk: async () => {
      if (started || finished) return fail();
      started = true;
      try {
        const ticket = await client.request("browser.request", {
          method: "POST", path: "/screencast", target: "host", query: { profile: "openclaw" },
          body: { targetId, maxWidth: 1280, maxHeight: 720, quality: 82 },
        });
        if (finished) return;
        checkUrl(ticket.url);
        if (ticket.targetId !== targetId || !/^\/browser\/screencast\?token=[0-9a-f]{48}$/.test(ticket.wsPath)) return fail();
        ws = new WebSocket(url + ticket.wsPath, { maxPayload: 2100000 });
        ws.on("error", fail);
        ws.on("close", code => stop(code === 4004));
        ws.on("message", (data, binary) => {
          if (finished) return;
          try {
            if (binary) {
              if (!ready) return fail();
              latest = parseFrame(data);
            } else {
              const event = JSON.parse(data.toString());
              checkUrl(event.url);
              if (event.type === "ready" && event.targetId === targetId && !ready) ready = true;
              else if (event.type !== "meta" || !ready) return fail();
              if (event.navigated) latest = undefined;
            }
          } catch { fail(); }
        });
      } catch { fail(); }
    },
  });
  const flush = setInterval(() => {
    if (finished || !latest || output.writableNeedDrain) return;
    output.write(latest);
    latest = undefined;
    seen = true;
  }, 100);
  const startup = setTimeout(() => { if (!seen) fail(); }, 12000);
  const limit = setTimeout(fail, 60000);
  output.on("error", fail);
  try {
    client.start();
    await result.promise;
  } finally {
    clearInterval(flush);
    clearTimeout(startup);
    clearTimeout(limit);
    ws?.terminate();
    client.stop();
  }
}
