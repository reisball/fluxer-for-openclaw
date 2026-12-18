# #103: silent Fluxer screen-share feasibility probe

This is a standalone experiment, **not** a plugin feature. Nothing in the plugin
imports it. Run from this directory on Node 24 with LiveKit RTC native bindings
available. No desktop capture, actual camera, microphone, audio track,
subscriptions to remote media, control channel or preview endpoint is needed.

## Offline

    npm ci --ignore-scripts
    npm test

The tests run Fluxer.js's WebSocketManager with an in-memory socket and feed
generated RGBA frames to a real LiveKit VideoSource. The room, publication and
Fluxer server are simulated. Tests do not establish that a client can watch.

## Manual test only

Use an idle, dedicated single-shard test bot and an ordinary, non-E2EE,
LiveKit-backed guild voice channel with VIEW_CHANNEL, CONNECT and STREAM.
Never share a running bot's credentials or run this against a plugin session.
This process owns and destroys its own gateway; any plugin integration must
reuse the plugin's existing gateway instead. Set these environment variables:

- FLUXER_GATEWAY_URL: trusted wss URL from the instance's gateway registration.
- FLUXER_MEDIA_ORIGIN: expected LiveKit wss origin (host and optional port).
- FLUXER_BOT_ID, FLUXER_GUILD_ID, FLUXER_CHANNEL_ID: exact numeric IDs.

Supply the raw test bot token via stdin from a protected source (EOF required).
Do not pass it in arguments, save it in this checkout or record raw SDK logs.

    node run.mjs --screen < /path/to/protected-token
    node run.mjs --camera < /path/to/protected-token

Run separately. Both modes use the **same generated** moving pattern (640×360,
300 frames at about 10 fps). Camera mode changes track metadata and the gateway
flag only. No fallback between modes. The gateway grant supplies the connection
ID; publication waits for both media connection and the bot's own voice state.
The probe stops publishing, clears the flag, waits five seconds in the room,
then requests a scoped leave. Expect connected → sharing → stopped → left.

Ctrl-C requests cleanup. A failed stage or missing confirmation fails the run.
An interrupted handshake reports the failed stage even if the socket errors after shutdown.
Gateway loss stops the probe rather than replaying voice mutations on reconnect.
A stalled native call can require the 90-second process cutoff. On failure check
the room and server state before retrying; local cleanup cannot prove remote leave.

## Viewer checklist (not covered by offline tests)

Record client/server versions, effective rights and each result separately:

1. With an ordinary client already present, find the share without a thumbnail.
   Open it, check the moving bar and verify that no audio is published.
2. Join with another client during the run. Confirm motion, not just an indicator.
3. Check that the image and indicator disappear while the bot is still present,
   then verify departure. Repeat with the camera comparison.
4. In an isolated test room, repeat with forced disconnect and revoked STREAM.
   Verify no continued frames or unattended rejoin; check server-side cleanup.

## Live tab demo (after the pattern works)

The browser side uses the public OpenClaw GatewayClient and
[POST /screencast](https://docs.openclaw.ai/tools/browser-control#screencast-stream)
on the managed host profile `openclaw`. It needs a paired operator authorized
for browser.request and a loopback Gateway on port 18789. Launch the producer
from a directory where the installed OpenClaw SDK resolves, with SPIKE pointing
to this directory. Use a fresh, agent-owned Chromium tab at https://example.com/
and its full raw target ID. No implicit current tab or reattachment. The only
other permitted test page is https://example.org/. Do not enter private data.

```sh
node --input-type=module -e '
  import { GatewayClient } from "openclaw/plugin-sdk/gateway-runtime";
  const { capture } = await import(process.env.SPIKE + "/capture.mjs");
  try { await capture(GatewayClient, process.env.TEST_TAB_ID); }
  catch { process.exitCode = 1; }
' | (cd "$SPIKE" && node run.mjs --tab 3<&0 < /path/to/protected-token)
```

The example assumes both processes run on the same host. For separate hosts,
carry only the producer's binary stdout over an authenticated pipe. Keep the
bot token on the receiving host. fd 3 must be a pipe or socket. Records are a
big-endian unsigned 32-bit length followed by JPEG bytes. Only a zero length
record signals normal tab/profile closure; other EOF is an error. The sender
drops superseded frames, strips metadata and never sends the ticket. The receiver
scales to 1280×720 and repeats the last frame for static pages. The demo is
bounded to 55 seconds of frames or a 60-second capture deadline. Close the tab
earlier to test normal stop. No production command or remote control is added.

Change a visible heading and background, navigate between the two pages in
the same tab, and verify both transitions in the viewing client. Close the
source while another tab is open. Verify the stream stops without switching
tabs, followed by departure. Record viewer dimensions, latency and resource
use; distinguish this from a general-purpose sharing or performance guarantee.
