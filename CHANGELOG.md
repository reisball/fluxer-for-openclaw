# Changelog

## Unreleased

- A background result can return to an established 1:1 DM when a single unnamed bot uses a bound `per-channel-peer` session.

- Initiate a one-to-one DM with `user:<id>` when the selected bot explicitly lists that user in `outboundDmRecipients`.

- Native message-tool sends to the current community channel now inherit the configured reply reference whether the destination is a bare channel ID or a Fluxer-prefixed ID.
- Send proactive messages to an established one-to-one DM. The same bot must previously have received an admitted message from the participant, and current DM policy must still allow delivery.

## 0.3.1 — 2026-12-05

### Changed

- Fluxer can now show link previews in ordinary outgoing bot text by default. To keep the 0.3.0 behavior, set `linkPreview: false` for each bot that should suppress previews.

- Text replies now use up to 3,900 characters per message. Tables that fit stay intact; oversized tables are reformatted before splitting.

### Fixed

- Static and animated Fluxer community emoji are no longer cut in two at a message boundary.

## 0.3.0 — 2026-12-04

### Added

- **Multiple bots on one Gateway.** Connect bots to different Fluxer instances and route each community or channel to the OpenClaw agent you choose.
- **Direct messages per bot.** Enable one-to-one DMs with pairing, an allowlist, or open access. DMs are off by default.
- **Session commands in Fluxer.** Use `/status` to inspect the session, `/stop` to interrupt a running turn, and `/new` to start with a fresh conversation context. In community channels, `/model`, `/think`, `/reasoning`, and `/verbose` offer numbered reaction menus.
- **Text after voice replies.** Set `captionedFinalText: true` to post the final answer as a separate text message after an automatic voice reply. Off by default; excludes ACP sessions.

### Changed

- **Live status cards** remain off by default. When enabled, they now appear as standalone messages. Set `statusCardReply: true` to link each card to the message that triggered it.
- **Native voice notes** now accept Ogg/Opus, WebM/Opus, MP3, and M4A/AAC in addition to WAV. Compatible PCM WAV needs no conversion; other supported formats require FFmpeg.
- **Community filters** are now optional. Restrict a bot to selected communities, channels, or senders when needed; Fluxer permissions still apply.

### Fixed

- **Routing after configuration changes.** New and queued community messages follow the updated agent binding instead of reaching the previous agent.
- **Voice transcription across bots.** A slow transcription on one bot no longer blocks voice messages from being transcribed on another.

### Upgrade notes

DMs that previously shared the default bot’s main session now use a separate account-and-peer session. Existing history is not moved. Review your bot installation and bindings before broadening community filters.

Requires Node.js 24.16+ (24.x) or 26.1+ and OpenClaw 2026.11.12 or later. Package checks cover OpenClaw 2026.11.12, 2026.12.1 and 2026.12.2. See the [setup guide](https://github.com/reisball/fluxer-for-openclaw/blob/92fb9257cb8200111027572ba7a9a03ccf4a881d/docs/setup.md) for a first reply or the [configuration reference](https://github.com/reisball/fluxer-for-openclaw/blob/92fb9257cb8200111027572ba7a9a03ccf4a881d/docs/configuration.md) for settings and bindings.

### Known issues

- A normal voice response sent through the explicit `message` tool can lack a link to the original message even when `replyToMode` is set. An explicit `replyTo` still works. (#67)
- An outgoing native voice note may show `0:00` before playback starts. The audio plays and the duration is shown during playback. (#62)
- Deferred results cannot reuse the original turn’s authority to reply in a 1:1 DM ([#82](https://github.com/reisball/fluxer-for-openclaw/issues/82)).

## [v0.2.0](https://github.com/reisball/fluxer-for-openclaw/releases/tag/v0.2.0) — 2026-12-02

Fluxer for OpenClaw 0.2.0 adds richer file sharing and more control over replies and voice transcripts.

- Send images and exchange other files, including PDFs and plain text. Configure inbound and outbound attachment limits separately. The bot explains when it cannot read incoming attachments.
- Configure automatic reply linking with `replyToMode` and optionally include quoted reply context with `includeReplyContext`.
- Optionally show voice transcripts in the conversation. Transcripts are standalone posts by default when enabled; `voiceTranscriptReply` links them to the original recording instead.

### Known issues

- A spoken response to a voice message can arrive without a reply link, even with `replyToMode: "first"`. Observed in a self-hosted Fluxer setup; tracked in [#67](https://github.com/reisball/fluxer-for-openclaw/issues/67).

Download `reisball-fluxer-for-openclaw-0.2.0.tgz` from the release assets and follow the [setup guide](https://github.com/reisball/fluxer-for-openclaw/blob/v0.2.0/docs/setup.md). Requires Node.js 22.16+ and OpenClaw 2026.11.12 or newer.

## [v0.1.0](https://github.com/reisball/fluxer-for-openclaw/releases/tag/v0.1.0) — 2026-11-30

First release of Fluxer for OpenClaw.

- Send and receive text with linked replies and typing indicators.
- Receive images and send or transcribe native voice messages.
- Enable live tool status cards and an optional turn summary.

Tested with OpenClaw 2026.11.12. See the [setup guide](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/setup.md).
