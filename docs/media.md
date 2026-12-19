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

The first four settings are [behavior fields](behavior.md) and can vary by scope. `voiceMediaLoadTimeoutSeconds` is a bot setting only.

| Setting | Default | Behavior |
| --- | --- | --- |
| `showVoiceTranscript` | `false` | After access and mention checks, post the transcript with 🎙️ and no ping. Everyone in the conversation can read it. Posting failure on an active channel still allows delivery to the agent. |
| `voiceTranscriptStyle` | `quote` | Format voice note transcripts as a block quote (`quote`), a teal card (`embed`) or a regular chat message (`text`). All use 🎙️. Independent of `liveTranscriptStyle`. |
| `voiceTranscriptReply` | `false` | Link a visible transcript to the recording. Otherwise it appears as a standalone post. |
| `captionedFinalText` | `false` | Post final text separately after an automatic spoken reply. Native voice cannot carry a caption. Send text alone if no voice is produced or preparation fails. Excludes explicit sends, transcripts and ACP streaming/order. |
| `voiceMediaLoadTimeoutSeconds` | `15` | Source audio read/download deadline for explicit and automatic voice (integer, 1–2,147,483). Independent of synthesis, conversion, upload and ordinary attachments. |

## Share a new browser tab in a voice channel

> **Experimental:** Screen sharing is off by default. It is separate from voice notes and text streaming.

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
  Screen sharing itself sends no desktop, microphone, camera, audio track or remote control.
- `status` reports local state, not viewer reception. `stop` ends video but stays in
  the call. `leave` ends both. Close the dedicated tab when done; stopping does not
  close browser work. Closing the tab during sharing ends the call. So do capture
  failure, loss of the connection or stream permission, and a 30-minute call limit.
  There is no automatic rejoin. If departure is unconfirmed, check the voice channel.

### When the last person leaves

By default, ten seconds after the last human leaves, the bot stops sharing
but stays in the call. Closing the viewer does not count as leaving. Returning
before the deadline cancels the timer; returning later does not restart video.
A new share in an already empty channel gets the same grace period.

