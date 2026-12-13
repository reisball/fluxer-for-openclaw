# Plugin Reference

For installation and a first reply, follow [Connect your first Fluxer bot](setup.md). The settings below belong in `channels.fluxer-for-openclaw` for the default bot, or in its `accounts.<id>` entry for a named bot. OpenClaw `bindings` and `commands` go at the top level, not in the channel settings.

## Connect accounts and route them to agents

| Setting | How to use it |
| --- | --- |
| `enabled` | Set to `true` for each active bot. For named bots only, omit both root `enabled` and root `origin` so `default` is not listed; root `false` disables **every** bot. |
| `origin` | Use `https://fluxer.app` for Fluxer Cloud. For self-hosted Fluxer, use the HTTPS origin shared by the public API and WebSocket endpoints (same host and port). Do not include credentials, a path, query, or fragment. Invite each bot separately to every intended community. |
| `agentId` | Required for the flat account; optional for a named account. When set, the agent selected by the binding must match. |
| `accounts` | Map named account IDs to complete bot configurations. Settings and credentials are not inherited. Use 1–64 lowercase letters, digits, underscores or hyphens, starting with a letter or digit. The names `default`, `constructor` and `prototype` are reserved. |
| `token` | Required for named bots: token string or native SecretRef (`source`, `provider`, `id`; sources: `env`, `file`, `exec`, `store`). Use a distinct token for each bot on the same origin. Only the flat account uses the protected Gateway variable `FLUXER_BOT_TOKEN`. |
| `logLevel` | `info` (default), `debug`, `warn` or `error`. For a missing reply, check `openclaw channels status` and the Gateway logs. |

For example, set `FLUXER_LAB_TOKEN` in the protected Gateway environment. This configuration routes the lab bot to one agent by default and another in a specific channel:

```json
{
  "channels": {
    "fluxer-for-openclaw": {
      "accounts": {
        "lab": {
          "enabled": true, "origin": "https://fluxer.example",
          "token": { "source": "env", "provider": "default", "id": "FLUXER_LAB_TOKEN" }
        }
      }
    }
  },
  "bindings": [
    { "agentId": "lab-agent", "match": { "channel": "fluxer-for-openclaw", "accountId": "lab" } },
    { "agentId": "qa-agent", "match": {
      "channel": "fluxer-for-openclaw", "accountId": "lab",
      "peer": { "kind": "channel", "id": "987654321098765433" }
    } }
  ]
}
```

Before sending to a community channel, the adapter looks up its community and checks the configured filters. If this lookup is rate-limited, temporarily unavailable (HTTP 5xx), or interrupted by a network failure or lookup timeout, no message has been posted. OpenClaw can retry and receives the retry delay when Fluxer supplies a valid `Retry-After` header. This does not authorize retries after an unconfirmed message POST.

A channel binding takes precedence over a community or account binding. Use raw Fluxer IDs in bindings. Unmatched messages are ignored. To serve several communities, remove `match.guildId` from the account binding or add a binding for each community; expanding the plugin allowlist alone cannot broaden a binding.

Named bots keep community sessions separate even with the same agent, channel ID or `session.groupScope: "main"`. For the flat bot, scheduled sends and `openclaw agent --deliver` use the matching binding's session scope when identifiable; without a known community, inbound community-specific bindings may select a different history. For Gateway lifecycle operations, specify the account ID if several named bots are configured; a sole named bot with no flat bot is selected automatically.

## Trace a missing reply

Add `"diagnostics": { "flags": ["fluxer.delivery"] }` at the **top level** of the
OpenClaw configuration (append to existing flags). Follow the Gateway log with
`openclaw logs --follow`. The trace is off by default. Keep the bot’s
`logLevel` at `info` to see dispatch start and confirmed delivery; `warn`
keeps partial, pending and missing receipts and voice-stage warnings; `error`
keeps only terminal failures. Gateway log filtering also applies.

Match `dispatch_started` to the delivery outcome by its random `correlation`;
`elapsedMs` measures time since turn preparation. `delivery_confirmed` requires
a confirmed Fluxer post and an SDK settled delivery, not merely a queued reply.
`delivery_partial` means a post was confirmed but part of the turn failed;
`delivery_receipt_missing` means delivery could not be verified, not that it
is safe to resend. Trace records omit message content and platform identifiers.
Remove the flag to stop tracing. Connection health and ordinary lifecycle logs
do not require the flag; check `openclaw channels status` for current health.

