# Files and voice notes

[Documentation](README.md)

[Send and receive files](#send-and-receive-files) · [Use voice notes and transcripts](#use-voice-notes-and-transcripts)

## Send and receive files

Use `message` with `media` and an optional caption, or return an attachment in an automatic reply. OpenClaw media access rules and [Fluxer upload limits](https://fluxer.com/plutonium) still apply. Filenames may be sanitized.

Set `inboundAttachments` and `outboundAttachments` separately. For example, `"inboundAttachments": {"maxCount": 4, "maxFileBytes": 8388608}` accepts up to four files of 8 MiB each. All limits are inclusive integers. Keep `maxFileBytes` at or below `maxTotalBytes`, including omitted defaults. Native voice has [separate limits](#use-voice-notes-and-transcripts).

| Setting | Default | Range |
| --- | ---: | ---: |
| `maxCount` per message | 50 | 1–50 |
| `maxFileBytes` | 50,000,000 | 1–500,000,000 |
| `maxTotalBytes` per message | 200,000,000 | 1–500,000,000 |
| `preparationTimeoutSeconds` (outbound only) | 300 | 1–2,147,483 |
| `uploadBaseTimeoutSeconds` (outbound only) | 30 | 1–2,147,483 |
| `assumedUploadBitsPerSecond` (outbound only) | 2,000,000 | 1–9,007,199,254,740,991 |

**Incoming files.** If the message exceeds a limit, the bot sends a notice and skips the turn. If individual files fail, usable files and the caption can still reach the agent. Downloads run sequentially and can delay other conversations on that account. The next file gets a fresh attempt after one timeout. After two timeouts the bot skips remaining files. An authorized `/stop` can cancel preparation. DM access is checked again before agent handoff.

**Transfer deadlines.** Incoming files and native voice downloads get 10 seconds plus the declared size at 2 Mbit/s, rounded up to milliseconds (210 seconds for 50 MB). Progress does not reset this deadline. A separate 10-second idle limit covers the wait through headers to the first byte and each subsequent wait for data. These are network limits, excluding local processing.

**Outgoing files.** The upload timeout is the base plus total bytes × 8 ÷ assumed bits/s, capped at 2,147,483,647 milliseconds. Lowering the assumed rate gives slow connections more time without throttling the upload.

## Use voice notes and transcripts

**Receive a note.** Configure audio transcription in OpenClaw. Native WAV/M4A recordings must declare 1 byte to 10 MiB and download completely at that exact size before transcription. The plugin keeps up to 16,000 transcript characters. Ordinary audio attachments follow the file rules. Each account transcribes one recording at a time. If the provider is still busy after `/stop` or the 60-second timeout, the bot asks the next sender to resend later or use text. It neither queues that recording nor dispatches a late transcript.

**Send a note.** Use `message` with audio `media` and `asVoice: true`. Compatible 16-bit PCM WAV passes through. Other supported WAV, Ogg/Opus, WebM/Opus, MP3 and AAC (raw or M4A) need `ffmpeg` and `ffprobe` on the Gateway. Raw PCM and video are unsupported. Preparation failure prevents upload.

Both source audio and final WAV must fit 10 MiB, and the final WAV must fit 1,200 seconds. Instance limits can lower these caps. A native upload gets 10 seconds plus the final WAV size at 2 Mbit/s (at most 51.944 seconds). Fluxer may display [0:00 until playback](https://github.com/reisball/fluxer-for-openclaw/issues/62).

The first three settings are [behavior fields](behavior.md) and can vary by scope. `voiceMediaLoadTimeoutSeconds` is a bot setting only.

| Setting | Default | Behavior |
| --- | --- | --- |
| `showVoiceTranscript` | `false` | After access and mention checks, post the transcript with 📝 and no ping. Everyone in the conversation can read it. Posting failure on an active channel still allows delivery to the agent. |
| `voiceTranscriptReply` | `false` | Link a visible transcript to the recording. Otherwise it appears as a standalone post. |
| `captionedFinalText` | `false` | Post final text separately after an automatic spoken reply. Native voice cannot carry a caption. Send text alone if no voice is produced or preparation fails. Excludes explicit sends, transcripts and ACP streaming/order. |
| `voiceMediaLoadTimeoutSeconds` | `15` | Source audio read/download deadline for explicit and automatic voice (integer, 1–2,147,483). Independent of synthesis, conversion, upload and ordinary attachments. |

## Share a new browser tab in a voice channel

Experimental and off by default. This is separate from voice notes and text streaming.
Add `browserShare` to **one bot's settings** (default or named), not to a behavior override.
Set `enabled` only for an authorized `agentId`. Set `guildId` to an allowed community,
`channelId` to a regular voice channel there, and `mediaOrigin` to the exact trusted
LiveKit WSS origin (no path or trailing slash). This is an explicit voice destination,
not the text channel filter. Grant View Channel, Connect and Stream to the bot.
Use a dedicated bot with a single gateway shard and no other voice client.

```json
{
  "browserShare": {
    "enabled": true,
    "agentId": "demo",
    "guildId": "123",
    "channelId": "456",
    "mediaOrigin": "wss://rtc.example.org"
  }
}
```

Allow the optional `fluxer_browser_share` tool in OpenClaw's tool policy only for
trusted operators. The tool uses OpenClaw's native `callGatewayTool` to open the tab
and request the [browser stream](https://docs.openclaw.ai/tools/browser-control#screencast-stream).
The Gateway must authorize `browser.request` (`operator.admin`) in the tool context.
The plugin does not pair a device or start a separate operator client.
It requires a local, non-TLS loopback Gateway without an
`OPENCLAW_GATEWAY_URL` override. The viewer uses the SDK-resolved Gateway port,
including `OPENCLAW_GATEWAY_PORT`. It also requires
the managed host profile `openclaw` with Chromium and Playwright, and native
LiveKit and Sharp support. Node-routed browsers,
existing-session profiles, peer-to-peer calls and encrypted grants are not supported.
Use a dedicated profile without private logins: a new tab still shares profile cookies.

With sharing enabled, reload the plugin to register four Fluxer-only OpenClaw
text commands. Mention the bot if required (for example, `@Bot /join`). Use the
same chat and account for the whole call. No arguments, destination overrides or
model generation are needed. Only an authorized owner may use these commands.
The local Gateway must authorize `tools.invoke` for the configured optional tool.
A denied or unconfirmed action is not retried through the agent.

| Command | Effect |
| --- | --- |
| `/join` | Join the configured voice channel silently, without sharing. |
| `/share` | Join if needed and share a new blank managed tab, not an existing page. |
| `/unshare` | Stop the video but stay connected. |
| `/leave` | End the call, including any active video. |

- Ask as an owner in an unsandboxed session. Use `accountId` if multiple accounts qualify.
  From Fluxer, use the originating account. Only the starting session controls the call.
- `join` connects muted without subscribing to incoming tracks. `start` also joins if
  needed and shares a new blank tab. Use the regular browser tool with the returned
  `targetId`, host and profile `openclaw` to navigate. Everyone watching, including
  late joiners, can see the tab and subsequent navigation. Never open sensitive pages.
  No desktop, microphone, camera, audio track or remote control is shared.
- `status` reports local state, not viewer reception. `stop` ends video but stays in
  the call. `leave` ends both. Close the dedicated tab when done; stopping does not
  close browser work. Closing the tab during sharing ends the call. So do capture
  failure, loss of the connection or stream permission, and a 30-minute call limit.
  There is no automatic rejoin. If departure is unconfirmed, check the voice channel.