Set `behavior.voice` on a bot or use the existing [behavior precedence](behavior.md#behavior-precedence).
Each field inherits independently from shared defaults through bot, community,
voice class, category and room. The **configured voice destination** at join
time matters, not the chat that issued the command. These options do not
enable sharing, grant access or change the 30-minute call limit.

- `stopShareWhenAlone` (default `true`): stop the video like `/unshare`.
- `leaveWhenAlone` (default `false`): leave even without video. Leaving also
  ends any share, regardless of the stop setting. Disable both to do neither.
- `aloneTimeoutSeconds` (default `10`): whole seconds from 0 to 3600.
  Zero means no grace period for a confirmed empty room.

The bot uses LiveKit presence and Fluxer guild member lookups, not audio.
Other bots do not count. Pending lookups can add up to three seconds before
stopping video. An unrecognized identity or failed lookup does not keep a
share alive, but prevents automatic departure until the room is confirmed empty.

Example: leave after 30 seconds in one room, but only stop video elsewhere.

```json
{
  "behavior": { "voice": { "stopShareWhenAlone": true, "leaveWhenAlone": false } },
  "communities": {
    "123": {
      "rooms": {
        "456": { "behavior": { "voice": { "leaveWhenAlone": true, "aloneTimeoutSeconds": 30 } } }
      }
    }
  }
}
```

## Experimental live microphone input (one speaker)

Disabled by default. Configure OpenClaw audio transcription as for incoming voice
notes. Add `"liveSpeakerId": "789"` to the bot's existing `browserShare`
object, using the consenting human's Fluxer user ID. This reuses the configured
room and owner-only join, not a second bot. The bot joins muted and does not
publish audio by default. Only use in a dedicated room with informed participants. A microphone
can pick up other voices. Consider the transcription provider, chat visibility
and the agent's tool privileges before enabling it.

1. An owner uses `@Bot /join`. Join the same voice room on one device.
2. In **that voice room's chat**, the configured person sends `@Bot /listen`
   with a real bot mention. Only their current connection is eligible. The bot
   can wait for its microphone publication; the notice alone does not prove
   audio reception. Speak after enabling the microphone.
3. Speak a short sentence, pause, and verify the response in the room. Speech
   turns use the opt-in mention and sender, not automatic command interpretation.
   Visible live transcripts are standalone posts labeled with the speaker.
   Automatic replies follow the room's reply mode and target the first published
   transcript part. Without a visible transcript they have no reply reference.
   Neither the transcript nor the answer links to the opt-in command.
4. Send `@Bot /unlisten` to revoke without ending video or the call. Owner
   `/leave` ends both. Leaving, losing the track or changing connection requires
   a new opt-in. Pending audio is discarded; prior processing cannot be undone.

### Replies to live speech

> **Experimental:** The bot can answer live speech aloud in the call. Everyone in the call can hear it.

Set `behavior.liveVoiceOutput` at the desired scope, for example
`communities.<guildId>.rooms.<voiceChannelId>.behavior.liveVoiceOutput`.
Only ordinary final answers to live microphone turns use this setting.
It does not reroute voice notes, explicit attachments, commands or tools.

- `text` (default): post the answer in the room chat.
- `voice`: send one native voice note in the room chat.
- `call`: play synthesized speech in the call without posting the answer.
- `both`: post the text and play speech in the call, without an extra voice note.

Chat replies follow the room's reply policy. Transcript visibility is independent.
Spoken modes require OpenClaw speech synthesis and FFmpeg. They reuse automatic
speech when supplied, otherwise request the configured voice even if automatic
TTS is off. This can send answer text to the configured provider and incur its
normal costs. Automatic TTS may still incur costs in text mode; its audio is
not posted. Direct synthesis truncates long answers to OpenClaw's speech limit.
Each clip is limited to 180 seconds and 10 MiB. A speech failure
posts a neutral notice instead of redirecting a call-only answer into chat. With `both`, text goes first.

For `call` and `both`, grant the bot permission to speak. Everyone in the
call, including late arrivals, can hear the answer. Use headphones to avoid
feeding the answer back into your microphone. The bot temporarily unmutes its
own connection, publishes a synthesized audio track (never a local microphone), waits up to
five seconds for a subscriber, plays the speech and remutes. Stop listening or leave to cancel playback. Wait for the answer to
finish before starting or stopping a screen share.

### Live interruptions

> **Experimental:** The bot can pause, resume or cancel a spoken reply when someone talks.

These inherited behavior settings apply to room playback (`call` and `both`).
They do not retract a text answer, change voice notes or undo agent actions.

- `liveVoiceInterruption`: `pause` (default) yields to remote speakers and
  resumes the same audio near the point of interruption. `cancel` waits to
  start but drops the rest if interrupted. `ignore` speaks over other people.
- `liveVoiceSilenceMs`: continuous quiet needed after all remote speakers
  stop, including before the first frame (default 1500, range 0–60000).
- `liveVoiceResumeTimeoutSeconds`: maximum wait per pause, including quiet
  and pending question detection (default 15, range 1–300). Expiry discards
  the remaining audio, not the call. Keep the quiet interval shorter than this.

Only LiveKit's active-speaker events are used for other participants. The bot
ignores its own track. No extra microphones are subscribed. Actual timing
depends on speaker events, buffering and network latency; resume is estimated
from the local audio queue, not a remote playback acknowledgment.

During `pause`, the next admitted clip from the consenting speaker may be
transcribed ahead of its turn. A question mark or a common German or English
question opening supersedes the older speech. This is a heuristic, not
semantic detection. Other people can pause playback but cannot submit
questions through their unsubscribed microphones. Agent turns remain ordered.
A new clip still follows normal dispatch, including short interjections.

### Live transcripts

> **Experimental:** This section covers live microphone input, not transcription of ordinary voice notes.

To show live transcripts, enable `showVoiceTranscript`. Set
`behavior.liveTranscriptStyle` to `quote` (default, a Markdown block quote),
`embed` (a teal card) or `text` (a regular chat message). All three start with 🎙️ **Speaker:** and the first words
on the same line. Provider line breaks are preserved; the client wraps text
to fit. Each part of a long transcript repeats the speaker label. The style
inherits [like other behavior fields](behavior.md#behavior-precedence).
For example, set `"liveTranscriptStyle": "embed"` in
`communities.<id>.rooms.<id>.behavior` to change only one room. It does not
enable recording or transcript posting, or change ordinary voice notes.

LiveKit active-speaker changes delimit 48 kHz mono PCM with up to 500 ms of
in-memory lead-in. Set `behavior.liveVoiceEndSilenceMs` (0–10000 ms, default
1500) to wait after the last inactive-speaker signal. Speaking again before
the timer expires keeps the same clip open. Zero closes immediately; 300
restores the shorter tail. Longer waits also delay transcription. The setting
inherits down to the room and is resolved at `/listen`. It does not change
`liveVoiceSilenceMs`: in pause mode playback waits for both quiet and any
pending clip/question check, not the sum of the two timers.

Continuous speech splits at 60 seconds;
at most three waiting clips are retained before reception stops. The ordinary
voice path uses a temporary WAV for OpenClaw. No audio is uploaded to Fluxer.
Check first/last syllables, a bystander's silence in the bot's input, and that
a new connection needs fresh consent. This prototype does not mix speakers
or support simultaneous capture.
