# Changelog

## 0.6.2 — 2027-01-01

### Added

- You can now [answer an agent’s question](docs/reactions.md#agent-questions) by typing a message in the same DM or community channel, without using **Reply**. This works when you made the request and exactly one matching question accepts free text. Mention the bot if the channel requires it. To select an option by number, use a numbered reaction or **Reply** ([#379](https://github.com/reisball/fluxer-for-openclaw/issues/379)).
- For interactive [agent questions](docs/reactions.md#agent-questions), you can see when the bot is waiting for you and when OpenClaw accepts your answer. If there is no matching progress card, the confirmation appears briefly on the question itself. A cancelled or expired question does not mean the whole task stopped ([#470](https://github.com/reisball/fluxer-for-openclaw/issues/470)).
- Owners can [continue a text conversation in voice](docs/media.md#continue-a-text-session-in-voice) with `@Bot /join here` in the text channel or `@Bot /join from #development` in the configured voice room’s chat. You can also ask in plain language. To opt in, set `voiceCall.textSessionChannels` to the trusted text channel IDs for that bot. Ordinary joins still use a separate session. The invitation does not grant microphone access ([#466](https://github.com/reisball/fluxer-for-openclaw/issues/466)).
- Ask the agent to [mention someone by name](docs/messaging.md#find-someone-to-mention) in a text channel of the current community. It checks exact usernames, display names and nicknames, ignoring case. A named mention needs one visible match, verified again before sending a single text post. Disable this per bot with `directory.members: false` ([#472](https://github.com/reisball/fluxer-for-openclaw/issues/472)).

### Changed

- **Before upgrading:** [Channel and approved DM name lookup](docs/messaging.md#find-a-destination-by-name) now default to on. The channel directory reflects the bot’s view, not the requester’s. OpenClaw can retain discovered names. Restrict the bot’s access or set `directory.channels` and `directory.dms` to `false` per account to keep both directories off. DM lookup never adds recipients to `dm.outboundRecipients` ([#478](https://github.com/reisball/fluxer-for-openclaw/issues/478)).
- [Link previews](docs/behavior.md#reply-links-and-quoted-text) are now off by default in DMs and communities. Links stay clickable. To restore the old defaults, set `behavior.messages.linkPreview` and `outbound.linkPreview` to `true` on each bot. Keep any existing explicit overrides.
- The [message tool](docs/messaging.md#read-messages) distinguishes history, single messages and polls more clearly. Reading without a mode still selects a poll. Voice controls distinguish a call from optional screen sharing ([#473](https://github.com/reisball/fluxer-for-openclaw/issues/473)).

### Compatibility

- The package now accepts OpenClaw 2027.1.1 prereleases starting with `2027.1.1-beta.1`, including later betas and release candidates of that version ([#468](https://github.com/reisball/fluxer-for-openclaw/issues/468)).

### Fixed

- [Lookup and delivery errors](docs/messaging.md#find-a-destination-by-name) now distinguish confirmed plugin restrictions from Fluxer refusals. No match does not prove a destination is missing or reveal a hidden channel ([#475](https://github.com/reisball/fluxer-for-openclaw/issues/475)).
- You can now [send a correction or ask a side question](docs/messaging.md#incoming-message-order) without waiting for the bot to finish its reply. OpenClaw decides whether a new message joins the current task or waits for another turn. With text commands, use `/steer` to guide the current task, `/btw` to ask a separate question, or `/followup` to request a later turn ([#456](https://github.com/reisball/fluxer-for-openclaw/issues/456)).
- In community chats with [progress cards](docs/live-status-cards.md#progress-cards) enabled, the bot now tells you whether your message joined the current task or was queued for later. It skips this confirmation if a card or another reply already provides feedback ([#431](https://github.com/reisball/fluxer-for-openclaw/issues/431)).
- When a queued follow-up asks a single-choice question in a DM, you can now answer with a numbered reaction. The bot tries to remove the question after you answer, including when you use an allowed free-text response ([#464](https://github.com/reisball/fluxer-for-openclaw/issues/464)).

### Known Issues

[Known issues](docs/known-issues.md)

## 0.6.1 — 2026-12-31

### Fixed

- Incoming [voice notes](docs/media.md#voice-notes) now follow OpenClaw’s audio size limits and per-model timeouts. The plugin no longer cuts transcripts off at 16,000 characters. The bot explains known failures, such as a recording that exceeds the audio limit ([#441](https://github.com/reisball/fluxer-for-openclaw/issues/441)).

### Known Issues

[Known issues](docs/known-issues.md)

## 0.6.0 — 2026-12-31

### Highlight: Realtime Voice (experimental)

[Realtime Voice](docs/media.md#realtime-voice-experimental) streams microphone audio to an OpenClaw Talk provider instead of waiting for a complete speech clip. Choose `agent-proxy` for agent-led replies or `bidi` for direct conversation with the provider. With GPT-Live, the provider decides when to consult the agent in either mode. Check the active mode and microphone with `@Bot /voice status` ([#439](https://github.com/reisball/fluxer-for-openclaw/issues/439)).

**This is an optional addition, not a replacement.** The default `stt-tts` mode still transcribes each clip, sends the text to your agent and can speak the reply. Existing calls do not switch modes when you upgrade. Voice notes are unchanged.

#### More voice room features

These improvements also work without Realtime Voice:

- **[Multiple speakers](docs/media.md#multiple-speakers-experimental):** Enable `microphone.multiSpeaker` and list the people allowed to talk. Each speaker controls their own input with `@Bot /listen` and `@Bot /unlisten`. Realtime sessions are separate per speaker; spoken replies share the room ([#442](https://github.com/reisball/fluxer-for-openclaw/issues/442)).
- **[Hands-free conversations](docs/media.md#hands-free-voice-room):** The bot can join an occupied voice room and leave when it empties. Configure `autoJoin` and the separate `microphone.autoListenFrom` consent list to talk without commands or a meeting transcript. Joining alone does not grant microphone access ([#448](https://github.com/reisball/fluxer-for-openclaw/issues/448)).
- **[Meeting transcripts](docs/media.md#experimental-meeting-transcripts):** Use OpenClaw’s `fluxer-voice` source to capture a meeting with speaker names and timestamps, without sending spoken instructions to the agent. Start manually or on room occupancy. Live text in the room chat is optional and visible to everyone who can read it. Configure start, stop, warning and arrival notices independently ([#443](https://github.com/reisball/fluxer-for-openclaw/issues/443)).
- **[Screen sharing](docs/media.md#share-a-new-browser-tab-in-a-voice-channel):** Capture defaults to 1080p and JPEG quality 90. Adjust resolution, quality and zoom per account. When given a public URL, the agent can open it before streaming starts. Cancelling the initial page load no longer ends an existing voice conversation.
- **[Call duration](docs/media.md#share-a-new-browser-tab-in-a-voice-channel):** The plugin no longer disconnects calls after 30 minutes by default. An optional limit runs from the original join, not from the start of sharing or meeting capture ([#446](https://github.com/reisball/fluxer-for-openclaw/issues/446)).

### Upgrading

No mandatory migration. To keep the old call deadline, set `voiceCall.maxDurationMinutes` to `30` on each affected account. For lower bandwidth, use `voiceCall.screenShare.resolution` set to `720p`. Manual single-speaker input and `stt-tts` remain the defaults for configured microphones. Automatic listening, additional speakers and meeting capture require explicit configuration. Obtain consent before enabling them. Speech services can incur charges, including for concurrent sessions and longer calls.

### Known Issues

See [Known issues](docs/known-issues.md).

## 0.5.9 — 2026-12-29

### Added

- **[OpenClaw setup wizard](docs/setup.md#use-the-openclaw-wizard):** Run `openclaw channels add --channel fluxer-for-openclaw` to connect a new bot to an existing agent. Quick setup starts with one trusted text channel, mentions required and DMs off. Advanced setup lets you choose multiple channels, restrict senders, set separate DM permissions and configure live updates, reaction menus and voice note transcript visibility. Review the verified bot, channels and agent before confirming ([#294](https://github.com/reisball/fluxer-for-openclaw/issues/294)).

### Fixed

- **[Agent questions](docs/reactions.md#agent-questions):** When a supported single-choice question appears in a community text channel after a background task, you can now answer it by tapping a number or replying directly with it. On OpenClaw 2026.12.6-beta.3 and later, OpenClaw decides whether the participant who chose the option may answer ([#426](https://github.com/reisball/fluxer-for-openclaw/issues/426)).
- **[Direct messages](docs/direct-messages.md#return-to-an-existing-dm):** When a background process or subagent finishes, your agent can send the result in the same established DM without a new message from you. OpenClaw must still identify the current session, bot and participant. The reply does not quote an older message ([#434](https://github.com/reisball/fluxer-for-openclaw/issues/434)).
- **[Approvals](docs/approvals.md#respond-to-a-request):** Short forms such as `/approve <id> once` and reversed arguments such as `/approve reject <id>` now reach OpenClaw while the request is waiting instead of queuing behind it. The same permissions apply ([#428](https://github.com/reisball/fluxer-for-openclaw/issues/428)).
- **[Stop commands](docs/commands.md#stopping-a-request):** If you have command access and text commands are enabled, you can send `/stop` as a new message without mentioning the bot, even in channels that normally require a mention. Separate background jobs may continue ([#421](https://github.com/reisball/fluxer-for-openclaw/issues/421)).

### Upgrading

No configuration migration is required. Existing accounts do not need to run the wizard.

In shared channels, another participant may be able to answer a numbered question if OpenClaw permits it. Free-text answers still require the original sender to use **Reply**. If several bots accept your commands, use `@Bot /stop` to stop just one of them.

### Known Issues

[Known issues](docs/known-issues.md)

## 0.5.8 — 2026-12-26

### Changed

- **OpenClaw compatibility:** The package now accepts the 2026.12.24 series starting with `2026.12.24-beta.1`, including later betas and release candidates of that version. Only `2026.12.24-beta.1` has been tested in this series. The minimum stable version remains `2026.11.12` ([#415](https://github.com/reisball/fluxer-for-openclaw/issues/415)).

### Fixed

- **[Working cards](docs/live-status-cards.md#rolling-status-list):** Earlier notes and tool groups now share five history entries by default. The current note stays pinned above them. Set `streaming.progress.maxLines` to change the limit ([#416](https://github.com/reisball/fluxer-for-openclaw/issues/416)).
- **[Stop commands](docs/commands.md#command-reply-links):** Each authorized `/stop` now tells you whether a stop was requested, was already requested or no matching request was active. A delayed stop in a public thread no longer interrupts a newer request. Separate background jobs may continue ([#421](https://github.com/reisball/fluxer-for-openclaw/issues/421)).

### Security

- Updated `ws` from 8.23.3 to 8.23.4 ([#419](https://github.com/reisball/fluxer-for-openclaw/pull/419)).

### Upgrading

No configuration migration is required. In list mode, `streaming.progress.maxLines` limits the combined history. An explicit `behavior.statusCard.status.maxLines` still limits retained notes, including the current note.

### Known Issues

[Known issues](docs/known-issues.md)

## 0.5.7 — 2026-12-23

### Fixed

- **[Reaction menus](docs/commands.md#reaction-menus):** In a new community text channel, authorized users can open `/model`, `/think`, `/reasoning` or `/verbose` before sending a regular message. A model chosen this way applies to the first chat turn ([#404](https://github.com/reisball/fluxer-for-openclaw/issues/404)).
- **[Agent questions](docs/reactions.md#agent-questions):** Single-choice `ask_user` prompts routed back to a community text channel from a queued follow-up now keep their tap hint and numbered reactions when OpenClaw supplies the requester, session and choices ([#406](https://github.com/reisball/fluxer-for-openclaw/issues/406)).

### Changed

- **[Working cards](docs/live-status-cards.md#rolling-status-list):** List mode pins the current note above a newest-first history of tools and checked notes. By default, the current note gets 300 characters, earlier notes and tool rows 120 each. An explicit shared limit still applies unless overridden for notes ([#411](https://github.com/reisball/fluxer-for-openclaw/issues/411)).
- **[Message search](docs/messaging.md#search-messages):** Agent hints now distinguish text search, recent history, individual messages and poll results, explain pagination and treat indexing as pending rather than an empty result ([#405](https://github.com/reisball/fluxer-for-openclaw/issues/405)).

### Upgrading

No configuration migration is required. The new card layout applies to `list` mode only. The default `headline` mode is unchanged.

### Known Issues

See [Known issues](docs/known-issues.md) for affected versions, evidence and what to check.

## 0.5.6 — 2026-12-22

### Fixed

- **Direct messages:** OpenClaw can now deliver text and attachments, including images generated in the background, to an [established one-to-one DM](docs/direct-messages.md#return-to-an-existing-dm) after the original turn ends. Fluxer checks the bot account, agent binding, participant, exact session and current DM access, including pairing where required. This does not start new DMs or extend delivery to bot DMs ([#399](https://github.com/reisball/fluxer-for-openclaw/issues/399)).
- **Public threads:** Background results now go to the [original active public thread](docs/accounts.md#public-threads), not the parent channel. Fluxer checks the thread identity, parent access and bot permissions before each post. If the thread is locked, archived or no longer matches, delivery stops without falling back to the parent. Explicitly choosing an allowed channel, including the parent, still works as a separate send ([#401](https://github.com/reisball/fluxer-for-openclaw/issues/401)).

### Changed

- **OpenClaw compatibility:** The package now accepts OpenClaw 2026.12.21 prereleases starting with `2026.12.21-beta.1`, including later betas and release candidates of that same version. The tested build is `2026.12.21-beta.1`. Stable requirements are unchanged.
- [Typing indicators](docs/behavior.md#reply-links-and-quoted-text) now use OpenClaw’s built-in timer. The behavior stays the same: an immediate signal, then a refresh every seven seconds until completion or cancellation. A slow request skips overlapping refreshes without blocking other conversations ([#386](https://github.com/reisball/fluxer-for-openclaw/issues/386)).

### Upgrading

- **Review who can schedule sends in OpenClaw.** No configuration migration is required. OpenClaw authorizes the send; Fluxer verifies the destination rather than requiring a separate grant for each background job. Other authorized sends, including scheduled messages, can use the same route. For threads, sender access is checked when the request arrives; OpenClaw does not provide an authenticated sender for a later background post.
- **Overlapping DM requests:** While another turn is active in the same DM, only that turn’s authorized reply can be sent. A background delivery can be blocked or stop between parts. Check what arrived before retrying.

### Known Issues

- **Image progress:** The working card can disappear while an image is still being generated in a DM. Its disappearance does not confirm success or failure (observed with 0.5.5 on OpenClaw 2026.12.18; [#400](https://github.com/reisball/fluxer-for-openclaw/issues/400)).
- **Attachments on OpenClaw 2026.11.34:** The first post of a queued reply can lack its reply link even when the files arrive (observed with 0.5.5). Check the conversation before resending.
- **Expired exec approvals:** On OpenClaw 2026.12.17, a timeout can also appear as a denial (observed with 0.5.3). This does not prove that someone rejected the request ([#335](https://github.com/reisball/fluxer-for-openclaw/issues/335#issuecomment-7910561807)).
- **Waiting cards:** A plugin can return a background result without identifying the original run. The card may still say “Waiting” after the work finishes (observed with 0.5.3; [#347](https://github.com/reisball/fluxer-for-openclaw/issues/347)).
- **Background summaries:** After a wait, a separate run can deliver the answer without a summary or tool recap if Fluxer cannot link the final message to that run ([#365](https://github.com/reisball/fluxer-for-openclaw/issues/365)).
- **Explicit replies:** A reply sent with the message tool can close the working card without a summary if the delivery notification does not identify the final message ([#387](https://github.com/reisball/fluxer-for-openclaw/issues/387)).

See [Known issues](docs/known-issues.md) for affected versions, evidence and what to check.

## 0.5.5 — 2026-12-22

### Added

- [Read recent messages or one message by ID](docs/messaging.md#read-messages) in the current community text channel or one-to-one DM. With the `read` action, set `fluxerReadMode` to `history` for the latest messages (10 by default, up to 20) or `message` for one ID. Omitting the mode still reads poll results. Community history requires full history access for both the requester and the bot (#295).
- [Active public threads](docs/accounts.md#public-threads) under allowed community text channels get separate conversations and automatic replies in the thread. When the same agent and account handle both conversations, OpenClaw can start with a snapshot of the parent at first use, not at the selected message. A community history cutoff prevents copying parent context (#157).

### Changed

- [Working cards](docs/live-status-cards.md#progress-cards) show the automatic plan count above the checklist, not among assistant notes or in the headline. Steps use ✅ for completed, 🔄 for in progress and ⬜ for pending (#333).
- Explicit and scheduled text now follow the destination’s [link preview settings](docs/behavior.md#what-behavior-settings-do-not-change). An account-wide outbound opt-out still wins. Polls still use only the outbound setting (#375).
- [Voice note transcripts](docs/media.md#use-voice-notes-and-transcripts) inherit OpenClaw’s `tools.media.audio.echoTranscript` when no Fluxer override applies. Display remains off if neither is set. This does not change live calls (#377).
- After OpenClaw accepts a selection or text reply through the bot, the bot tries to remove all confirmed parts of the [question prompt](docs/reactions.md#agent-questions) from the community channel or one-to-one DM (#372).
- [System approval results](docs/approvals.md) use one line in DMs and community channels. Pending requests still show the full description. Approval alone does not confirm that a change was applied (#361).

### Fixed

- [Answer previews](docs/live-status-cards.md) wait for the final delivery decision when OpenClaw has outbound reply or message hooks. This prevents a preview from exposing text that a filter rewrites or cancels (#383).
- [Progress cards](docs/live-status-cards.md#progress-cards) now allow up to five activity rows and five checklist rows separately by default. Explicit `streaming.progress.maxLines` values still limit both sections together (#381).
- Waiting and continuation now update the existing progress heading instead of adding a second status above it. Elapsed time stays visible when enabled (#363).
- Foreground progress cards stop updating when OpenClaw confirms an answer to the original chat, even if the run continues. See the summary limitation below (#387).
- [Automatic reply receipts](docs/diagnostics.md#trace-a-missing-reply) now identify each text, file or voice post and preserve its reply link and public thread ID when present (#385).

### Upgrading

- **Transcript visibility:** If global transcript echo is enabled, everyone in the conversation may now see voice note transcripts. Set `behavior.voiceNote.showTranscript: false` to keep them out of chat. More specific Fluxer settings still win.
- **Streaming:** Full installations register Fluxer’s own routing hook. In `partial` and `block` modes, expect activity followed by the approved answer rather than growing answer text. With preview activity disabled, no draft appears. Eligible replies still stream when no such hooks are registered.
- **Threads:** Previous channel sessions are not imported into thread sessions. Private, announcement, archived and locked threads are excluded. Use automatic replies: explicit message actions and in-thread approvals are not supported. Start work that requires approval in a regular channel or DM.

### Delivery notes

- [File limits](docs/media.md#send-and-receive-files) apply per upload. An intact payload can group files, but separate media calls create separate posts. A later failure does not undo an accepted post. This documents existing behavior (#384).

### Known Issues

- **Attachments on OpenClaw 2026.11.34:** The first post of a queued reply can lack its reply link even when the files arrive. Check the conversation before resending.
- **Expired exec approvals:** On OpenClaw 2026.12.17, a timeout can also appear as a denial (observed with plugin 0.5.3). This does not prove that someone rejected the request ([#335](https://github.com/reisball/fluxer-for-openclaw/issues/335#issuecomment-7910561807)).
- **Waiting cards:** A plugin can return a background result without identifying the original run. The card may still say “Waiting” after the work finishes ([#347](https://github.com/reisball/fluxer-for-openclaw/issues/347)).
- **Background summaries:** After a wait, a separate run can deliver the answer without a summary or tool recap if Fluxer cannot link the final message to that run ([#365](https://github.com/reisball/fluxer-for-openclaw/issues/365)).
- **Explicit replies:** A reply sent with the message tool can close the working card without a summary if the delivery notification does not identify the final message ([#387](https://github.com/reisball/fluxer-for-openclaw/issues/387)).

See [Known issues](docs/known-issues.md) for affected versions, evidence and what to check.

## 0.5.4 — 2026-12-21

### Security

- [Inbound message limits](docs/accounts.md#when-the-inbound-queue-fills) reduce the risk of resource exhaustion when messages arrive faster than OpenClaw can process them (#366). Each bot account now allows up to 64 pending messages per conversation and 256 in total. The last 32 pending places are reserved for conversations without a backlog. A separate limit of 512 includes turns still waiting for OpenClaw to finish. Stop and approval decisions keep their own queues.

### Upgrading

No configuration changes are required. At capacity, the bot rejects new messages without saving them for recovery or retrying them. If you see [`inbound_dispatch_full`](docs/diagnostics.md#inbound-overload), wait for the backlog to clear and check whether your request already ran before sending it again.

## 0.5.3 — 2026-12-21

### Added

- [Search messages](docs/messaging.md#search-messages) in the current community text channel or one-to-one DM. Ask for an earlier message to get short excerpts and links from Fluxer’s search index. In a community, both you and the bot need permission to view the channel and read its history. Search does not extend to other conversations (#296).
- [Approval requests](docs/approvals.md#pending-requests-and-cleanup) show a relative deadline. An active working card shows the remaining time, then the decision and how long it took. A decision does not mean the command succeeded. After resolution or expiry, the bot tries to remove its confirmed prompts in the original conversation, not results or forwarded copies (#335).

### Changed

- [Failure diagnostics](docs/diagnostics.md#trace-a-missing-reply) distinguish more OpenClaw, Fluxer and plugin errors, including nested causes and an inactive Fluxer runtime. If an early handoff fails, the bot can notify you in the original conversation without repeating the request. Check the result before repeating any action (#354).
- [Reaction menus](docs/commands.md#reaction-menus) now open by default for authorized users who send `/model`, `/think`, `/reasoning` or `/verbose` without arguments in community channels and one-to-one DMs. Explicit settings still apply. Set `behavior.reactionMenus.enabled` to `false` to keep text-only commands (#352).
- [OpenClaw change requests](docs/approvals.md#which-requests-support-reactions) show the agent and deadline together, quote the full description and list reaction choices side by side. Reply with the command **or** react, not both (#350).
- [Working cards](docs/live-status-cards.md) show context compaction progress and completion instead of separate routine notices. With cards off, routine notices stay hidden; warnings still come through. The default activity limit is now five rows. Explicit limits are unchanged (#332).
- Summaries can show tool counts and the number and total duration of completed compactions independently. Both fields default to on. For elapsed time alone, set `behavior.statusCard.summary.showTools` and `behavior.statusCard.summary.showCompaction` to `false` and leave the summary enabled (#332).
- In `progress` mode, an existing card can stay visible while OpenClaw waits for background work. A matching execution can resume the same card for up to 15 minutes from the original pause. This requires OpenClaw 2026.12.12 or newer (starting with beta.1) and a trusted source run ID. Callbacks without that ID cannot take over the card (#345).

### Fixed

- After a reload, a reused connection could cause a connected bot to stop answering DMs or community messages. Gateway events now run in the context of the account that registered them (#359).
- Background replies routed through OpenClaw’s final reply hook now respect disabled [link previews](docs/behavior.md#what-behavior-settings-do-not-change) in the destination community or channel. Links remain clickable (#357).
- [Queued DM answers](docs/direct-messages.md) can link back to the message that was queued without being rejected at delivery on hosts that support queued reply preparation. With `replyToMode: "first"`, only the first part links back; with `"all"`, every part does (#174).

### Upgrading

No configuration migration is required from 0.5.2. Existing OpenClaw sessions may retain the previous tool definitions. If search is unavailable after upgrading, start a new session with `/new`. For versions before 0.5.0, follow the [migration guide](docs/migration.md).

### Known Issues

- **Missing DM replies after reload:** A bot may appear connected but not answer DMs after a plugin reload. Observed with 0.5.2 on OpenClaw 2026.12.16; 0.5.3 addresses connection reuse, but recovery for the original incident is not yet confirmed. [#355](https://github.com/reisball/fluxer-for-openclaw/issues/355)
- **Approval notifications:** On OpenClaw 2026.12.17, an expired exec approval can also appear as denied. This does not mean someone rejected it. [#335](https://github.com/reisball/fluxer-for-openclaw/issues/335)
- **Background progress:** If OpenClaw does not identify the original run when a plugin returns a result, the progress card can still show “Waiting”. Check the final reply instead. [#347](https://github.com/reisball/fluxer-for-openclaw/issues/347)

## 0.5.2 — 2026-12-20

### 🚀 Highlight: Independent Conversation Queues

A DM can now reach OpenClaw while a community channel on the same bot account is still downloading files or waiting for a long answer. [Independent chats no longer block each other](docs/messaging.md#incoming-message-order). OpenClaw schedules the agent work (#120, #312).

- **Ordered within a conversation.** During normal operation, messages in the same chat or sharing an agent session run in the order they were accepted. If a queued message’s destination changes, resend it after updating the binding.
- **Stop only the active turn.** An authorized `/stop` targets the turn active in that chat when the command arrived. Other conversations keep running.

### Added

- Optional [restart recovery](docs/accounts.md#recover-waiting-text-after-a-restart) can restore waiting text messages in channels and DMs. It does not replay work that already started (#328, #339).
- Decide eligible [plugin and OpenClaw change requests](docs/approvals.md) with reactions in the original conversation. System changes support one-time approval or denial only. An expired request can trigger one notice in the original DM. A timeout does not tell you whether the change took effect (#316).

### Changed

- **Follow each queued reply.** [Trace delivery](docs/diagnostics.md#trace-a-missing-reply) back to the source message and distinguish visible output from a confirmed final post. On supported hosts, queued answers link to the triggering message rather than the previous turn (#321, #325, #326).
- Native human posts in communities and DMs now carry [sender evidence](docs/commands.md#sender-verification-and-gateway-permissions) on single-origin setups. OpenClaw still controls plugin trust and operator permissions. Review owner grants before upgrading a trusted installation (#338).
- [Incoming files](docs/media.md#send-and-receive-files) have individual deadlines, not a shared batch timeout. Voice notes from other chats wait for the current transcription, not the agent’s reply (#120, #312).
- Automatic chat replies now participate in OpenClaw’s standard sent hooks, which can include message content. Review installed listeners and log filters: settled terminal posts can emit `final_post_confirmed` instead of `delivery_confirmed`; deferred or externally observed replies can emit `delivery_deferred` or `reply_delivery_observed` instead of `delivery_not_visible` (#325, #326).

### Fixed

- Honor the configured [reply mode](docs/behavior.md#reply-links-and-quoted-text) for implicit message-tool sends. Internal session events no longer supply invalid reply links. OpenClaw 2026.11.33 still sends queued answers without an explicit target as standalone messages (#321, #323).
- Show enabled [progress cards](docs/live-status-cards.md) for required replies sent with the message tool, including in DMs. Silent turns and answer previews keep their existing behavior (#315).
- When OpenClaw confirms a failed run without a visible reply, keep a brief failure notice on the existing card instead of removing it silently (#323).

### Upgrading

No configuration migration is required from 0.5.1. Independent conversation handling is automatic. Restart recovery is off by default. For versions before 0.5.0, follow the [migration guide](docs/migration.md).

## 0.5.1 — 2026-12-20

### Added

- [Inspect community channels](docs/messaging.md#inspect-a-community) with `channel-info` and `channel-list`. See names, topics and parent categories where visible. Listing requires `directory.channels: true` and can include read-only channels. Both the requester and bot must be able to see the channel (#300).
- Look up a member’s roles with `member-info` or list and inspect roles with `role-info`. Use IDs to distinguish duplicate names. These actions cannot change memberships or roles (#299).
- Ask what the bot can do in the current channel with `permissions`. The result separates effective permissions from plugin access and server restrictions. Unknown is not denied, and permission to create polls does not guarantee server support (#301).
- Owners can [set the bot’s public status](docs/accounts.md#public-bot-presence) and optional custom text with `set-presence`. Set an optional default per account under `presence`. Overrides survive reconnects; restarting the account restores the configured default (#304).

### Changed

- The message tool and agent hints now reflect the selected account’s channel directory setting. Guidance distinguishes unknown permissions from server feature support and warns that presence is public across communities. OpenClaw can still show the action when it omits owner information, but only a confirmed owner can use it (#308).

### Fixed

- README links on ClawHub now point to rendered GitHub pages instead of file downloads. Documentation checks reject relative README file links (#305).

### Upgrading

No configuration changes are required from 0.5.0. For earlier versions, follow the [manual migration guide](docs/migration.md).

Existing OpenClaw sessions may retain previous tool definitions after upgrading. If the new Fluxer actions are unavailable, start a new session with `/new`.

## 0.5.0 — 2026-12-19

### Breaking changes: migrate before upgrading

**Configuration V2 requires a manual migration, even for one bot.** Back up your configuration and update it together with the plugin. Old paths are rejected; there are no aliases or automatic conversions. Follow the [migration guide for all earlier releases](docs/migration.md) before enabling delivery (#272).

- Move each bot to `accounts.<id>` with an explicit token or SecretRef and a matching OpenClaw binding. To use `FLUXER_BOT_TOKEN`, reference it explicitly in the account’s token setting. Keep existing named IDs. Give the former root bot a new, unused ID; `default` is reserved. Update scheduled sends, owner and command permissions, and bindings. A new ID starts new sessions: review pairings and re-establish DM contacts.
- Preserve the intersection of existing community and channel filters under `access`. Check [mention requirements](docs/migration.md#per-channel-mention-settings): human senders in community channels now need a mention by default. Replace `mentionFreePrivateChannels` and its community list with [inherited behavior rules](docs/migration.md#private-text-mode).
- Move [DM rules](docs/migration.md#preserve-account-access) to `dm`. Only `dm.policy: "open"` accepts and requires `"*"` in `dm.allowFrom`. For other policies, remove the wildcard and review allowed IDs rather than opening DMs.
- Move inherited settings under [behavior](docs/behavior.md), including `messages`, `statusCard`, `reactionMenus`, `reactions` and `voiceNote`. Explicit sends use `outbound.linkPreview`, separately from automatic replies.

### Highlights

Voice calls, screen sharing and microphone input are experimental and off by default. Enable each separately. Configure the destination and agent under the account’s `voiceCall` settings.

- Owners can ask the agent in natural language or use `/join`, `/share`, `/unshare` and `/leave` in Fluxer. Joining is silent. Stopping the stream keeps the bot in the call (#103).
- Owners can [share a dedicated browser tab](docs/media.md#share-a-new-browser-tab-in-a-voice-channel) without tab audio. By default, sharing stops ten seconds after the last person leaves (#103).
- One approved speaker can [enable live microphone input](docs/media.md#experimental-live-microphone-input-one-speaker) with `/listen` for the current connection and stop with `/unlisten`. Joining alone does not start recording. The bot waits 1.5 seconds after speech stops by default (#272).
- [Live transcripts](docs/media.md#live-transcripts) are hidden by default. Show them as a block quote, an embed or plain text independently of voice note transcripts (#272).
- [Reply to live speech](docs/media.md#replies-to-live-speech) with text (default), a voice note, in-call speech or both text and speech. Spoken replies require OpenClaw speech synthesis and FFmpeg. In-call playback pauses by default when someone speaks; you can also cancel it or ignore interruptions (#272).

### Added

- [Welcome new community members](docs/behavior.md#community-join-greetings) in a channel, by DM or both, with shared or separate messages. Use fixed text, a pool of greetings or the bound agent’s model. Greetings are off by default (#267).
- Answer [single-choice agent questions](docs/reactions.md#agent-questions) with up to four options by clicking a number reaction in a community channel or one-to-one DM. If a reaction is missing, reply to the question with the option number. Only the person who started the turn can answer. No reaction menu setting is required (#264).
- Click number reactions under [command menus](docs/commands.md#reaction-menus). You can still add a number manually if the bot cannot (#255).
- Respond to [forwarded exec approvals](docs/approvals.md#respond-to-a-request) with the offered 👍, ♾️ or 👎 reactions on OpenClaw 2026.12.7 or newer. The existing `/approve` commands remain available (#256).
- Format [voice note transcripts](docs/media.md#use-voice-notes-and-transcripts) as a block quote (default), an embed or plain text. Transcript visibility and reply linking remain separate choices (#272).

### Changed

- Shorter Fluxer instructions tell agents how to handle approval requests and avoid duplicating automatic greetings or command menus (#287, #293).
- Fluxer builds voice instructions dynamically for each account. Agents receive guidance on calls, screen sharing and microphone consent only for the features enabled on that account (#289, #291).
- The voice tool offers screen sharing actions only when an eligible account supports them. When several accounts qualify for calls, it identifies which can share. Authorization checks are unchanged (#291).

### Compatibility

- The OpenClaw peer range now admits `2026.12.18-beta.2` and later betas and release candidates of `2026.12.18`. Compatibility checks on beta.2 do not guarantee later builds or other prerelease series.

### Documentation

- The [configuration reference](docs/configuration.md) now separates account access from inherited behavior. The [migration guide](docs/migration.md) covers every earlier release, with a complete one-bot example, verification steps and rollback instructions.

### Testing

- Added [opt-in end-to-end tests](test/e2e/README.md) using real Fluxer web clients and expanded coverage of voice, screen sharing, reactions and permissions.

## 0.4.0 — 2026-12-17

### Breaking changes

- **Status cards:** Replace all `statusCard*` settings with [streaming and Fluxer options](docs/migration.md#migrate-status-cards) in the same behavior scope. Move `behavior.toolProgressMessages` to `behavior.fluxer.toolProgressMessages`. Update the plugin and configuration together: the old keys are rejected, not migrated automatically. Enable the clock and tool rows explicitly to keep them. Native tool details can include paths and search terms even with `commandText: "status"` (#198).
- **Reaction menus are off by default.** To restore community menus, set `behavior.fluxer.reactionMenus.enabled` to `true`. This also enables menus in authorized DMs unless you set `dm.behavior.fluxer.reactionMenus.enabled` to `false`. [Choose commands and timeouts](docs/commands.md#reaction-menus) per scope (#237).

### Added

- Choose a [streaming mode](docs/live-status-cards.md) per conversation: `off` (default), `progress` for a temporary activity card, or `partial` and `block` for one editable answer preview. Set command visibility separately for cards and previews (#196, #200).
- Customize [progress cards](docs/live-status-cards.md#progress-cards) with a heading, clock, model, commentary, narration and row limits. Show a [rolling list of status notes](docs/live-status-cards.md#rolling-status-list) with timestamps and emoji, or use a minimal view (#167, #194, #208).
- Show native plans, approvals, file statistics and context compaction when supplied by OpenClaw. [Fluxer options](docs/live-status-cards.md#fluxer-options) let you hide plans or opt into visible subtask counts, tool status icons and inline counts for successful patches (#169, #179, #180, #207). A saved restart continuation can also be noted on the existing card (#175).
- Customize [automatic status reactions](docs/reactions.md#automatic-reactions) with `behavior.statusReactions.emojis` and `behavior.statusReactions.timing` independently of card icons (#200).
- Choose `/model`, `/think`, `/reasoning` and `/verbose` settings by reaction in authorized one-to-one DMs when menus are enabled (#235).
- Let command owners [answer exec requests](docs/approvals.md) with `/approve` in the originating channel or DM while the agent waits (#184).
- Opt into [exact name lookup](docs/messaging.md#find-a-destination-by-name) for writable text channels and approved DM recipients independently per account (#185).
- Find configuration problems in account status, probe bot authentication and posting permissions without sending a message, and [review access rules](docs/access-control.md#check-who-can-reach-the-bot) with OpenClaw Doctor and security audits (#186, #187, #188).

### Changed

- Identify the input kind, processing stage and safe failure category in [inbound diagnostics](docs/diagnostics.md#identify-a-failed-message). Voice failures now appear at warning level without tracing (#253).
- Use [`https://fluxer.com` for Fluxer Cloud](docs/migration.md#fluxer-cloud-origin) with Fluxer.js core and ws 3.5.0. Discovery does not follow redirects. Switching from `.app` to `.com` changes the host and keeps DM records separate. Self-hosted origins need no change (#226).
- Clarify agent guidance for reply links, DM initiation, directory targets and built-in menus (#241). The [topic guides](docs/README.md) include migration steps and distinguish delegated reactions from cross-context sticker sends (#244, #251).

### Fixed

- Honor `replyToMode` for immediate `/stop` acknowledgements and the full reaction menu sequence, including selection results (#239).
- Deliver `/approve` acknowledgements without waiting for the active turn to finish. Bind forwarded decision notices to the original authorized DM until the request deadline, independently of the prompt’s 15-minute send limit (#212, #233, #243).
- Preserve final replies when an incomplete preview cannot be updated (#206). Refresh the model label even when the visible subtask count is the only activity (#181).
- Notify the original sender of an evicted follow-up, leave immediate rejections to OpenClaw, and report confirmed parts of interrupted DM replies even with cards off (#172, #176).
- Keep established DM records across equivalent spellings of the same origin. [Keep the original address spelling for the first start](docs/direct-messages.md#return-to-an-existing-dm) so existing records can be migrated without overwriting newer ones (#122).
- Report messages interrupted by configuration reloads as `inbound_config_changed` and clean up rejected attachments without removing files already handed to OpenClaw (#121).
- Preserve transcription and conversion results or original errors when temporary audio cleanup fails (#245).
- Accept resolved poll channel names and reject conflicting destination IDs before sending (#246).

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
