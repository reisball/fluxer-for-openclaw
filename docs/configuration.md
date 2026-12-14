# Plugin Reference

[Connect your first Fluxer bot](setup.md) for a working one-channel configuration. This reference covers **0.3.6** unless a section says otherwise.

| Task | Jump to |
| --- | --- |
| Connect a bot and choose an agent | [Common settings](#common-settings) · [Binding precedence](#binding-precedence) |
| Decide who can start a turn | [Community access](#limit-community-access-and-mentions) · [Mention precedence](#when-a-mention-is-required) · [Private text mode](#private-text-mode) · [One-to-one DMs](#admit-one-to-one-dms) |
| Control what appears in chat | [Replies and previews](#choose-reply-links-quoted-text-and-status-cards) · [Progress cards](#live-status-cards) · [Commands and menus](#grant-commands-and-use-reaction-menus) |
| Send a message | [Community targets](#send-to-a-community-channel) · [User mentions](#explicit-outbound-user-mentions) · [Existing DMs](#return-to-an-existing-dm) · [New DMs](#start-a-dm-by-user-id) |
| Share media or react | [Files](#send-and-receive-files) · [Voice and transcripts](#use-voice-notes-and-transcripts) · [Reactions](#react-to-a-community-message) · [Stickers](#send-and-receive-community-stickers) |
| Diagnose a problem | [Trace a missing reply](#trace-a-missing-reply) |
| Create and read native polls | [Native polls](#native-polls) |

## Connect accounts and route them to agents

For a community reply, check all three requirements.

| Decision | Who controls it | What to check |
| --- | --- | --- |
| Can the bot read and post here? | Fluxer | Invite each bot to the community. Check **View Channel** and **Send Messages** in the destination. Outgoing files and voice need **Attach Files**. [Reactions](#react-to-a-community-message) have additional requirements. |
| Which agent handles the message? | Top-level OpenClaw `bindings` | Match the plugin, bot account and optional community or peer. A missing binding or mismatched agent blocks the turn. |
| May this message trigger that agent? | [Per-bot access rules](#limit-community-access-and-mentions) | Check the community, channel, sender and mention requirements. [Commands](#grant-commands-and-use-reaction-menus) also require OpenClaw authorization. |

### Common settings

Enable the plugin at `plugins.entries.fluxer-for-openclaw.enabled`. Put bot settings under **`channels.fluxer-for-openclaw`** for the default bot, or **`channels.fluxer-for-openclaw.accounts.<id>`** for a named bot. Named bots do not inherit the default bot's flat settings or credentials. The top-level `behavior` block is shared. Top-level `bindings`, `commands` and `diagnostics` sit alongside `channels`.

| Setting | Default or requirement | Use |
| --- | --- | --- |
| `enabled` | Off unless explicitly `true` | Enable each bot separately. Root `false` disables **all** bots. For named bots only, omit both root `enabled` and root `origin` to avoid listing `default`. |
| `origin` | Required when enabled | Use `https://fluxer.app` for Fluxer Cloud. For self-hosting, use an HTTPS origin without credentials, path, query or fragment. The public API and secure WebSocket must share its host and port. |
| `agentId` | Required for `default`, optional for named bots | Reject a binding that selects a different agent. Omit on a named bot to let different bindings select different agents. |
| `accounts` | Optional, root only | Map account IDs to complete bot configurations. Account and agent IDs use 1–64 lowercase letters, digits, underscores or hyphens, starting with a letter or digit. The account names `default`, `constructor` and `prototype` are reserved. |
| `token` | Required for enabled named bots only | Prefer a SecretRef with `source` (`env`, `file`, `exec` or `store`), `provider` and `id`. A nonblank string is also accepted. Use distinct tokens on the same origin. The default bot reads `FLUXER_BOT_TOKEN` from the Gateway environment instead. |
| `logLevel` | `info` | Choose `debug`, `info`, `warn` or `error`. [Delivery tracing](#trace-a-missing-reply) is separately opt-in. |

For the [setup example](setup.md), you can allow more channels. Replace `channelId` with a [`channels` map](#limit-community-access-and-mentions) and set `"requireMention": true` to keep the same mention rule. DMs remain [disabled by default](#admit-one-to-one-dms).

### Binding precedence

Use `"channel": "fluxer-for-openclaw"` and the bot’s `accountId` in each `match`. Use raw numeric Fluxer IDs as strings. Among these bindings, OpenClaw selects the most specific match.

| Priority | Additional fields in `match` | Scope |
| --- | --- | --- |
| 1 | `"peer": {"kind":"channel","id":"234567890123456781"}` | One community channel |
| 1 | `"peer": {"kind":"direct","id":"345678901234567891"}` | DMs from this user ID |
| 2 | `"guildId": "123456789012345678"` | One community, excluding DMs |
| 3 | None | Account-wide fallback, including admitted DMs |

Setting the bot’s `agentId` alone creates no binding. If it disagrees with the winning binding, the plugin ignores the message without trying a broader match. Expanding `guildIds` also requires a binding that covers the additional communities.

For example, set `FLUXER_LAB_TOKEN` in the protected Gateway environment and merge this named account and its bindings into your configuration. Replace the sample IDs and origin. OpenClaw routes the first channel to `qa-agent` and the second to `lab-agent`. Both require a mention or direct reply.

```json
{
  "channels": {
    "fluxer-for-openclaw": {
      "accounts": {
        "lab": {
          "enabled": true,
          "origin": "https://fluxer.example",
          "token": { "source": "env", "provider": "default", "id": "FLUXER_LAB_TOKEN" },
          "guildId": "123456789012345678",
          "channels": { "234567890123456781": {}, "234567890123456782": {} },
          "requireMention": true
        }
      }
    }
  },
  "bindings": [
    { "agentId": "lab-agent", "match": { "channel": "fluxer-for-openclaw", "accountId": "lab" } },
    { "agentId": "qa-agent", "match": {
      "channel": "fluxer-for-openclaw", "accountId": "lab",
      "peer": { "kind": "channel", "id": "234567890123456781" }
    } }
  ]
}
```

For Gateway operations, specify the account ID when several named bots are configured. OpenClaw selects a sole named bot automatically if there is no default bot.

**Session history.** Named bots keep community histories separate by account and channel even with the same agent or `session.groupScope: "main"`. For the default bot, scheduled sends and `openclaw agent --deliver` use the matching binding’s scope when identifiable. If the community is unknown, an inbound community binding can select a different history.

## Limit community access and mentions

**Without filters, any human who can post in a channel the bot reads and routes can reach the agent and its tools.** Restrict public bots to trusted communities and senders. Filters only narrow existing access.

Use exact IDs as strings of 1–20 digits with no leading zero. All applicable filters must pass. Names and wildcards are invalid here.

| Bot setting | When omitted | When set |
| --- | --- | --- |
| `guildId`, `guildIds` | Any community | Allow one ID or a list. If both are set, the ID must match both. An empty list blocks all communities. |
| `channelId` | No single-channel limit | Allow one channel. Mutually exclusive with `channels`. |
| `channels` | No channel map restriction | Allow only the listed channel IDs (up to 256). Use `{}` per channel to inherit the account’s mention rule. An empty map blocks all community channels. |
| `channelAllowFrom` | Any otherwise eligible sender | Map channel IDs to allowed inbound human or bot IDs. An empty list blocks everyone in that channel. Unlisted channels stay unrestricted by this map. Threads and forum posts do not inherit a parent’s list. |
| `botAllowFrom` | `[]` | Admit only the listed other bots (up to 256 distinct IDs), subject to all other checks. The bot always ignores itself and webhooks. |

For example, replace the setup guide’s `channelId` with these bot settings. In the first channel, only the listed sender can trigger a turn, and a mention or reply is required. In the second, any human can start a turn without a mention.

```json
{
  "channels": {
    "234567890123456781": { "requireMention": true },
    "234567890123456782": {}
  },
  "channelAllowFrom": { "234567890123456781": ["345678901234567891"] }
}
```

### When a mention is required

Mention the connected bot or reply directly to one of its messages. For a reply to count, Fluxer must identify the bot as the original author. Include text or supported content beyond the mention. A typed name alone does not count.

| Sender and context | Rule |
| --- | --- |
| Admitted one-to-one DM | No mention required. [DM policy](#admit-one-to-one-dms) applies. |
| Listed bot in a community | `botRequireMention` defaults to `true` and is independent of every human setting. |
| Human in a community | Use `channels.<id>.requireMention` first, then the bot’s `requireMention`. If neither is set, the default is **`true` with `channelId`** and **`false` otherwise**, even for a one-entry `channels` map. |

#### Private text mode

Starting in 0.3.5 (default `false`), `"mentionFreePrivateChannels": true` overrides both the account and per-channel human mention rules.

Starting in 0.3.6, to limit the mode to selected communities, set `mentionFreePrivateChannels: true` and
`mentionFreePrivateChannelGuildIds: ["123456789012345678"]` on the bot account. Omit the list
to keep the account-wide behavior, or set it to `[]` to select none. Outside the list, normal
mention rules apply. This list does not grant access or replace `guildId` / `guildIds`.


- Humans can omit the mention only in community text channels where the current `@everyone` role and channel override confirm that `@everyone` lacks `VIEW_CHANNEL`. Other roles may still have access.
- Public channels, other channel types and failed or inconclusive visibility checks require a mention or direct reply. The plugin checks visibility again before dispatching queued messages.
- All routing and sender restrictions remain in force. Bot messages and DMs keep their own rules.

### Bot loop limits

Each receiving account tracks each sending bot separately per channel, including DMs. Configure these integers under `botLoop`. Exceeding the rolling limit drops that event and starts the cooldown. Further blocked messages do not extend it.

| Setting | Default | Range |
| --- | ---: | ---: |
| `maxEvents` | 12 | 1–120 |
| `windowSeconds` | 60 | 1–600 |
| `cooldownSeconds` | 60 | 1–3,600 |

## Inherit chat behavior
Set chat defaults under `behavior` in the Fluxer channel configuration or a
named bot account. Put community overrides under that account's `communities`
map (at the channel root for the flat account). Use Fluxer IDs as keys.

```json
{
  "behavior": { "replyToMode": "off", "requireMention": true },
  "communities": {
    "123456789012345678": {
      "channelClasses": {
        "privateText": { "requireMention": false, "statusCard": "plain" }
      },
      "categories": {
        "234567890123456789": { "behavior": { "statusCard": "icons" } }
      },
      "rooms": {
        "345678901234567890": { "behavior": { "statusCard": "off" } }
      }
    }
  }
}
```

Per field, the most specific value wins: built-in defaults, plugin
`behavior`, named bot settings, community, channel class, category,
then room. Missing fields inherit; `false` and `"off"` override.

- `text` applies to text channels visible to the community's default role;
  `privateText` applies to confirmed private text channels. These classes are
  mutually exclusive. If visibility cannot be verified, neither applies.
  `voice` applies to voice channels and does not enable calls. A failed
  channel lookup skips both class and category; an explicit room override
  still applies.
- Community overrides do not apply to DMs. Overrides are not access grants
  or allowlists; the existing `channels` restriction is unchanged.
- Flat behavior keys stay at their existing bot scope. They override shared
  defaults for named bots, but a new `behavior` value wins at the same scope.
  For the default bot, the root `behavior` block wins over its flat keys.
- The legacy `channels.<id>.requireMention` setting stays at room scope.
  `communities.<id>.rooms.<id>.behavior.requireMention` wins over it without
  changing the allowlist. The old private mention opt-in and its community
  allowlist retain their legacy behavior: within that scope they replace
  legacy mention settings, including the old channel map's mention setting.
  A new bot-level or more specific `requireMention` overrides that opt-in.
  To migrate, set `channelClasses.privateText.requireMention: false` on each
  intended community and remove the two legacy private mention keys once
  those communities are covered. No config file is rewritten automatically.

Supported behavior fields are `requireMention`, `replyToMode`, `linkPreview`,
`includeReplyContext`, `statusCard`, `statusCardReply`, `statusCardSummary`,
`statusCardSummaryPlacement`, `statusCardRecap`, `statusCardMaxToolRows`,
`showVoiceTranscript`, `voiceTranscriptReply`, and `captionedFinalText`.
These overrides apply to incoming turns and their replies. Standalone
outbound sends and polls do not use the incoming turn's link-preview setting.

## Choose reply links, quoted text and status cards

Typing indicators run during dispatch independently of cards. The plugin splits long replies into chunks of up to 3,900 characters and keeps Markdown tables together when they fit.

| Bot setting | Default | Behavior |
| --- | --- | --- |
| `linkPreview` | `true` | Allow Fluxer to preview links in ordinary outgoing text. Set to `false` to suppress previews while keeping links. |
| `replyToMode` | Unset | Link automatic text chunks and initial file or voice posts, leaving media caption continuations unlinked. Choose `off` for no links, `first` for the first successful automatic post per turn, or `all` for every automatic post including continuations. |
| `includeReplyContext` | `false` | Give the agent up to 2,000 characters of validated same-channel quoted text as untrusted context. Only text already supplied by Fluxer is eligible. The plugin never fetches the original or includes quoted attachments. |

Cards, summaries, transcripts, error notices and explicit sends do not consume the first automatic reply slot. For an explicit `message` send, pass the original message ID as `replyTo`, [including for voice](https://github.com/reisball/fluxer-for-openclaw/issues/67).

Sender filters check the triggering sender. Quoted humans may therefore be outside the sender list. Quotes from unlisted bots are omitted except for the connected bot itself. Quote inclusion has no effect on mention detection.

### Live status cards

To show tool activity and public progress updates, add these settings to the bot.

```json
{
  "statusCard": "detailed",
  "statusCardMaxToolRows": 3,
  "statusCardSummaryPlacement": "reply"
}
```

With cards enabled, the plugin requests structured progress in place of default standalone tool updates. A visible tool call starts a temporary **Working** message. The bot edits it in place, refreshing elapsed time about every ten seconds between updates, and tries to delete it when dispatch ends. Time starts at dispatch, after inbound media preparation. A turn without visible tool calls can still have a summary.

| Bot setting | Default | Behavior |
| --- | --- | --- |
| `statusCard` | `off` | `plain` shows tool labels and states as text. `icons` uses compact symbols. `detailed` shows short updates while a tool runs if OpenClaw marks the progress text as public to the channel. |
| `statusCardReply` | `false` | Set to `true` to link the temporary card to the triggering message without pinging the author. |
| `statusCardMaxToolRows` | `5` | Show the most recently started calls in start order. Choose an integer from 1 to 12. |
| `statusCardSummary` | `true` | Show elapsed time and total observed tool calls, including calls beyond the row limit. |
| `statusCardSummaryPlacement` | `append` | Edit the last confirmed plain-text chunk if the summary fits. Otherwise send a separate reply, as for voice or files. Choose `reply` to always use a separate reply. |
| `statusCardRecap` | `false` | Include a separate breakdown of calls grouped by tool and outcome. This works even if the summary is off. |

Cards exclude hidden calls and never use tool arguments or results as progress text. Anyone who can read the conversation can see public updates. Summaries and recaps require cards to be enabled and a confirmed final reply. A failed summary edit is not retried as a separate post.

## Grant commands and use reaction menus

Type commands in a conversation where you already have chat access. Mention or reply to the bot where required. Bot messages, voice transcripts and messages with attachments are treated as content. Enable text commands and grant access to trusted users at the **top level** of the OpenClaw configuration.

```json
{
  "commands": {
    "text": true,
    "allowFrom": { "fluxer-for-openclaw": ["345678901234567891"] }
  }
}
```

This grants OpenClaw command access beyond the menus. Community and DM allowlists alone do not authorize commands. Use these ID formats for command grants.

| Configured Fluxer origins | `commands.allowFrom["fluxer-for-openclaw"]` entry | Explicit `commands.ownerAllowFrom` entry |
| --- | --- | --- |
| One | `345678901234567891` | `fluxer-for-openclaw:345678901234567891` |
| Several, including disabled accounts | `lab:345678901234567891` | `fluxer-for-openclaw:lab:345678901234567891` |

Use `default` for the unnamed bot in qualified IDs. The same grant format applies to the global `commands.allowFrom["*"]` fallback. A list entry of `"*"` authorizes every otherwise eligible human in scope. Owner checks also apply to ordinary messages. Keep raw IDs for pairing and DM access.

| Command | What it does |
| --- | --- |
| `/new` | Start a fresh conversation context through OpenClaw’s session reset handling. |
| `/status` | Show the current session status without a menu. |
| `/stop` | Interrupt active media preparation or dispatch in this conversation. Recognized stop phrases such as `stop` and `/stop.` follow the same access checks. They cannot cancel a future turn or another conversation sharing the session. |
| `/model` | Choose a provider and then a model for the session. Check the displayed runtime, billing and sign-in information before selecting. |
| `/think` | Select a thinking level supported by the current model. |
| `/reasoning` | Choose how OpenClaw displays reasoning. |
| `/verbose` | Change the session’s verbosity level. |

**Community menus.** Send `/model`, `/think`, `/reasoning` or `/verbose` without arguments. React to the current menu with 1️⃣–8️⃣ to choose an item, 9️⃣ for the previous page or 🔟 for the next when offered. Each menu message accepts one selection by the requester within two minutes. Access and session checks run again on selection.

DMs use OpenClaw’s native text handling without reaction menus. Explicit values such as `/verbose on` also use text handling. Available options and other native commands depend on OpenClaw and the selected model. A new session, locked model, missing catalog or unknown thinking levels can lead to a text response. Reopen the menu after a catalog change, configuration reload or reset. A reset during selection can apply the change to the new session.

## Admit one-to-one DMs

Fluxer must permit the DM. Set `dmPolicy` and `allowFrom` (default `[]`) on the receiving bot and supply a matching binding. Community access and command grants do not open DMs. Group DMs are unsupported.

| `dmPolicy` | Who can reach the agent |
| --- | --- |
| `disabled` (default) | Nobody via DM. |
| `allowlist` | Use a nonempty `allowFrom` list of sender IDs, for example `["345678901234567891"]`. |
| `pairing` | New human senders outside the allowed set get a code. Approvals are account-specific. |
| `open` | Anyone Fluxer allows to DM the bot. Requires `"*"` in `allowFrom`. |

**Remove the wildcard when leaving open access.** It also permits everyone under `pairing` or `allowlist`.

For a known sender, append a direct binding like this one to the top-level `bindings` array. Use the sender’s user ID here. For unknown senders, use an account-wide binding without `peer` or `guildId`. This also routes eligible community messages unless a more specific binding wins.

```json
{
  "agentId": "lab-agent",
  "match": {
    "channel": "fluxer-for-openclaw",
    "accountId": "lab",
    "peer": { "kind": "direct", "id": "345678901234567891" }
  }
}
```

Before approving a DM-only user, set [`commands.ownerAllowFrom`](#grant-commands-and-use-reaction-menus) to the intended owner. With no owner configured, the CLI also makes the first approved sender a command owner. Run `openclaw pairing approve fluxer-for-openclaw <code>` (add `--account <id>` for a named bot), then ask the sender to send a new DM.

**Bot senders** must pass both `botAllowFrom` and the receiving bot’s DM policy, even under `open`. For `allowlist`, put the sending bot’s user ID in both `botAllowFrom` and `allowFrom`. The plugin verifies the sole other participant. Bots get no pairing challenges or command privileges. [Loop limits](#bot-loop-limits) apply.

**History** stays separate by account and peer for named bots. The default bot honors OpenClaw’s effective DM scope except for `main`, including implicit `main`, which uses account-and-peer history instead. Existing history is not copied. Peers linked by `session.identityLinks` can share a history.

### Return to an existing DM

| Task | Target and requirements |
| --- | --- |
| Reply during an admitted turn | Automatic replies stay in the DM. The `message` tool can send text or attachments through the same bot. Use the triggering ID as `replyTo` for a link. |
| Send later to an established human DM | Use `fluxer-for-openclaw:<dm-channel-id>` on the same account. An admitted inbound human DM must have established the conversation first. A session, pairing approval or allowlist entry alone is insufficient. |
| Return a deferred final answer | The producing session must identify the same bot and participant. Omit the reply reference. A destination session alone, shared identity alias or cross-channel peer key cannot authorize it. |

The plugin remembers established human conversations across restarts. Users with older conversations must send an admitted DM after upgrading to a version with this feature. Bot DMs permit replies during the turn only. Channel-ID sends never create DMs.

Later delivery requires a current matching binding, DM policy (including any pairing approval) and verified participant. A `message` tool request must come from the participant’s own DM on the same account, agent and scoped session. Host-native actions without a tool or requester context can also deliver. A deferred final answer needs an account-and-peer session, though a sole default bot also accepts a bound `per-channel-peer` session.

During an active DM turn, only its authorized reply can be prepared. An overlapping send may stop between parts. Already delivered parts remain visible.

**Retention.** Each record stores the conversation and participant IDs in plaintext, without message content or credentials. Keep the Gateway state and backups private. Records do not expire. Revoking access blocks delivery but leaves the record, so reauthorization can restore delivery. To forget a conversation, stop the account, remove its record under `<stateDir>/fluxer-for-openclaw/established-dms-v1/<scope-hash>/<dm-channel-id>.json` and restart. The scope covers the instance, account and bot. A subsequent admitted human DM establishes the record again.

## Start a DM by user ID

On the **sending bot**, add the recipient’s user ID to `outboundDmRecipients` (default `[]`). For this example, set it to `["345678901234567891"]`. Then use the OpenClaw `message` tool with a `user:` target and no thread or reply reference.

```json
{
  "action": "send", "channel": "fluxer-for-openclaw", "accountId": "lab",
  "target": "user:345678901234567891", "message": "Hello!"
}
```

Only listed user IDs qualify. A bare numeric target means a channel. This permission allows initiation without prior contact, independently of inbound policy, pairing, command grants or community membership. Removing an ID revokes initiation while leaving independently authorized replies available.

Fluxer opens or reuses the one-to-one conversation. The plugin verifies the sole peer. OpenClaw outbound and cross-context rules, Fluxer privacy settings, blocking and instance policy still apply. A delivery receipt cannot confirm that the peer saw the message.

For another OpenClaw bot to reply, configure [inbound bot admission and a binding](#admit-one-to-one-dms) there. To process that return message, configure reciprocal admission and routing on the initiating bot. Only independent initiation in the reverse direction needs another outbound recipient grant.

## Send to a community channel

Automatic replies use the receiving bot. For explicit OpenClaw `message` actions, select the intended `accountId` and use a numeric channel ID or `fluxer-for-openclaw:<channel-id>` as the target. The plugin checks the destination community and channel against that account’s filters. Inbound sender and mention rules do not limit destinations. It never switches bots to bypass a denial.

### Explicit outbound user mentions

Ordinary sends suppress pings. To notify a user in a single community text message, include both a leading tag and the user’s ID in `fluxerMentionUserIds`. For example, use this `message` action.

```json
{
  "action": "send", "channel": "fluxer-for-openclaw", "accountId": "lab",
  "target": "234567890123456781",
  "message": "<@345678901234567891> Your report is ready.",
  "fluxerMentionUserIds": ["345678901234567891"]
}
```

Supply 1–100 user IDs. Each must have a matching `<@ID>` tag at the start of the first line, separated by spaces and followed by a space or the end of the message. You can include `replyTo`. Quoted tags and code examples do not opt in. Role, mass and automatic reply pings stay disabled. DMs, media and text requiring multiple posts cannot use this option.

If OpenClaw forces Core delivery or requires queue persistence, it can skip plugin preparation and deliver text without pinging. Prepared mentions are single-use and expire after 30 seconds or a restart.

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

| Bot setting | Default | Behavior |
| --- | --- | --- |
| `showVoiceTranscript` | `false` | After access and mention checks, post the transcript with 📝 and no ping. Everyone in the conversation can read it. Posting failure on an active channel still allows delivery to the agent. |
| `voiceTranscriptReply` | `false` | Link a visible transcript to the recording. Otherwise it appears as a standalone post. |
| `captionedFinalText` | `false` | Post final text separately after an automatic spoken reply. Native voice cannot carry a caption. Send text alone if no voice is produced or preparation fails. Excludes explicit sends, transcripts and ACP streaming/order. |
| `voiceMediaLoadTimeoutSeconds` | `15` | Source audio read/download deadline for explicit and automatic voice (integer, 1–2,147,483). Independent of synthesis, conversion, upload and ordinary attachments. |

## React to a community message

Use `message` with `action: "react"`. Supply a string `messageId` or omit it to use the trusted current message ID.

```json
{
  "action": "react", "channel": "fluxer-for-openclaw", "accountId": "lab",
  "target": "234567890123456781", "messageId": "456789012345678912", "emoji": "👍"
}
```

Use Unicode (including joined emoji) or a custom emoji as `name:id`, `<:name:id>` or `<a:name:id>`. The normalized value must be 1–64 characters. Set `"remove": true` to remove only this bot’s matching reaction. Delegated actions stay in the current conversation and account. Incoming reactions do not reach the agent as messages.

Check **Read Message History** in Fluxer and **Add Reactions** when adding a new emoji to a message. The [same-community fix](https://github.com/fluxerapp/fluxer/pull/3649) allows local custom emoji without `USE_EXTERNAL_EMOJIS`. Cross-community emoji may be unavailable. The plugin reports rate limits without retrying.

## Send and receive community stickers

Use the `message` tool with one to three existing sticker IDs from the target community. Supply decimal strings in the desired order. The bot posts them together without accompanying text.

```json
{
  "action": "sticker", "channel": "fluxer-for-openclaw", "accountId": "lab",
  "target": "234567890123456781", "stickerId": ["567890123456789123"]
}
```

Fluxer controls sticker access. External stickers may require global expressions and the external-sticker permission. This action cannot upload or create stickers.

Incoming community stickers supply untrusted metadata (ID, name and animated flag when present) without downloading images. A sticker-only message appears as `[sticker]` if sender and mention rules admit it. Stickers alongside text leave that text unchanged.

## Trace a missing reply

1. Run `openclaw channels status` and check that the intended bot is enabled, configured and connected. Check [Fluxer permissions and the binding](#connect-accounts-and-route-them-to-agents). A log entry of `agent_binding_missing_or_mismatched` points to a missing route or conflicting `agentId`.
2. Check [sender and mention rules](#limit-community-access-and-mentions) or [DM admission](#admit-one-to-one-dms). Try a short text message mentioning the bot in the allowed community channel. If only commands fail, check [command grants](#grant-commands-and-use-reaction-menus).
3. For delivery details, append `fluxer.delivery` to top-level `diagnostics.flags` and run `openclaw logs --follow`. For example, merge this fragment if no flags are set.

```json
{ "diagnostics": { "flags": ["fluxer.delivery"] } }
```

Tracing is off by default. Remove the flag to stop it. Keep the bot’s `logLevel` at `info` to see dispatch and confirmed delivery. `warn` retains partial, pending, missing-receipt and voice warnings. `error` keeps terminal failures. Gateway log filtering also applies.

Match `dispatch_started` to the outcome by `correlation`. The trace omits message content and platform IDs. `elapsedMs` measures time since turn preparation.

| Event | Meaning |
| --- | --- |
| `delivery_confirmed` | Fluxer confirmed a post and OpenClaw settled delivery. |
| `delivery_partial` | A post succeeded but part of the turn failed. Check the conversation before resending. |
| `delivery_pending`, `delivery_receipt_missing` | Delivery is pending or could not be verified. |
| `delivery_not_visible` | No visible delivery was recorded. |
| `delivery_failed`, `dispatch_failed`, `dispatch_cancelled` | Delivery failed, dispatch failed or the turn was cancelled. |

**Retry only when safe.** A community destination lookup or DM participant check can fail before sending due to a timeout, network failure, HTTP 429 or 5xx. OpenClaw can retry a reported transient pre-send failure, respecting a valid `Retry-After` delay. The plugin rechecks access. A denial or cancellation is not a retry signal. If a post or upload might already have reached Fluxer, check the destination before retrying.

## Native polls

An agent can use the OpenClaw `message` tool with `action: "poll"` to create a standalone poll in an allowed community text channel. DMs, threads and reply targets are excluded.

For a scoped self-hosted setup:

1. In Fluxer Admin, open **Instance Configuration → Polls** and check **Allow polls**. Before enabling it, review the existing rollout and inclusion lists so you do not unintentionally enable polls for other accounts.
2. Add the bot's **user ID**, not the channel ID, under **Always-on User IDs**. Preserve existing entries and check that the bot is not excluded. No global rollout increase is needed.
3. Grant the bot **Send Messages** and **Send Polls** in the target channel.

If Fluxer returns HTTP 403 with `POLLS_UNAVAILABLE`, check the saved experiment settings and bot ID first. Enabling **Allow polls** alone did not unblock the bot in the live test.

| OpenClaw tool inputs | Fluxer behavior |
| --- | --- |
| `pollQuestion`, `pollOption` | One question with 2–10 text options. |
| `pollMulti` | Single choice by default. With `true`, voters can select any number of options. The adapter accepts only `maxSelections` of 1 or the full option count. |
| `pollDurationHours`, `message` | Optional duration in positive whole hours and accompanying text. |

Only non-anonymous polls are supported. Reply references and durations in seconds are not supported.

To read a poll, use OpenClaw's message `read` action with the current channel and the poll's `messageId` (or `message_id`). Delegated reads require an authorized inbound turn in the same Fluxer conversation and bot account. DMs, other channels and threads are not supported. Use the connected OpenClaw runtime, not a standalone CLI process.

Reads return expiry, finalization status when known, and aggregate counts when visible to the bot. Hidden counts are omitted, not treated as zero. Voter identities are not returned, and reminders are not scheduled automatically.
