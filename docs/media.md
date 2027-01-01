<a name="files-and-voice-notes"></a>

# Files, Voice Notes and Voice Channels

[Documentation](README.md)

- [Files](#files)
- [Voice Notes](#voice-notes)
- [Voice Channels](#voice-channels)
  - [Setup and permissions](#setup-and-permissions) · [Joining and leaving](#joining-and-leaving)
  - [Screen Sharing](#screen-sharing)
  - [Live Voice](#live-voice)
    - [Standard Voice](#standard-voice) · [Realtime Voice](#realtime-voice) · [Start a conversation](#start-a-conversation)
    - [Multiple speakers](#multiple-speakers) · [Spoken replies](#spoken-replies) · [Interruptions](#live-interruptions) · [Live transcripts](#live-transcripts)
  - [Auto-Join and Auto-Listen](#auto-join-and-auto-listen)
  - [Meeting Transcripts](#meeting-transcripts)

<a name="send-and-receive-files"></a>

## Files

Attach files to your Fluxer message and tell your agent what to do with them.
To get a file back, ask your agent to send it. Your agent can include it in an
automatic reply or send it separately using OpenClaw’s `message` tool with
`media` and an optional caption. OpenClaw media access rules and
[Fluxer upload limits](https://fluxer.com/plutonium) still apply. The plugin
may sanitize filenames.

**Account settings.** Set `attachments.inbound` for files the bot receives
and `attachments.outbound` for files it sends. For example,
`"attachments": {"inbound": {"maxCount": 4, "maxFileBytes": 8388608}}`
accepts up to four files of 8 MiB each. All limits are inclusive integers.
Keep `maxFileBytes` at or below `maxTotalBytes`, even when one uses its default.
Native voice notes have [separate limits](#voice-notes).

| Setting | Default | Range |
| --- | ---: | ---: |
| `maxCount` per message | 50 | 1–50 |
| `maxFileBytes` | 50,000,000 | 1–500,000,000 |
| `maxTotalBytes` per message | 200,000,000 | 1–500,000,000 |
| `preparationTimeoutSeconds` (outbound only) | 300 | 1–2,147,483 |
| `uploadBaseTimeoutSeconds` (outbound only) | 30 | 1–2,147,483 |
| `assumedUploadBitsPerSecond` (outbound only) | 2,000,000 | 1–9,007,199,254,740,991 |

**Incoming files.** If your message exceeds a byte or count limit, the bot
sends a notice and skips the entire turn. Otherwise, it downloads the files
one at a time. If any files fail, the bot sends one notice. Your agent can
still receive the completed files and your caption. In a DM, the bot checks
access again before passing them on.

**Transfer deadlines.** Each incoming file or native voice note gets 10 seconds
plus the time to download its declared size at 2 Mbit/s, rounded up to
milliseconds (210 seconds for 50 MB). Progress does not reset this deadline.
A separate 10-second idle limit covers the wait for the first byte, including
headers, and each subsequent wait for data, excluding local processing.

Files in one message do not share a deadline. After one timeout, the next
file gets its own full deadline. After two timeouts, the bot skips the
remaining files. An authorized `/stop` during preparation discards all files
not yet passed to the agent, with no attachment notice or agent turn.
The plugin discards the results of file writes that finish after a timeout
or cancellation.

**Outgoing files.** The upload timeout is the base plus total bytes × 8 ÷ assumed bits/s, capped at 2,147,483,647 milliseconds. Lowering the assumed rate gives slow connections more time without throttling the upload.

### When files arrive together

If you ask for several files, you may get one post or several. A single
ordinary file takes one upload. For multiple files, grouping depends on
which files OpenClaw passes to the plugin together, not how many the agent
sends in one turn. Here’s how two files and a short caption can arrive:

| Send | Community channel | Authorized one-to-one DM |
| --- | --- | --- |
| Automatic reply with one file list | One post with both files | One post with both files |
| Explicit `message` action with ordinary media | Two posts, one file each | One post with both files |
| Final reply routed by OpenClaw with ordinary media | Two posts, one file each | One post with both files on hosts that can authorize the final |
| Structured payload delivered intact by OpenClaw | One post with both files | One post with both files |

**Delivery details.** OpenClaw decides whether to pass a complete payload
(`sendPayload`) or call `sendMedia` for each file. For example, a final reply
routed with `channelData` uses the complete payload. For an explicit
`message` action in a community, raw `channelData` alone does not force
grouping: OpenClaw can discard it on the ordinary action path.
An authorized existing DM carries the plugin's own delivery context. This
does not authorize new destinations or bypass [DM checks](direct-messages.md).
The plugin does not opt into durable delivery to force grouping.

With separate uploads, only the first post carries the caption. An explicit
reply ID applies to each file; an implicit `first` reference applies only
to the first post when the host passes that reference. A long caption can
also produce separate text posts.

The [limits above](#files) apply **per upload**:
`maxCount` counts files, `maxFileBytes` checks each file and `maxTotalBytes`
counts their combined bytes. The plugin stages the whole batch before posting.
If file two fails preparation, no file in that batch is uploaded; an automatic
reply can post a failure notice instead. With separate uploads, the first file
can already have a confirmed message ID when the second fails. A routed
result can therefore report delivery and an error together. Check which
files arrived before retrying; do not resend a confirmed post.

<a name="use-voice-notes-and-transcripts"></a>

## Voice Notes

**Send a voice note to your agent.** Record a native voice note in Fluxer.
After checking access and mentions, the plugin passes the recording to
OpenClaw for transcription. Your agent receives the text as your message. Posting the transcript
in chat is optional. If you attach an audio file instead, the ordinary
file rules apply.

**Transcription settings.** Incoming WAV and M4A voice notes use
[OpenClaw audio settings](https://docs.openclaw.ai/nodes/audio)
(`tools.media.audio` and overrides in `tools.media.models`). OpenClaw defaults to
20 MiB, 60 seconds per attempt and no transcript character cap. The timeout
is for processing, not recording length. The plugin checks the size against
the largest eligible audio budget before downloading, verifies the exact
byte count during transfer and passes the full text returned by OpenClaw
to the agent. Splitting a visible transcript into chat posts does not shorten it.

Downloads have separate transfer deadlines. Each bot account transcribes
one recording at a time. If a provider ignores its timeout, use `/stop` in
the original chat to stop waiting. Late results are discarded. Until it finishes,
the bot asks the next sender to retry later or send text.

**Get a voice note from your agent.** Ask your agent to send a voice note.
Transcribing your message does not by itself enable spoken replies. For an
explicit send, the agent uses the `message` tool with one audio source in
`media` and `asVoice: true`. For automatic spoken replies, configure speech
synthesis in OpenClaw. Native voice notes cannot carry captions.

**Outgoing audio formats.** Compatible 16-bit PCM WAV passes through unchanged.
Other supported WAV, Ogg/Opus, WebM/Opus, MP3 and AAC (raw or M4A) need
`ffmpeg` and `ffprobe` on the Gateway. Raw PCM and video are unsupported.
If preparation fails, the bot does not upload the recording.

Both source audio and final WAV must fit 10 MiB, and the final WAV must fit 1,200 seconds. Instance limits can lower these caps. A native upload gets 10 seconds plus the final WAV size at 2 Mbit/s (at most 51.944 seconds). Fluxer may display [0:00 until playback](https://github.com/reisball/fluxer-for-openclaw/issues/62).

**Transcript visibility on upgrade.** If OpenClaw has `tools.media.audio.echoTranscript: true`, voice notes now appear as text in the same conversation unless the plugin overrides this setting. Set `behavior.voiceNote.showTranscript: false` to keep transcripts out of chat. An explicit `true` also works when global echo is off. More specific plugin settings still win. This changes neither transcription nor live call transcripts.

The first four settings are [behavior fields](behavior.md) and can vary by scope. `attachments.voice.loadTimeoutSeconds` is a bot setting only.

| Setting | Default | Behavior |
| --- | --- | --- |
| `behavior.voiceNote.showTranscript` | OpenClaw `tools.media.audio.echoTranscript` (otherwise `false`) | After access and mention checks, post the transcript with 🎙️ and no ping. Everyone in the conversation can read it. Posting failure on an active channel still allows delivery to the agent. |
| `behavior.voiceNote.transcriptStyle` | `quote` | Format voice note transcripts as a block quote (`quote`), a teal card (`embed`) or a regular chat message (`text`). All use 🎙️. Independent of `behavior.voiceCall.input.transcriptStyle`. |
| `behavior.voiceNote.transcriptReply` | `false` | Link a visible transcript to the recording. Otherwise it appears as a standalone post. |
| `behavior.voiceNote.includeFinalText` | `false` | The bot posts the agent’s final text separately after an automatic spoken reply. If no voice is produced or preparation fails, it posts text alone. This does not affect explicit sends, transcripts or ACP streaming/order. |
| `attachments.voice.loadTimeoutSeconds` | `15` | Source audio read/download deadline for explicit and automatic voice (integer, 1–2,147,483). Independent of synthesis, conversion, upload and ordinary attachments. |

## Voice Channels

> **Experimental:** Voice channel support is off by default. It is separate from voice notes and text streaming.

### Setup and permissions

Configure one voice channel per bot account. The account’s `voiceCall` settings
control where the bot connects and whether it can share a screen or listen
to speakers. Enable each capability separately. Use `behavior.voiceCall`
to choose how the bot handles speech and delivers replies.

- Set `voiceCall.enabled` to `true`. Choose one existing `voiceCall.agentId`
  consistent with the optional account `agentId` and [bindings](accounts.md#binding-precedence).
- Set `communityId`, the `channelId` of a regular voice channel in that
  community and the trusted LiveKit `mediaOrigin` (canonical WSS origin
  with a lowercase host, no default port, path or trailing slash).
- Check that the destination passes both `access.communityIds` and
  `access.channelIds` when set. An agent or access conflict blocks the
  call, not the bot’s text channels. The plugin never extends filters automatically.
- Use a dedicated bot with a single gateway shard and no other voice client.
  Grant it **View Channel** and **Connect**. For replies in the call, also grant **Speak**.

For a complete example, see [Standard Voice](#standard-voice). A bot that
only takes [meeting transcripts](#meeting-transcripts) needs neither screen
sharing nor conversational microphone access.

**Gateway and browser requirements.** Allow the optional `fluxer_browser_share`
tool in OpenClaw’s tool policy only for trusted operators. The local Gateway
must authorize `tools.invoke` for the text commands and `browser.request`
for sharing. Both require `operator.admin` in the relevant context. Reload
the plugin after enabling calls to register the text commands.

### Joining and leaving

Only an authorized owner can use these Fluxer call controls. Use an unsandboxed session with host browser control allowed.
Stay in the same chat and use the same bot account: only the session that
started the call can control it. Mention the bot if required (for example,
`@Bot /join`). Only opt-in text session invitations take arguments. No URLs or voice destination overrides.
They run without model generation. The bot does not retry denied or
unconfirmed actions through the agent.

| Command | Effect |
| --- | --- |
| `/join` | The bot joins the configured voice channel muted, without starting a screen share. Listening requires separate consent. |
| `/share` | The bot joins if needed and shares a new blank managed tab. |
| `/unshare` | The bot stops the video but stays in the call. |
| `/leave` | The bot ends the call, including any active video. |

**Call duration.** By default the plugin no longer ends calls after 30 minutes.
To set a limit, add `"maxDurationMinutes": 90` under the account’s `voiceCall`
(next to `mediaOrigin`). Use 1–35,791 whole minutes (the range of a Node.js
timer) or omit it for no call timer. Set it to 30 to keep the previous limit.
Time starts when the bot joins. Starting or stopping video, microphone input
or a meeting on that call does not reset the clock. At the deadline the bot
leaves, ending all media and any attached meeting. To avoid losing unfinished
speech, stop transcription before the deadline.

#### Continue a text session in voice

By default, voice uses a separate room session. To opt in, add
`"textSessionChannels": ["222"]` under the account’s `voiceCall`, next to
`channelId`. Use the IDs of trusted text channels, not session keys. Omit
the list or set it to `[]` to disable invitations. Ordinary `/join` and
automatic joins never import a text session.

1. As an authorized owner, invite the bot from **either** side:
   - In text channel 222: `@Bot /join here` or “Join our configured voice room and continue this conversation there.”
   - In the configured voice room’s chat: `@Bot /join from #development` or “Join us and continue the conversation from #development.” Use a channel mention or numeric ID if names collide.
2. Join the room and use [microphone consent](#start-a-conversation) as usual.
   The invitation does not start listening. Existing auto-listen consent still applies.
3. Speak, then continue typing back in 222. Agent turns use the same
   OpenClaw session, not a copied transcript. Automatic replies and optional
   transcript posts still target the voice room according to its output
   settings. Ordinary messages in the room chat keep their separate history.
4. Send `@Bot /leave` in the chat that invited the bot. To change the
   source, leave first. Invitations never take over an active or automatic call.

Natural-language requests use one owner-only tool, `fluxer_browser_share`,
for voice and optional screen sharing. Use `join`, `status` and `leave`
for the call. Only screen sharing adds `start` and `stop`; stopping video does
not leave the call. To continue a text session, use `join` with `textSession`
set to `here` or the requested text channel (exact case for `#name`).

Use Standard Voice for the most complete history. In Realtime
Voice only turns the provider sends to the agent reach that history; direct
provider conversation (including GPT-Live) is not synchronized.

Finish any active text request before switching to speech. OpenClaw can
steer an active turn rather than starting a new one with a new reply target.
For questions from linked speech, reply directly to the prompt in the room
chat; plain room messages use the room session. For approvals, use the
displayed approval commands rather than relying on reactions.

**Privacy:** Use a dedicated voice room with the same trusted audience as
the text channel. Everyone in the room can hear replies, room chat can
retain posts, and the text session will remember speech sent to the agent.
This is not a private headset. Explicit tool sends remain separate actions.

- Both channels must be in the same community, admitted by the same account
  and bound to the same agent. Only regular text channels qualify, not DMs or threads.
  View Channel and Read Message History permission overwrites must match.
- Enable the microphone. The bot and all configured speakers must be able to
  view both channels and read text history. Speakers must be allowed to send
  in the source and pass both channels’ sender filters. The bot needs access
  to channel, role and membership information for these checks.
- A linked call ends on disconnect, when the last participant leaves, or when
  LiveKit reports an unknown or unlisted participant. Do not rely on disconnect
  timing for privacy: secure the room itself before inviting the bot.

#### When the last person leaves

On a manual call, ten seconds after the last human leaves, the bot stops
sharing but stays in the call by default. [Auto-Join](#auto-join-and-auto-listen)
calls leave when the room empties. Closing the viewer does not count as leaving.
Returning before the deadline cancels the timer; returning later does not
restart video. A new share in an already empty channel gets the same grace period.

Set `behavior.voiceCall` on a bot or use the existing [behavior precedence](behavior.md#behavior-precedence).
Each field inherits independently from shared defaults through bot, community,
voice channel type, category and channel. The **configured voice destination** at join
time matters, not the chat that issued the command. These options do not
enable sharing, grant access or change the optional call deadline.

- `stopShareWhenAlone` (default `true`): stop the video like `/unshare`.
- `leaveWhenAlone` (default `false`): leave even without video. Leaving also
  ends any share, regardless of the stop setting. Disable both to do neither.
- `aloneTimeoutSeconds` (default `10`): whole seconds from 0 to 3600.
  Zero means no grace period for a confirmed empty room.

The bot uses LiveKit presence and Fluxer guild member lookups, not audio.
Other bots do not count. Pending lookups can add up to three seconds before
stopping video. An unrecognized identity or failed lookup does not keep a
share alive, but prevents automatic departure until the room is confirmed empty.

Example: leave after 30 seconds in the configured room, but only stop video elsewhere. With one call destination per bot, you can also set all three fields directly in that account’s `behavior.voiceCall`.

```json
{
  "behavior": { "voiceCall": { "stopShareWhenAlone": true, "leaveWhenAlone": false } },
  "accounts": {
    "lab": {
      "communities": {
        "123": {
          "channels": {
            "456": { "behavior": { "voiceCall": { "leaveWhenAlone": true, "aloneTimeoutSeconds": 30 } } }
          }
        }
      }
    }
  }
}
```

<a name="share-a-new-browser-tab-in-a-voice-channel"></a>

### Screen Sharing

Grant the bot **Stream** and set `voiceCall.screenShare.enabled` to `true`.
Use the [account setup](#setup-and-permissions) above. Sharing a browser
tab does not require Live Voice.

As an authorized owner, ask your agent to **share a specific public page**,
for example, “Share your screen and show me https://www.heise.de/”.
When the agent supplies the URL at startup, OpenClaw navigates a new managed
tab before the plugin starts streaming. A page may still be loading.
If you send `@Bot /share` instead, the new tab starts blank. Viewers see only
that tab, not your desktop or an existing tab. The share includes no tab
audio, microphone or camera feed and gives viewers no remote control.

You can ask the agent to navigate the shared tab again. Everyone watching, including people who join later, can see the tab and
any subsequent navigation. Never open sensitive pages. A new tab still uses
the browser profile’s cookies, so use a dedicated profile without private logins.

**Ending a share.** Stopping video does not close the tab. Ask your agent
to close it when you’re done. If you shared during an **existing call**,
closing the tab or losing the browser stream stops video without hanging up.
Cancelling the request while the initial page loads also keeps that call
connected. You can retry the share without rejoining. If sharing itself joined the
room, losing the stream ends that call. The bot still leaves on connection
or authorization loss, an unconfirmed video cleanup or voice-state change,
or when a configured call deadline expires. It does not rejoin automatically.
If it cannot confirm departure, check the voice channel.

Provider sessions and browser streams have separate lifetimes. The screen
capture request still has a 31-minute timeout. Losing the stream during a
call started with `/join` stops video only; a standalone `/share` leaves.

#### Screen sharing settings

Merge this fragment into the channel configuration for an existing, bound
account, replacing the example values:

```json
{
  "accounts": {
    "lab": {
      "voiceCall": {
        "enabled": true,
        "agentId": "demo",
        "communityId": "123",
        "channelId": "456",
        "mediaOrigin": "wss://rtc.example.org",
        "screenShare": { "enabled": true, "resolution": "1080p", "quality": 90, "zoom": 100 }
      }
    }
  }
}
```

**Picture settings.** Set these per account under `voiceCall.screenShare`:

- `resolution`: `1080p` (default, 1920 × 1080) or `720p` (1280 × 720) for
  less bandwidth and processing. Viewers may receive lower quality depending on the connection.
- `quality`: JPEG capture quality from 30 to 90 (default 90), not the video bitrate.
- `zoom`: 50–200 percent (default 100). A smaller value fits more content;
  a larger value makes text bigger. The plugin sizes only the new tab's viewport,
  not the browser's zoom setting. At 80% in Full HD it fits a 2400 × 1350 layout
  into the same 1920 × 1080 stream. Responsive pages may rearrange their layout.

#### Browser and agent tools

The `fluxer_browser_share` tool opens the tab with OpenClaw’s `callGatewayTool`.
The plugin’s `fluxer-for-openclaw.screencast` method keeps the authenticated
Gateway request open while sharing. It requests the
[browser stream](https://docs.openclaw.ai/tools/browser-control#screencast-stream)
with the caller’s existing scopes. This requires authenticated Gateway method
dispatch and `operator.admin`. Direct calls cannot select a tab or get a stream ticket.
The plugin does not pair a device or start a separate operator client.
It requires a local, non-TLS loopback Gateway without an
`OPENCLAW_GATEWAY_URL` override. The viewer uses the SDK-resolved Gateway port,
including `OPENCLAW_GATEWAY_PORT`. Sharing also requires the managed host
profile `openclaw` with Chromium and Playwright, and native LiveKit and Sharp
support. Node-routed browsers, existing-session profiles, peer-to-peer calls
and encrypted grants are not supported.

**Agent tool reference.** You can also explicitly ask your agent to control
the call. The same owner and session restrictions apply.

- If several accounts qualify, the agent must specify `accountId`. In Fluxer,
  only the originating account qualifies. The tool lists which accounts can
  share and offers `start` and `stop` only if an eligible account supports sharing.
- `join` connects silently. `start` joins if needed. Pass the requested public
  HTTP(S) page as `url` with `start` to navigate before sharing. Omit it for a blank tab.
  To navigate, the agent uses the regular browser tool with the returned
  `targetId`, target `host` and profile `openclaw`.
- `status` reports local state, including the `targetId` while sharing,
  not whether viewers receive the stream.
  `stop` ends video without leaving. `leave` ends both video and the call.

<a name="experimental-live-microphone-input-one-speaker"></a>

### Live Voice

To talk to your OpenClaw agent, start with **Standard Voice**. You can hear
the agent reply in the call without a realtime model. Choose **Realtime Voice**
if you want to stream audio as you speak and let a provider detect turns.

#### Microphone setup

Both paths use the same [voice channel and permissions](#setup-and-permissions).
Set `voiceCall.microphone.enabled` to `true` and add one consenting person’s
Fluxer user ID to `voiceCall.microphone.allowFrom`. This lets them opt in;
it does not start listening. The speaker needs access and a matching agent
binding in the voice chat. Screen sharing is not required.

The bot joins muted and publishes no audio by default. Use a dedicated room
with informed participants. A microphone can pick up other voices. Consider
the speech provider, chat visibility and the agent’s tool privileges
before enabling live input.

#### Choose a voice mode

Set `behavior.voiceCall.mode` for the conversation and
`behavior.voiceCall.output.mode` for [where replies go](#spoken-replies).

| Voice mode | What happens when you speak | What you need |
| --- | --- | --- |
| [Standard Voice](#standard-voice) (`stt-tts`, default) | After a pause, OpenClaw transcribes the clip and your agent answers. | Audio transcription. Add speech synthesis and FFmpeg for spoken replies. |
| [Realtime Voice](#realtime-voice) (`agent-proxy` or `bidi`) | A provider receives a continuous audio stream and can speak the reply. The mode determines the agent’s role. | A compatible OpenClaw Talk provider and realtime model. |

#### Standard Voice

Configure [audio transcription](https://docs.openclaw.ai/nodes/audio) in
OpenClaw and leave `behavior.voiceCall.mode` unset or set it to `stt-tts`.
By default the bot replies in the room chat. To hear the answer as well,
configure OpenClaw speech synthesis, install FFmpeg on the Gateway and
set `behavior.voiceCall.output.mode` to `textAndCall`, as shown below.
For speech only, use `call`.

This example connects one bot to an existing agent. Replace all IDs and origins, configure the token reference and grant the owner [command access](commands.md). Channel 222 is for text and 333 is the voice destination. This example explicitly posts both voice note and live speech transcripts in chat. Screen sharing, other bots and DMs stay off.

```json
{
  "channels": {
    "fluxer-for-openclaw": {
      "enabled": true,
      "behavior": { "messages": { "replyToMode": "all" }, "streaming": { "mode": "progress" } },
      "accounts": {
        "lab": {
          "enabled": true,
          "origin": "https://fluxer.example.org",
          "token": { "source": "env", "provider": "default", "id": "FLUXER_LAB_TOKEN" },
          "access": { "communityIds": ["123"], "channelIds": ["222", "333"] },
          "voiceCall": {
            "enabled": true,
            "agentId": "demo",
            "communityId": "123",
            "channelId": "333",
            "mediaOrigin": "wss://rtc.example.org",
            "microphone": { "enabled": true, "allowFrom": ["789"] }
          },
          "behavior": {
            "voiceNote": { "showTranscript": true, "transcriptReply": true },
            "voiceCall": { "input": { "showTranscript": true }, "output": { "mode": "textAndCall" } }
          }
        }
      }
    }
  },
  "bindings": [
    { "agentId": "demo", "match": { "channel": "fluxer-for-openclaw", "accountId": "lab" } }
  ]
}
```

You’re ready to [start a conversation](#start-a-conversation) with `@Bot /join`
and `@Bot /listen`. You can skip the Realtime Voice setup.

<a name="realtime-voice-experimental"></a>

#### Realtime Voice

Keep the same microphone and account setup. For realtime conversations,
[OpenClaw Talk](https://docs.openclaw.ai/nodes/talk) handles audio instead of
the clip transcription and speech synthesis used by Standard Voice. Choose
one of two values for `behavior.voiceCall.mode`:

- `agent-proxy`: OpenClaw processes final user transcripts in the bound agent's
  account-scoped room conversation. The realtime provider speaks the answer.
- `bidi`: the provider converses directly and can consult the same agent using
  the SDK's consult tool. Direct conversation history lasts for this connection.
- **GPT-Live exception for both modes:** the provider controls timing,
  interruption and when to consult the agent. Even in `agent-proxy` not every
  transcript is forwarded. The SDK still applies the selected mode's tool
  policy. With `talk.realtime.brain: "none"`, native delegation is disabled.
  This setting also disables agent tools for ordinary `bidi` providers and
  prevents starting an `agent-proxy` session that requires forced delegation.
  Microphone permission does not grant owner privileges.

On the Gateway, select `talk.realtime.provider` explicitly. Keep credentials, model and default
`speakerVoice` in `talk.realtime.providers.<id>`. Use a provider with a server
bridge supporting 24 kHz mono PCM16, final transcripts and the chosen mode.
An API account or additional charges may be required.

For [GPT-Live](https://docs.openclaw.ai/providers/openai/voice-and-speech)
with a ChatGPT subscription, sign in to OpenAI on the Gateway for the bound
agent. Set `talk.realtime.provider` to `openai` and `talk.realtime.model` to
`gpt-live-1.1-codex` (ChatGPT sign-in only, no Platform API key fallback).
Use a compatible GPT-Live voice or omit the voice override. Fluxer uses
OpenClaw's Gateway relay; it does not read OAuth credentials. This requires
a host with GPT-Live relay support (SDK tested on OpenClaw 2026.12.24).

For a realtime model that supports `cedar`, merge this room override into
the Fluxer channel configuration. Replace the community and channel keys with
your own IDs (community `123` and room `333` in the Standard Voice example).
The mode and optional speaker voice inherit independently.

```json
{
  "accounts": {
    "lab": {
      "communities": {
        "222": {
          "channels": {
            "333": {
              "behavior": {
                "voiceCall": {
                  "mode": "agent-proxy",
                  "realtime": {
                    "speakerVoice": "cedar"
                  },
                  "input": {
                    "showTranscript": true
                  },
                  "output": {
                    "mode": "textAndCall",
                    "interruption": "cancel"
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
```

**Audio and privacy.** After you opt in, audio including background sounds
from your microphone can reach the provider. Everyone in the call can hear
playback. Disconnecting or revoking consent closes the session; already
submitted work cannot be undone. Retry with a fresh `@Bot /listen` after
correcting a provider, binding or SDK error. The plugin does not silently
fall back to another mode.

**Voice changes during a call.** In `agent-proxy`, ask **by voice** to list
available voices or switch to one by name. A typed request is not bound to
the call. This needs native voice selection, a provider voice catalog and
permission to use OpenClaw's `talk_voice` tool. The read-only `bidi` policy
excludes this tool. The selection is scoped
to this listening session. A switch opens a replacement provider session
without rejoining the room or changing saved settings. Direct provider chat
history may reset; the agent keeps the same room or invited session. Check the active
voice with `@Bot /voice status`.

#### Start a conversation

Use the same commands for either mode. To skip the manual steps with prior
consent, see [Auto-Join and Auto-Listen](#auto-join-and-auto-listen).

1. An authorized owner sends `@Bot /join` if the bot is not already in the room.
   As the configured speaker, join the same voice room on one device.
2. In **that voice room’s chat**, send `@Bot /listen` with a real bot mention.
   Only your current connection qualifies. The bot can wait for your device
   to publish its microphone track. The confirmation alone does not prove
   the bot is receiving audio.
3. Enable your microphone, speak a short sentence, pause and check for the
   reply. The bot uses your identity and the mention from `/listen` for each
   turn. It does not automatically interpret speech as commands.
4. Send `@Bot /unlisten` to revoke consent without ending video or the call.
   Only the configured speaker can opt in or revoke consent. An owner can
   end both video and the call with `/leave`. Without standing consent, if you leave, reconnect, lose
   your microphone track or replace it, you must opt in again. The bot
   discards pending audio but cannot undo processing that has already occurred.

Send `@Bot /voice status` in the voice room chat to check your connection and mode.

<a name="multiple-speakers-experimental"></a>

#### Multiple speakers

To admit more than one person, change the microphone object in the
[Standard Voice example](#standard-voice) to `"microphone": { "enabled": true, "multiSpeaker": true, "allowFrom": ["789", "790"] }`.
Use distinct human user IDs. Without `multiSpeaker`, only one ID is accepted.
An entry is permission to opt in, not permission to listen automatically.
Each person sends their own `@Bot /listen` in the voice chat, can check their
own `@Bot /voice status` and revokes only their own input with `@Bot /unlisten`.
With manual consent, a lost microphone or failed provider connection requires
that speaker to opt in again. A room disconnect ends all inputs.

**What can speakers follow up on?** Everyone shares one OpenClaw agent
session for the room (or the explicitly invited text session). Each request uses the speaker’s identity, not the bot
owner’s. What the agent knows depends on which turns reach it:

- **Standard Voice (`stt-tts`):** Each speaker’s microphone is transcribed
  separately. The transcripts go to the same agent, so one person can ask
  “Will it rain in Berlin today?” and another can follow up with “And tomorrow?”
- **Realtime Voice (`agent-proxy`):** The agent normally receives each final
  transcript and the provider speaks the answer. GPT-Live is an exception.
- **Realtime Voice (`bidi`) and GPT-Live in either mode:** The provider
  decides when to consult the agent. If it answers the first question
  directly, the next speaker may need to repeat the topic and location.

Realtime Voice opens a separate provider connection for each speaker.
Each has its own conversation history and voice selection. Hearing a reply
in the room does not add it to another speaker’s provider history. More
connections can increase costs.

Spoken replies play one at a time on a shared audio track. Only invite
people who may see or hear the room’s context. For a record of the meeting,
use [Meeting Transcripts](#meeting-transcripts) separately.

<a name="replies-to-live-speech"></a>

#### Spoken replies

When you speak after opting in, the bot can post your agent’s answer in chat,
play it in the call or do both. Set `behavior.voiceCall.output.mode` directly
on the account, or override it in the configured destination’s
[behavior scope](behavior.md#behavior-precedence). This setting applies only
to ordinary final answers to live microphone input. It does not reroute
voice notes, explicit attachments, commands or tools.

| `behavior.voiceCall.output.mode` | Where the answer goes | Standard Voice | Realtime Voice |
| --- | --- | --- | --- |
| `text` | Room chat only | Default | Supported |
| `call` | Played in the call only | Supported | Default |
| `textAndCall` | Both chat and call, without an extra voice note | Supported | Supported |
| `voiceNote` | One native voice note in the room chat | Supported | Not supported |

For `call` and `textAndCall`, grant the bot **Speak**. Everyone in the
call, including late arrivals, can hear the answer. Use headphones to avoid
feeding the answer back into your microphone. [Live transcripts](#live-transcripts)
are independent of where the answer goes.

**Realtime Voice.** The provider supplies the audio. Chat replies are
standalone posts. For provider-generated answers, text output requires
final assistant transcripts from the provider.

**Standard Voice.** Chat replies follow the room’s reply policy.
Spoken modes require OpenClaw speech synthesis and FFmpeg. The plugin reuses
speech that OpenClaw has already generated for the reply. Otherwise it asks
OpenClaw to synthesize the reply in the configured voice, even if automatic
text-to-speech (TTS) is off. This can send answer text to the configured provider and incur its
normal costs. Automatic TTS may still incur costs in text mode; its audio is
not posted. Before requesting speech, the plugin truncates long answers to OpenClaw’s speech limit.
Each clip is limited to 180 seconds and 10 MiB. A speech failure
posts a neutral notice instead of redirecting a call-only answer into chat. With `textAndCall`, text goes first.

For playback, the bot temporarily unmutes its
own connection, publishes a synthesized audio track (never a local microphone), waits up to
five seconds for a subscriber, plays the speech and remutes. Stop listening or leave to cancel playback. Wait for the answer to
finish before starting or stopping a screen share.

#### Live interruptions

**Realtime Voice** uses provider turn detection. Both `pause` and `cancel`
request an interruption and clear queued audio when someone speaks. Playback
does not resume. `ignore` requests no interruption. Support depends on the provider.

**Standard Voice.** If someone speaks while the bot is answering aloud, the bot pauses by default
and resumes after the room goes quiet. The following settings under `behavior`
apply to room playback (`call` and `textAndCall`). They do not retract a text
answer, change voice notes or undo agent actions.

- `voiceCall.output.interruption`: `pause` (default) yields to remote speakers and
  resumes the same audio near the point of interruption. `cancel` waits to
  start but drops the rest if interrupted. `ignore` speaks over other people.
- `voiceCall.output.resumeSilenceMs`: continuous quiet needed after all remote speakers
  stop, including before the first frame (default 1500, range 0–60000).
- `voiceCall.output.resumeTimeoutSeconds`: maximum wait per pause, including quiet
  and pending question detection (default 15, range 1–300). Expiry discards
  the remaining audio, not the call. Keep the quiet interval shorter than this.

Only LiveKit's active-speaker events are used for participants who have not opted in. The bot
ignores its own track. No extra microphones are subscribed. Actual timing
depends on speaker events, buffering and network latency; resume is estimated
from the local audio queue, not a remote playback acknowledgment.

During `pause`, the plugin may ask OpenClaw to transcribe the consenting
speaker’s next accepted clip before the agent handles it. If the transcript
contains a question mark or starts with a common German or English question
opening, the plugin stops the older reply’s playback. This is a heuristic,
not semantic detection. Other people can pause playback but cannot submit
questions through their unsubscribed microphones. Agent turns remain ordered.
A new clip still follows normal dispatch, including short interjections.

#### Live transcripts

These settings show what a speaker says to the agent. They do not control
[voice notes](#voice-notes) or [meeting transcripts](#meeting-transcripts).

To let everyone in the room chat read what you say, enable
`behavior.voiceCall.input.showTranscript` (default `false`). The bot posts
live transcripts independently of `behavior.voiceNote.showTranscript`. Set
`behavior.voiceCall.input.transcriptStyle` to `quote` (default, a Markdown block quote),
`embed` (a teal card) or `text` (a regular chat message). All three start with 🎙️ **Speaker:** and the first words
on the same line. Provider line breaks are preserved; the client wraps text
to fit. Each part of a long transcript repeats the speaker label. The style
inherits [like other behavior fields](behavior.md#behavior-precedence).
For example, set `"transcriptStyle": "embed"` in
`communities.<id>.channels.<id>.behavior.voiceCall.input` to change only one room. It does not
enable recording or transcript posting, or change ordinary voice notes.

Visible live transcripts are standalone posts labeled with the speaker.
In Standard Voice, automatic chat replies follow the room’s reply mode and target the first
published transcript part. Without a visible transcript they have no reply
reference. Neither the transcript nor the answer links to the opt-in command.

To keep live speech out of the room chat, set `behavior.voiceCall.input.showTranscript`
to `false` and `behavior.voiceCall.output.mode` to `call`. This does not disable
control notices, provider processing or the agent's own history.

##### Standard Voice clip timing

LiveKit active-speaker changes delimit 48 kHz mono PCM with up to 500 ms of
in-memory lead-in. Set `behavior.voiceCall.input.endSilenceMs` (0–10000 ms, default
1500) to wait after the last inactive-speaker signal. Speaking again before
the timer expires keeps the same clip open. Zero closes immediately; 300
restores the shorter tail. Longer waits also delay transcription. The setting
inherits down to the room and is resolved at `/listen`. It does not change
`behavior.voiceCall.output.resumeSilenceMs`: in pause mode playback waits for both quiet and any
pending clip/question check, not the sum of the two timers.

The plugin splits continuous speech into 60-second clips and keeps at most
three waiting clips before it stops receiving audio. It passes each clip as
a temporary WAV to the same OpenClaw transcription service used for voice
notes. The plugin does not post the microphone recording to Fluxer.

Check that the first and last syllables come through, the bot does not
receive a bystander’s microphone track and a new connection requires fresh
consent unless [Auto-Listen](#auto-join-and-auto-listen) is configured.
With [multiple speakers](#multiple-speakers), each approved microphone has its own input stream.

<a name="hands-free-voice-room"></a>

### Auto-Join and Auto-Listen

Use `voiceCall.autoJoin` to bring the bot into the room when someone arrives.
Use `voiceCall.microphone.autoListenFrom` to let consenting speakers talk
without sending `@Bot /listen` each time. Both are optional and independent of
[meeting transcripts](#meeting-transcripts).

For a personal room, keep the agent binding and speech setup from
[Standard Voice](#standard-voice). This example plays replies in the call
and keeps live speech out of the chat. Add a user ID to `autoListenFrom` only
with that person’s explicit consent to automatic listening on each visit.

```json
{
  "accounts": {
    "lab": {
      "enabled": true,
      "origin": "https://fluxer.example.org",
      "token": { "source": "env", "provider": "default", "id": "FLUXER_LAB_TOKEN" },
      "access": { "communityIds": ["123"], "channelIds": ["333"], "channelAllowFrom": { "333": ["789"] } },
      "voiceCall": {
        "enabled": true,
        "agentId": "demo",
        "communityId": "123",
        "channelId": "333",
        "mediaOrigin": "wss://rtc.example.org",
        "autoJoin": true,
        "microphone": { "enabled": true, "allowFrom": ["789"], "autoListenFrom": ["789"] }
      },
      "behavior": { "voiceCall": { "input": { "showTranscript": false }, "output": { "mode": "call" } } }
    }
  }
}
```

Do not add a room rule to `transcripts.autoStart` for conversation alone.
Speech still goes through the configured speech service and agent session;
this is not a private or off-the-record mode. Everyone in the call can hear replies.

- **Join:** `voiceCall.autoJoin` joins once on verified human occupancy, including
  an occupied startup snapshot. It needs gateway voice states and one shard.
  Other bots cannot trigger it. The bot leaves after the room is empty for
  `aloneTimeoutSeconds` (default 10 seconds). If someone returns as that
  timer expires, the bot waits for confirmed cleanup before rejoining once.
  An owner’s `/leave` cancels pending automatic joins, even during disconnect
  or participant verification. A gateway reconnect, missing roster or
  unresolved identity is not proof of vacancy. Automatic joining resumes
  only after a confirmed empty room and a new human arrival. The pause is
  scoped to the running account, not persisted across restarts. The call
  duration limit also requires a new occupancy transition. No browser
  control is granted.
- **Meetings after leave:** In an auto-join room, `/leave` also withdraws
  occupancy from OpenClaw's `whenOccupied` watcher before disconnecting.
  This cancels scheduled retries. An operator can still start a separate
  transcript without restarting automatic conversation. This is not a
  global recording switch: continuous rules do not use occupancy, and
  the SDK does not identify the trigger of a start already dispatched
  by Core but not yet received by the plugin.
- **Listen:** Only add an ID to `microphone.autoListenFrom` after that person
  explicitly agrees to automatic listening on each visit to this room.
  `microphone.enabled`, `allowFrom` and the normal sender rules still apply.
  During a device handover, automatic conversation pauses while two devices
  overlap. Once only one remains, the bot checks standing consent and sender
  access again, even if you last enabled the microphone manually. A manual
  opt-in alone never transfers to another device.
  Wait for the new room notice before speaking. If the notice
  fails, automatic listening does not start. Without auto-join this also works
  when a manual call or a meeting opens the room. Omit the list to require
  `@Bot /listen` every time.
- **Stop:** `@Bot /unlisten` suspends your automatic input, even on re-entry,
  until a manual `@Bot /listen` in the call or an account restart. Remove the ID
  from the configuration to withdraw standing consent permanently. A separate
  meeting may still record you. If both automations run, stopping the meeting
  leaves the automatic conversation connected.

<a name="experimental-meeting-transcripts"></a>

### Meeting Transcripts

Use OpenClaw’s built-in meeting transcription to capture conversations in
Fluxer voice channels, with speaker names and timestamps. The plugin supplies
the audio through the `fluxer-voice` source. You do not need Live Voice or
a realtime model.

**Get consent before starting.** Use a dedicated voice room, inform everyone
(including later arrivals) and agree on who can access the transcript, the
STT provider and retention. A microphone may pick up bystanders. The room
notice is not a consent check. If anyone objects, stop capture.

#### Start and stop a meeting

1. Enable the [voice destination](#setup-and-permissions)
   for a connected account. The bot needs **View Channel**, **Connect**, access
   to member lookups and permission to send messages in the voice room.
   Leave `voiceCall.screenShare` and `voiceCall.microphone` off for a silent
   meeting. Neither browser access nor an agent voice session is needed.
2. Enable [native audio transcription](https://docs.openclaw.ai/nodes/audio)
   with a working STT provider. Do not disable `tools.media.audio.enabled`
   or `transcripts.enabled`. Meeting STT is separate from any conversation
   and may incur additional charges.
3. As an OpenClaw operator, use the native
   [transcripts tool](https://docs.openclaw.ai/cli/transcripts#agent-tool).
   For example, with account `lab`, community `123` and voice room `456`, send
   `{"action":"start","providerId":"fluxer-voice","accountId":"lab","guildId":"123","channelId":"456"}`.
   Use the exact configured IDs. Joining a call alone never starts a meeting.
4. The bot joins muted or reuses the call already in that room. By default it posts a
   visible transcription notice **before** subscribing for the meeting. If
   posting fails, capture does not start. Stop with
   `{"action":"stop","sessionId":"RETURNED_SESSION_ID"}`. Only a meeting-owned
   call disconnects. After transcription starts, an authorized speaker can send
   `@Bot /listen` in the voice room chat without a second `/join`. Only new
   speech after opt-in goes to the conversation. `/unlisten` ends that
   participation, not the meeting. Stopping a meeting that joined the room
   also ends conversation on that call. To keep talking after transcription
   stops or to share a screen, have the owner `/join` **before** the meeting.
   Leaving the call ends both.

The meeting captures separate microphone tracks from verified human accounts,
not screen audio, bots or unknown users. It attributes speech to Fluxer user
IDs with clip start and end times. Multiple devices for one user are ambiguous:
use one connection per person. Meeting speech never becomes agent input or
commands, and being recorded grants no access. An independently opted-in
conversation continues under its own permissions. Live chat text is off by default. OpenClaw handles storage, access, notes and summaries;
use **Meetings** or `openclaw transcripts list` to find them.

#### Start automatically when occupied

Only configure this for a dedicated
meeting room with prior informed consent from everyone (including later
arrivals) and a permanent notice about the archive and who can read it.
In the **global** OpenClaw config, not the Fluxer channel, set
`transcripts.autoStart` to an array containing
`{"providerId":"fluxer-voice","accountId":"lab","guildId":"123","channelId":"456","whenOccupied":true}`.
Restart the channel and gateway after changing this rule. The gateway must
deliver room voice states. A verified human presence triggers OpenClaw's
native start; bot-only occupancy, other rooms and unknown identities do not.
OpenClaw controls the empty-room grace period and session reuse. With the
default notifications, wait for the start notice before speaking; departures, startup and provider delays can
cause gaps. Stopping a session does not disable a configured auto-start rule.

#### Optional live meeting text and notices

Configure `transcription` and `transcriptionNotices` inside the bot account’s `voiceCall`, not in the
conversation’s `behavior.voiceCall`. Example for a room where everyone has
agreed to transcription **and** sharing the text in chat:

```json5
{
  transcription: { showTranscript: true, showSpeaker: true, showTimestamp: true },
  transcriptionNotices: { start: true, stop: true, warnings: true, onJoin: true }
}
```

- `showTranscript` (default false) posts final speech segments to **that voice
  room’s chat** after archive delivery, not as agent requests. Everyone with
  access to chat history can read these copies, including people without
  archive access. Turning posting off does not delete previous messages.
- `showSpeaker` and `showTimestamp` default to true. The display uses the member
  nickname, display name, username or Fluxer ID, and the clip start time in UTC.
  Names may not be unique. Hiding either field does not anonymize the archive.
- `start`, `stop` and `warnings` default to true. The first is a required
  announcement **if enabled**. Disabling it permits capture without a message:
  arrange permanent disclosure and consent first. A failed start announcement
  blocks capture and returns a safe reason to the operator. If capture is
  revoked, the original connected bot can still post the fixed stop notice.
  There is no automatic pin.
- With `warnings` enabled, short English notices identify the affected step:
  participant verification, microphone, recognition, archive or chat. For
  example, “Transcription blocked by OpenClaw policy.” differs from “Could
  not save a transcript segment.” A missing model is reported when the SDK
  identifies it. Track endings, silence and empty results without a failure
  signal stay diagnostic only. Raw provider messages are never posted.
- There is no meeting-wide warning limit. Identical pending notices share
  one post. Failed warnings can retry on an independent meeting warning,
  a successful regular post or at normal stop, even without live text.
  Further rejected posts or a full chat queue do not trigger retries.
  If delivery fails, check `fluxer_meeting_chat_failed` for
  the notice and safe reason. Neither chat nor a process that has stopped
  can guarantee delivery. A chat failure does not roll back archived text.
- `onJoin` (default false) reminds the room when a verified human arrives during
  capture. It does not announce the initial roster, identify newcomers or ping
  them. It is not a consent check or a prerequisite for subscribing.
- Chat delivery is best-effort. Slow delivery, disconnect or a backlog of 128
  pending posts may leave chat gaps without blocking the archive. Configure
  before starting; changes during a meeting can end capture.

#### Meeting limits

One meeting per account, up to 20 microphones, 15-second clips,
four concurrent STT requests and a backlog of 128 clips or 64 MiB per meeting.
A normal stop waits up to 10 seconds for recognition. A disconnect cancels
unfinished recognition immediately. Both skip unfinished clips and allow up
to four more seconds to append already transcribed results in submission
order. Unfinished speech, a stalled archive, excess audio, failed lookups,
lost tracks or provider errors can leave gaps (`fluxer_meeting_transcription_gap`).
One failed membership check is retried once. After a second failure or
microphone loss, a participant may need to reconnect before being included.
Parallel results are appended in clip submission order; use timestamps to
interpret overlapping speakers. Empty-room departure rules and any account
`voiceCall.maxDurationMinutes` apply whether the meeting starts its own
call or uses the remaining time on an existing call.
Connection loss ends the capture. Check Meetings before restarting.
