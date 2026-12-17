# Changelog

## Unreleased

### Changed

- Identify the input kind, processing stage and safe failure category in [inbound diagnostics](docs/diagnostics.md#identify-a-failed-message). Voice failures now appear at warning level without tracing (#253).

### Breaking changes

- [Reaction menus](docs/commands.md#reaction-menus) now default to off. Set `behavior.fluxer.reactionMenus.enabled` to `true` to restore menus. Customize individual commands and the selection timeout in the same scope (#237).

- [Migrate legacy status cards](docs/migration.md#migrate-status-cards) to `behavior.streaming` and `behavior.fluxer` (#198). All `statusCard*` keys and `behavior.toolProgressMessages` are removed without aliases. Use `behavior.fluxer.toolProgressMessages` for standalone tool updates. Streaming is available only in behavior scopes.

### Added

- Browse the [documentation by topic](docs/README.md).

- Use reaction menus for `/model`, `/think`, `/reasoning` and `/verbose` in authorized one-to-one DMs (#235).
- Opt in to [status icons on live tool rows](docs/streaming.md#fluxer-options) with `behavior.fluxer.toolStatusIcons` (#207).

- [Review effective DM and community access](docs/access-control.md#check-who-can-reach-the-bot) in OpenClaw Doctor and security audits, including leftover DM wildcards and incomplete channel sender filters (#188).

- Opt in to inline file counts for each successful patch on live status cards with `behavior.fluxer.patchSummary` (#180).

- Opt in per account to [find text channels and approved DM recipients by name](docs/messaging.md#find-a-destination-by-name) (#185).
- Run `openclaw channels status --probe` to check Fluxer bot authentication and posting permissions in configured community text channels without sending a test message (#187).

- Account status now explains missing or invalid Fluxer settings and suggests a fix for each affected enabled bot (#186).

- When OpenClaw confirms a saved continuation before a restart, Fluxer can leave a note on the existing progress card (#175).

- Set `behavior.fluxer.plan` to `false` to hide plan steps and explanations on status cards. Plans remain visible by default when OpenClaw supplies them (#169).

- Answer OpenClaw exec requests with `/approve` in the originating community channel or DM while the agent waits. [Configure text approvals](docs/approvals.md) for command owners (#184).

- Optionally show a rolling list of status notes with configurable timestamps and emoji above native progress details. The default headline layout is unchanged (#208).

- Configure status reaction emojis and timing, update one answer preview in blocks, or opt into minimal commentary and visible subtask counts (#200, #179).

- Stream answers in place with `behavior.streaming.mode: partial` (#196). Use `behavior.streaming.preview` to hide tool activity or show raw commands. Previews default to command status independently of progress cards.
- Use OpenClaw progress drafts with `behavior.streaming.mode: progress`. Configure tool activity, command display, commentary (#167), narration and row limits per conversation scope. Cards use native tool icons and can show plans, approvals, file change statistics, subagent activity and context compaction when supplied by OpenClaw.
- Enable the elapsed clock and selected model with `behavior.fluxer.clock` and `behavior.fluxer.model`. Customize the heading with `behavior.streaming.progress.label` (#194).

### Fixed

- Honor the effective `replyToMode` for immediate `/stop` acknowledgements, reaction menu pages and selection results in DMs and community channels (#239).

- Bind forwarded exec approval results to the original authorized Fluxer DM without granting general DM access (#233).

- Support [Fluxer Cloud discovery](docs/setup.md#2-connect-it-to-an-agent) at `https://fluxer.com` with Fluxer.js core and ws 3.5.0. Previous split hosts remain scoped to `https://fluxer.app`; discovery redirects are not followed (#226).

- Reply to the original message when OpenClaw evicts a previously queued follow-up. Leave immediate rejection notices to OpenClaw (#172).

- Keep established DM records across equivalent server address spellings. [Upgrade with the original address](docs/direct-messages.md#return-to-an-existing-dm) before changing it (#122).

- Report messages interrupted by a configuration reload as `inbound_config_changed`. Clean up staged attachments on rejection before session recording and preserve files already handed to OpenClaw (#121).

- Deliver `/approve` confirmations without waiting for the active turn to finish, so subsequent decisions can reach OpenClaw (#212).

- Report confirmed parts of long DM replies to OpenClaw even with status cards off. An interruption between parts now counts as a partial delivery (#176).

- Refresh the model label after a model switch even when the visible subtask count is the only activity on the card (#181).

## 0.3.11 — 2026-12-16

### Added

- Give agents Fluxer-specific message tool hints for replies, formatting, voice notes, explicit mentions, reactions, stickers, polls and pins (#189, #191).
- Show the latest assistant progress note in a live status card with `behavior.statusCardCommentary` (off by default, #167).

## 0.3.10 — 2026-12-16

### Added

- Acknowledge community mentions and replies by default. Use OpenClaw message settings or inherited Fluxer behavior to change the emoji, include DMs, enable status reactions or opt out (#162).

### Fixed

- Honor DM `replyToMode` when OpenClaw automatically links message-tool sends to the current message. Explicit replies still work (#163).

## 0.3.9 — 2026-12-16

### Added

- List, pin and unpin messages in authorized community text channels using the OpenClaw message tool (#156).
- Configure one-to-one replies, link previews, quoted context, status cards, tool progress and voice behavior with shared and per-account `dm.behavior` overrides (#158).

## 0.3.8 — 2026-12-14

### Added

- Configure standalone tool progress with inherited `behavior.toolProgressMessages`. With a live status card, routine standalone tool lines are hidden by default.

### Fixed

- Keep visible tool rows and counts when Codex emits a suppressed duplicate for the same call.
- Open setup and configuration guides on GitHub from the ClawHub package listing instead of downloading Markdown files.

## 0.3.7 — 2026-12-14

### Added

- Inherit chat behavior per setting across plugin, bot account, community, channel class, category, and room. Existing configurations continue to work without migration.

### Changed

- Reorganize the configuration guide around access, routing, and inherited behavior, with a complete project-channel example.

## 0.3.6 — 2026-12-13

### Added

- Scope mention-free replies in private text channels to selected communities, without listing individual channels. Existing access rules still apply.

### Fixed

- Explain when Fluxer rejects poll creation because the bot is not enabled for polls.

## 0.3.5 — 2026-12-13

### Added

- Add `mentionFreePrivateChannels` to let humans chat without a mention in verified private community text channels. Other community channels require a mention or direct reply while this option is enabled. Channel, sender and bot access rules still apply.
- Create native non-anonymous polls and read expiry, finalization and visible aggregate results in supported Fluxer text channels.

### Changed

- Reorganize setup and configuration documentation around common tasks, permissions and troubleshooting.

## 0.3.4 — 2026-12-12

- Add explicit user mentions to community text sends through the OpenClaw message tool. Only opted-in user IDs in leading tags are pinged; ordinary sends, role and mass mentions, and automatic reply pings remain suppressed. Existing inbound allowlists and loop protection are unchanged.
- Verified in automated native message-tool tests; no live Fluxer test was performed.

## 0.3.3 — 2026-12-11

- Treat temporary DM participant lookup failures and transient community destination lookup failures as retryable before sending. Preserve explicit cancellation and permanent denials; do not retry an uncertain message POST.
- Allow slow, progressing voice transfers and inbound attachment downloads to finish within size-based deadlines. The next attachment gets a fresh attempt after the first timeout; after two timeouts in one message, remaining files are skipped.
- Incoming voice notes must declare a valid size and match it exactly before transcription. An authorized `/stop` now cancels active media preparation in the same conversation before it reaches the agent.
- If a stopped or timed-out transcription still occupies its slot, reply to the next voice note with guidance to resend later or use text.
- Support OpenClaw stable releases from `2026.11.12` and add support for the `2026.12.12` prerelease series from `beta.1`.
- Live-tested on OpenClaw `2026.12.12-beta.1`: installed 0.3.3 and verified that an incoming text message in a self-hosted Fluxer community channel received the expected automatic reply.
- Strengthen packaging and regression tests for SDK imports, model selection persistence, native plugin discovery and per-account inbound queue behavior. Queue scheduling itself is unchanged.
- Accounts with DMs disabled can start when the SDK exposes ingress without `resolveStable`. Accounts with DMs enabled still require that method and report its absence before connecting.

## 0.3.2 — 2026-12-07

### Added

- Add or remove the bot’s own Unicode or custom emoji reactions in community channels.
- Send up to three community stickers in one message and receive sticker metadata, including on sticker-only messages.
- Start a one-to-one DM with `user:<id>` when the selected bot lists that recipient in `outboundDmRecipients`. Incoming bot DMs require an exact `botAllowFrom` match as well as admission under the receiving bot’s DM policy.
- Deliver later results to an established human DM when the originating session, bot and participant still match and current policy permits delivery.
- Enable `fluxer.delivery` to trace delivery outcomes in the Gateway log without logging message contents. Diagnostics are off by default.
- Follow the setup guide to create a Fluxer bot token and configure it in OpenClaw.

### Fixed

- Community sends now keep the configured reply reference whether the destination uses a numeric channel ID or its Fluxer-prefixed form, including for voice replies.
- Deferred final replies recognize a single unnamed bot’s bound `per-channel-peer` DM session. Ambiguous multi-account sessions remain ineligible.

### Compatibility

- Extend SDK coverage beyond OpenClaw 2026.12.2 to 2026.12.3, 2026.12.4 and 2026.12.6-beta.1; admit later prereleases in the same 2026.12.6 line. Keep the plugin API minimum at 2026.11.12.
- Package tests cover multipart filenames, MIME types and unchanged attachment bytes on both automatic replies and explicit sends.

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