## Limit community access and mentions

Without filters, anyone who can post in a community channel the bot can read and route can reach the bound agent and its tools. Keep the bot private, or restrict a public bot to trusted communities. Filters narrow routing; they do not grant Fluxer permissions. Use exact numeric IDs as strings, not names or wildcards.

| Setting | Rule |
| --- | --- |
| `guildId`, `guildIds` | One community or a list of allowed communities. Unset means unrestricted; if both are set, both must match. |
| `channelId`, `channels` | One channel or a map keyed by allowed channel IDs (up to 256); never combine them. An entry can be empty or set `requireMention` for that channel. No channel restriction by default. |
| `requireMention` | Human messages must mention or reply to the bot if true. Defaults to true with `channelId`, false otherwise. A channel entry overrides the account setting. |
| `mentionFreePrivateChannels` | Opt in per bot (default false). Replaces the human mention policy, including per-channel mention overrides, while enabled: require a mention or direct reply except in community text channels where Fluxer confirms that `@everyone` lacks `VIEW_CHANNEL`. If visibility cannot be checked, a mention or direct reply is still required. Does not grant channel or sender access, and does not change DMs or bot-to-bot rules. |
| `channelAllowFrom` | Map exact channel IDs to allowed inbound sender IDs. Unlisted channels remain unrestricted by this map. Threads and forum posts do not inherit a parent's list. Pair with a channel filter to exclude other channels. |
| `botAllowFrom`, `botRequireMention` | Other bots are ignored unless listed (default empty; up to 256 distinct IDs). In community channels, listed bots must also mention or reply by default. |
| `botLoop` | Per sending bot and channel: `maxEvents` 12 (1–120) per `windowSeconds` 60 (1–600); exceeding the limit starts a `cooldownSeconds` of 60 (1–3,600). |

Example account settings: allow two channels in one community, requiring a mention and restricting senders in the first.

```json
{
  "guildIds": ["123456789012345678"],
  "channels": { "234567890123456781": { "requireMention": true }, "234567890123456782": {} },
  "channelAllowFrom": { "234567890123456781": ["345678901234567891"] }
}
```

All applicable filters must match. An empty community list or channel map matches nothing; an empty sender list blocks all inbound messages in that channel. For explicit community sends via `message`, use `channel: "fluxer-for-openclaw"`, `target: "fluxer-for-openclaw:<channel-id>"` and the intended `accountId`. The plugin checks destination access and community/channel filters, not inbound sender lists; it never falls back to another bot. Automatic replies use the receiving bot.

## Admit one-to-one DMs

Set `dmPolicy` and `allowFrom` (default empty) for the bot, **and** add a matching binding. Community membership and command grants do not grant DM access; Fluxer must permit the DM. No mention is needed.

| `dmPolicy` | Who can reach the agent |
| --- | --- |
| `disabled` (default) | Nobody via DM. |
| `allowlist` | Only configured senders. Example: `{"dmPolicy":"allowlist","allowFrom":["234567890123456789"]}`. |
| `pairing` | New human senders get a code in the DM. Run `openclaw pairing approve fluxer-for-openclaw <code>` (add `--account <id>` for a named bot), then have the sender send a new DM. Approvals are account-specific. |
| `open` | Anyone Fluxer allows to DM the bot. Requires explicit `"allowFrom": ["*"]`. |

A bot DM must pass **both** the receiving account’s exact `botAllowFrom` list and its current DM policy, even under `open`. For example, with `allowlist`, put the bot ID in both `botAllowFrom` and `allowFrom`. The plugin verifies the sole other participant with Fluxer. Listed bots do not get pairing challenges or command privileges; their messages are subject to the bot loop guard. Replies are limited to the admitted conversation; a bot DM does not establish proactive outbound access. This does not open DMs or override the Fluxer instance’s delivery restrictions.

When leaving open access, **remove the wildcard**; changing only the policy does not restrict access under pairing or allowlist. Before approving a DM-only user, set `commands.ownerAllowFrom` to your intended owner: with no owner configured, the CLI also makes the first approved sender a command owner.

Append a direct binding for each known sender, for example:

