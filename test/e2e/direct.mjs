import { createZstdDecompress } from "node:zlib";

export function matchesDM(data, user, bot, id) {
  const channel = data?.private_channels?.find(c => c.id === id);
  return data?.user?.id === user && channel?.type === 1 && channel.guild_id == null &&
    Array.isArray(channel.recipients) && channel.recipients.length === 1 &&
    channel.recipients[0]?.id === bot;
}

// Observe the signed-in client's READY only. Do not retain gateway traffic
// or extract credentials. Unknown wire formats leave DM access blocked.
export function observeDM(page, { user, bot, rooms }) {
  let verified = false;
  page.on("websocket", socket => {
    if (new URL(socket.url()).searchParams.get("compress") !== "zstd-stream") return;
    const decoder = createZstdDecompress();
    let chunks = [], size = 0, frames = 0;
    function stop() {
      socket.off("framereceived", read);
      decoder.destroy();
      chunks = [];
    }
    function read({ payload }) {
      if (++frames > 8 || !Buffer.isBuffer(payload)) return stop();
      decoder.write(payload, () => {
        if (decoder.destroyed) return;
        try {
          const packet = JSON.parse(Buffer.concat(chunks).toString());
          chunks = [];
          if (packet.t === "READY") {
            verified = matchesDM(packet.d, user, bot.id, rooms.dm.id);
            stop();
          }
        } catch { stop(); }
      });
    }
    decoder.on("error", stop);
    decoder.on("data", chunk => {
      size += chunk.length;
      if (size > 8 * 1024 * 1024) return stop();
      chunks.push(chunk);
    });
    socket.on("framereceived", read);
    socket.once("close", () => { verified = false; stop(); });
  });
  return () => verified;
}
