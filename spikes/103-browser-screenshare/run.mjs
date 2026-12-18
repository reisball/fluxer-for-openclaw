import { Socket } from "node:net";
import { readFileSync } from "node:fs";
import { WebSocketManager } from "@fluxerjs/ws";
import { Room, dispose } from "@livekit/rtc-node";
import { share, ShareError } from "./share.mjs";

function settings(env) {
  const bot = env.FLUXER_BOT_ID, guild = env.FLUXER_GUILD_ID, channel = env.FLUXER_CHANNEL_ID;
  if (![bot, guild, channel].every(id => /^[1-9]\d{0,19}$/.test(id))) throw new Error();
  const gateway = new URL(env.FLUXER_GATEWAY_URL);
  const media = new URL(env.FLUXER_MEDIA_ORIGIN);
  for (const url of [gateway, media]) {
    if (url.protocol !== "wss:" || url.username || url.password || url.search || url.hash) throw new Error();
  }
  if (media.pathname !== "/") throw new Error();
  return { bot, guild, channel, gatewayUrl: gateway.href, mediaOrigin: media.origin };
}

async function run() {
  const mode = process.argv[2];
  if (!["--screen", "--camera", "--tab"].includes(mode) || process.argv.length !== 3 || process.stdin.isTTY) {
    console.error("Choose --screen, --camera or --tab and supply a dedicated bot token on stdin.");
    process.exitCode = 2;
    return;
  }
  let config, token;
  try {
    config = settings(process.env);
    token = readFileSync(0, "utf8").trim();
    if (!token || /\s/.test(token)) throw new Error();
  } catch {
    console.error("Invalid test settings or missing bot token.");
    process.exitCode = 2;
    return;
  }

  const controller = new AbortController();
  for (const name of ["SIGINT", "SIGTERM"]) process.on(name, () => controller.abort());
  // Native calls may stall. This process owns the entire RTC and gateway lifetime.
  setTimeout(() => controller.abort(), 75000).unref();
  setTimeout(() => {
    console.error("Timed out; check server-side leave.");
    process.exit(1);
  }, 90000).unref();
  const gateway = new WebSocketManager({
    token, debug: false, version: "1", shardCount: 1, e2eeCapable: false,
    rest: { get: async () => ({ url: config.gatewayUrl, shards: 1 }) },
  });
  let input;
  try {
    let publish;
    if (mode === "--tab") {
      const { tabSource } = await import("./tab-source.mjs");
      input = new Socket({ fd: 3, readable: true, writable: false });
      publish = await tabSource(input, controller.signal);
    }
    await share({ ...config, gateway, room: new Room(), camera: mode === "--camera",
      signal: controller.signal, report: step => console.log(step), publish,
      frames: input ? 550 : 300 });
  } finally { input?.destroy(); }
}

try { await run(); }
catch (error) {
  console.error(error instanceof ShareError ? error.message : "Test failed.");
  process.exitCode = 1;
} finally { await dispose(); }