```json
{ "agentId": "lab-agent", "match": {
  "channel": "fluxer-for-openclaw", "accountId": "lab",
  "peer": { "kind": "direct", "id": "234567890123456789" }
} }
```

For unknown senders (pairing/open), omit `peer` for an account-wide binding; this also routes community messages without a more specific binding. A community-only binding does not match DMs.

Named bots keep DM history separate by bot account. Within one account, peers have separate histories unless `session.identityLinks` maps their IDs to the same identity; linked peers share a history. The flat bot honors OpenClaw's effective DM scope except `main` (including implicit main): those DMs use the native account-and-peer session with configured identity links, not the shared main transcript. Existing history is not copied.

Replies stay in the inbound DM. During that turn, `message` can send text or attachments through the same bot; for a linked reply use the triggering ID as `replyTo`.

After an admitted human user has sent the bot a one-to-one DM, native outbound delivery can also send proactive messages to that **existing DM channel ID**, including after a restart. Select the same Fluxer account and use `fluxer-for-openclaw:<dm-channel-id>` (not the user's ID). The plugin remembers only the participant ID under the instance, bot identity, account and conversation. It checks current DM policy (including pairing approval) and verifies the participant with Fluxer before sending. If the verification read times out, loses its connection, or returns HTTP 429 or 5xx, the plugin reports that the message was not dispatched and may be retried. A later attempt checks current permissions and the participant again. Caller cancellation is not a reason to retry. A confirmed different participant or revoked approval remains a denial. A session, allowlist entry or pairing approval alone does not establish a conversation; existing users must send a DM after upgrading before later delivery is available. A channel-ID send never creates a DM or sends to a group DM. OpenClaw's own restrictions on who can invoke outbound delivery still apply.

A message-tool send to an established DM **by channel ID** must come from the participant's own Fluxer DM, on the same account, agent and scoped session. Host-native message actions without a tool or requester context can also deliver. After the inbound turn ends, an automatic or explicitly addressed final response from the same account-and-participant DM session can return to that chat without quoting a message. The native final-reply hook supplies the producing session; an outbound adapter call with only a destination session cannot authorize delivery. For a single unnamed default bot, a bound `per-channel-peer` session also identifies the bot and participant. With multiple Fluxer accounts configured, the session must include the account. Cross-channel peer keys and shared identity aliases cannot authorize a final reply. While an inbound turn is active in the DM, only its authorized reply can be prepared. An overlapping proactive send can be rejected between parts; already delivered parts are not recalled. A current matching inbound agent binding is required for delivery and transcript routing.

**Retention and removal.** The state file is `<stateDir>/fluxer-for-openclaw/established-dms-v1/<scope-hash>/<dm-channel-id>.json`. Its name and contents expose the native conversation and user IDs in plaintext, not message content or credentials. Keep this directory and its backups private to the gateway user (directories 0700, files 0600). Records have no expiry. Revocation prevents delivery but does not erase the record: reauthorizing the participant can restore delivery without a new inbound DM. To forget a conversation, stop the account, remove its file from the relevant instance/account/bot scope, and restart. Remove the scope directory to forget all conversations for that bot. A subsequent admitted inbound DM establishes the record again.


## Start a DM by user ID

On the **sending account**, set `"outboundDmRecipients": ["234567890123456789"]`. For a named bot, set this under `channels.fluxer-for-openclaw.accounts.<account-id>`; for the default bot, use the channel root. Then use the native `message` tool with:

```json
{ "action": "send", "channel": "fluxer-for-openclaw", "accountId": "lab",
  "target": "user:234567890123456789", "message": "Hello!" }
```

Use the **user ID**, not a channel ID, display name or wildcard. Only IDs explicitly listed on the selected account can be contacted this way; inbound DM access (even open access), pairing, command grants and community membership do not qualify. This grant allows initiation without a prior inbound message, under the host's normal outbound action and cross-context rules. Use no thread or reply reference when initiating. A bare numeric target still means a channel, never a user. Removing an ID revokes this user-target permission, not independently authorized replies.

Fluxer opens or reuses the one-to-one channel as that bot. The plugin checks the sole peer and sends only to that verified channel. Fluxer privacy, blocking and instance policy still apply: a provider receipt is not evidence that the peer saw the message. Do not retry an unconfirmed post without checking the conversation.

**For a receiving OpenClaw bot to reply**, it needs a matching direct/account binding and must admit the initiating bot's **user ID** under both its own `botAllowFrom` and its DM policy (for example `"dmPolicy":"allowlist","allowFrom":["<initiator-id>"],"botAllowFrom":["<initiator-id>"]`). It does **not** need an outbound recipient grant to reply in the admitted turn. To dispatch the return message on the initiating bot, configure reciprocal inbound admission and binding there; to initiate independently in the opposite direction, also configure an outbound grant there. Bot loop limits still apply. Human recipients do not need plugin configuration.

## Choose reply links, quoted text and status cards

| Setting | Behavior |
| --- | --- |
| `linkPreview` | Omit or set to `true` to let Fluxer generate previews for links in ordinary outgoing text. Set to `false` to suppress previews without removing the links. |
| `replyToMode` | Unset: link automatic text chunks and initial attachment/voice posts, but not media caption continuations. `off`: no links. `first`: link only the first successfully sent automatic post each turn. `all`: link every automatic post, including continuations. |
| `includeReplyContext` | False by default. Pass validated same-channel quoted text supplied by Fluxer as untrusted context. No fetch or quoted attachments. Quotes from unlisted bots are omitted except the connected bot itself. Sender filters check the triggering sender, not the quoted author; ineligible text does not change reply or mention detection. |
| `statusCard` | `off` (default), `plain`, `icons` or `detailed`. Show temporary elapsed time and tool activity; detailed mode adds progress when available. |
| `statusCardReply` | False: standalone card. True: link the card to the triggering message without pinging its author. |
| `statusCardMaxToolRows` | Maximum tool rows: 5 by default, range 1–12. |
| `statusCardSummary`, `statusCardSummaryPlacement` | With cards enabled, the short summary defaults to true; `append` adds it to the last text reply when possible. Choose `reply` for a separate reply. |
| `statusCardRecap` | False by default; enable for a detailed recap. |

Cards, summaries, transcript posts, adapter error notices and explicit sends do not consume the first automatic reply slot. For an explicit `message` send, pass the original ID as `replyTo` to request a link, [including for voice](https://github.com/reisball/fluxer-for-openclaw/issues/67).

## Send and receive files

Grant **Attach Files** in Fluxer for outbound files and voice. Use `message` with `media` and an optional text caption, or return an attachment in an automatic reply. Separate sends can post files individually. Filenames may be sanitized; OpenClaw media access rules and instance upload limits still apply.

Configure `inboundAttachments` and `outboundAttachments` independently. Limits are inclusive integers per message; for example, `"inboundAttachments": {"maxCount": 4, "maxFileBytes": 8388608}` accepts four files of up to 8 MiB each.

| Setting | Default | Range |
| --- | ---: | ---: |
| `maxCount` | 50 | 1–50 |
| `maxFileBytes` | 50,000,000 | 1–500,000,000 |
| `maxTotalBytes` | 200,000,000 | 1–500,000,000 |
| `preparationTimeoutSeconds` (outbound only) | 300 | 1–2,147,483 |
| `uploadBaseTimeoutSeconds` (outbound only) | 30 | 1–2,147,483 |
| `assumedUploadBitsPerSecond` (outbound only) | 2,000,000 | 1–9,007,199,254,740,991 |

Keep the per-file limit at or below the total, **including omitted defaults**. Local limits do not raise [Fluxer Cloud upload allowances](https://fluxer.com/plutonium) (25 MB per file for free accounts, 500 MB for Plutonium) or self-hosted limits. Native voice uses separate limits.

An over-limit inbound message gets a notice instead of reaching the agent. If only one file is unreadable, usable files and the caption can still reach the agent.

Each admitted inbound attachment has an absolute deadline: 10 seconds plus the declared bytes at 2 Mbit/s, rounded up to milliseconds (210 seconds for 50 MB). Progress does not restart this clock. A separate 10-second idle timer covers the wait for headers and the first body byte, then each wait for more bytes. After one timeout, the next eligible file gets a fresh attempt. After two timeouts in one message, remaining files are skipped; usable files and the caption can still reach the agent.

These limits do not make downloads concurrent: a progressing transfer can still delay other conversations on the same account. Two completely stalled downloads consume about 20 seconds of network wait, not counting local processing or delivery of the failure notice. The absolute deadline cancels HTTP and prevents a late storage commit; it is not a hard deadline for local filesystem calls. An authorized `/stop` in the same conversation cancels the active turn during media preparation without dispatching it. Stopping the account cancels the batch. For direct messages with media, admission is checked again immediately before agent handoff, after any attachment notice or transcript send. A stop releases the turn and its staged files without waiting for an outstanding SDK pairing read; a late result cannot restart the turn.

The outbound upload timeout is the base timeout plus total bytes × 8 ÷ assumed bits/s, capped at 2,147,483,647 milliseconds (about 24.9 days). Lower the assumed rate for a slower connection; it does not throttle uploads. If delivery is unconfirmed after an upload starts, check the destination before retrying.

## Use voice notes and transcripts

Incoming native WAV/M4A recordings use OpenClaw's configured audio transcription. To send a native note, use `message` with audio `media` and `asVoice: true`. Compatible 16-bit PCM WAV passes through; other supported WAV, Ogg/Opus, WebM/Opus, MP3 and AAC (raw AAC or M4A) need Gateway `ffmpeg` and `ffprobe` for conversion. Raw PCM and video are not voice-note inputs. Source and converted WAV must fit Fluxer's byte limit and final WAV its duration limit. Preparation failure prevents upload; ordinary files are not converted. Fluxer may display [0:00 until playback](https://github.com/reisball/fluxer-for-openclaw/issues/62).

Incoming recordings require a declared size of 1 byte to 10 MiB. The download must match that size exactly, even without a Content-Length header. It has 10 seconds plus the declared size at 2 Mbit/s (at most 51.944 seconds), with a separate 10-second limit for the wait through headers to the first byte and each subsequent wait for data. Only a complete, validated recording reaches transcription.

Each bot account transcribes one recording at a time. After `/stop` or the 60-second transcription timeout, the provider may still be finishing. If another note arrives while the provider is busy, the bot replies to that note asking you to resend it later or send text. It does not queue the recording for a retry or dispatch a late transcript.

A native voice upload gets 10 seconds plus the final WAV size at 2 Mbit/s, rounded up to milliseconds (at most 51.944 seconds for 10 MiB). This is separate from source preparation and ordinary outbound attachment settings; an unconfirmed POST is not retried automatically.

| Setting | Behavior |
| --- | --- |
| `showVoiceTranscript` | False by default. Publish the non-empty transcript as a 📝 post without a ping after access and mention checks. Everyone who can read the conversation can see it. Posting failure on an active channel does not withhold the transcript from the agent. |
| `voiceTranscriptReply` | False by default. Link the visible transcript to the recording rather than posting it separately. |
| `captionedFinalText` | False by default. Hold final text for a separate post after an automatic spoken reply; send text alone if no voice is produced or preparation fails. Native voice cannot contain a caption. Does not affect explicit sends, transcripts or ACP streaming/order. |
| `voiceMediaLoadTimeoutSeconds` | Source audio read/download deadline for explicit and automatic voice: 15 seconds (integer, 1–2,147,483). Does not limit TTS synthesis, conversion, upload or ordinary attachments. |

## Grant commands and use reaction menus

Enable native text commands and grant access to specific Fluxer IDs. This grants command access, not just menu access; chat access alone is insufficient.

```json
{ "commands": { "text": true, "allowFrom": { "fluxer-for-openclaw": ["234567890123456789"] } } }
```

Bare IDs work with a single configured origin. If accounts span multiple origins (even disabled accounts), use `ACCOUNT_ID:USER_ID`, e.g. `lab:234567890123456789`, in the channel grant or global `commands.allowFrom["*"]` fallback. Use `default` for the flat account. An explicit `"*"` list entry grants commands to any otherwise admitted sender in scope. For explicit owners in `commands.ownerAllowFrom`, include the channel prefix, e.g. `fluxer-for-openclaw:lab:234567890123456789`; owner checks also apply to ordinary messages. DM allowlists and pairing still use raw IDs.

| Command | What to do |
| --- | --- |
| `/status` | Show current session status without opening a menu. |
| `/stop` | Interrupt this conversation's active media preparation or dispatch, not other work in a shared session or a future turn. Recognized stop phrases (e.g. `stop`, `/stop.`) follow the same command, mention and DM access rules. |
| `/model` | Choose a provider, then a model; check route, billing and sign-in information before selecting. |
| `/think`, `/reasoning`, `/verbose` | Select a session setting. Menus show the current value when known. |

React with the numbered emoji on the current menu (9️⃣/🔟 page when offered). Only the requester can use each menu message, once, within two minutes. Uninitialized sessions, unavailable catalogs or unknown thinking levels may give a text response instead. Reopen after a catalog change or session reset; a reset during application can apply a setting to the new session. If a config reload drops the request, resend the command or reopen the menu.

## React to a community message

Use the OpenClaw `message` tool with `action: "react"`, the community channel as
`target`, and an `emoji`. Supply the Fluxer `messageId` as a string, or omit it
to use the trusted current message ID. For example:

```json
{"action":"react","channel":"fluxer-for-openclaw","target":"123456789","messageId":"987654321","emoji":"👍"}
```

Add `"remove": true` to remove **only this bot's** matching reaction. Use a
Unicode emoji (including ZWJ sequences) or a custom emoji as `name:id`,
`<:name:id>`, or `<a:name:id>`. The normalized emoji must be 1–64 characters.
The selected account's channel and community filters apply. Delegated actions
are limited by OpenClaw to the current conversation and account.

Fluxer enforces message history access and permissions, including
`ADD_REACTIONS` when adding a new emoji to a message. Same-community custom
emoji do not require `USE_EXTERNAL_EMOJIS` on Fluxer versions with the
[same-community fix](https://github.com/fluxerapp/fluxer/pull/3649).
Cross-community custom emoji are not guaranteed. Fluxer's documented limit
is 30 requests per 10 seconds per channel; a rate limit is reported without
retrying. This action neither clears others' reactions nor delivers inbound
reaction events to the agent.

## Send and receive community stickers

Use the native `message` tool with `action: "sticker"` and one to three
existing sticker IDs from the target community. Keep IDs as decimal strings,
not numbers. All stickers are posted together, in the supplied order. Omit the optional
message text: this action sends stickers only.

```json
{"action":"sticker","channel":"fluxer-for-openclaw","target":"123456789","stickerId":["987654321"]}
```

The usual account, channel and community restrictions apply; Fluxer decides
whether the bot may post and use each sticker. Stickers from another community
may require global expressions and the external-sticker permission; do not
assume they are available. The action does not upload files or create stickers.

Incoming community stickers supply untrusted structured metadata (ID, name
and animated flag when present), not commands or downloaded images. A
sticker-only message appears as `[sticker]` if the normal sender and mention
rules admit it; stickers alongside text leave that text unchanged.

### Explicit outbound user mentions

Ordinary messages do not ping anyone. For a single community text message sent
through OpenClaw's `message` tool (`action: "send"`), set
`fluxerMentionUserIds: ["USER_ID"]` and begin the text with `<@USER_ID>`
followed by a space (or end the message there). For multiple users, put their
space-separated tags at the start of the first line. This also works with
`replyTo`. Quoted or code-only tags do not opt in; role, mass and automatic
reply pings remain disabled. DMs, media and text longer than one message do
not support this option.

If OpenClaw forces Core delivery or requires queue persistence, it skips the
plugin's send preparation and can deliver the text without pinging. Prepared
mention sends are single-use and cannot be replayed after expiry or restart.

### Native polls

Preview pending live acceptance. In an allowed community text channel, ask the agent to create a poll with
two to ten options using OpenClaw's native message poll action. Fluxer must
enable poll creation for the bot, and the bot needs both Send Messages and
Send Polls in that channel. This action does not support DMs or threads. Polls are not anonymous; reply references and durations in seconds are not supported.

In an allowed community text channel, use OpenClaw's message `read` action
with the current channel and the poll's `messageId` (or `message_id`).
Delegated reads run during an authorized inbound turn in the same Fluxer
conversation and bot account. DMs, other channels and threads are not supported.
Run the action in the connected OpenClaw runtime; a standalone CLI process
cannot use the Gateway's live Fluxer connection.

The result includes the expiry timestamp and the provider's finalization
status (unknown if Fluxer omits it). An expired poll may not yet be finalized.
Fluxer can expose a total without exposing per-option counts: hidden counts
are omitted, not reported as zero. Voter identities are never returned.
The action does not schedule reminders.
