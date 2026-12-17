# Files and voice notes

[Development documentation](README.md) · [Published version](README.md#published-version)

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
