# Plugin Reference

[Connect your first Fluxer bot](setup.md) for a working one-channel configuration. This guide explains how the settings fit together, walks through a complete community configuration and then documents each option. It covers **0.3.6** unless a section says otherwise.

| Task | Jump to |
| --- | --- |
| Connect a bot and choose an agent | [Common settings](#common-settings) · [Binding precedence](#binding-precedence) |
| Decide who can start a turn | [Community access](#limit-community-access-and-mentions) · [Mention precedence](#when-a-mention-is-required) · [Private text mode](#private-text-mode) · [One-to-one DMs](#admit-one-to-one-dms) |
| Vary behavior by community, channel type, category or channel | [Inherit chat behavior](#inherit-chat-behavior) · [Complete example](#example-a-project-community) · [Behavior precedence](#behavior-precedence) |
| Keep an existing configuration | [Compatibility with earlier settings](#compatibility-with-earlier-settings) |
| Control what appears in chat | [Replies and previews](#choose-reply-links-quoted-text-and-status-cards) · [Progress cards](#live-status-cards) · [Commands and menus](#grant-commands-and-use-reaction-menus) |
| Send a message | [Destination names](#find-a-destination-by-name) · [Community targets](#send-to-a-community-channel) · [User mentions](#explicit-outbound-user-mentions) · [Existing DMs](#return-to-an-existing-dm) · [New DMs](#start-a-dm-by-user-id) |
| Share media or react | [Files](#send-and-receive-files) · [Voice and transcripts](#use-voice-notes-and-transcripts) · [Reactions](#react-to-a-community-message) · [Stickers](#send-and-receive-community-stickers) |
| Manage pinned messages | [List, pin and unpin](#pinned-messages) |
| Diagnose a problem | [Trace a missing reply](#trace-a-missing-reply) |
| Create and read native polls | [Native polls](#native-polls) |

## Connect accounts and route them to agents

Four independent decisions shape a community reply. The first three decide **whether** a message reaches an agent and which one. Behavior only shapes **how** the bot handles a message that has already been admitted.

| Decision | Who controls it | What to check |
| --- | --- | --- |
| Can the bot read and post here? | Fluxer | Invite each bot to the community. Check **View Channel** and **Send Messages** in the destination. Outgoing files and voice need **Attach Files**. [Reactions](#react-to-a-community-message) have additional requirements. |
| Which agent handles the message? | Top-level OpenClaw `bindings` | Match the plugin, bot account and optional community or peer. A missing binding or mismatched agent blocks the turn. |
| May this message trigger that agent? | [Per-bot access rules](#limit-community-access-and-mentions) | Check the community, channel and sender filters, then the mention rule. [Commands](#grant-commands-and-use-reaction-menus) also require OpenClaw authorization. |
| How does the bot respond? | [Behavior settings](#inherit-chat-behavior) | Mention rule, reply links, link previews, quoted context, status cards and voice transcripts. Set them once and override them per community, channel type, category or channel. |

The mention rule is the only behavior setting that affects admission. It can hold back a message that passed every access filter until the bot is mentioned. It never admits a message that Fluxer, a binding or an access filter blocks.

### Common settings

Run `openclaw channels status` to check enabled bots. For each bot with a configuration error, Fluxer reports the first problem and suggests a fix. A missing default token points to `FLUXER_BOT_TOKEN` in the Gateway environment. A named bot needs its own resolved `token`. Disabled bots produce no configuration warnings. This local check makes no requests to Fluxer and cannot tell whether the server will accept a token.

Use `openclaw channels status --probe` to check the bot identity over HTTPS and inspect posting permissions for community text channels listed in `channelId` or `channels`. The identity check can pass even when the bot cannot post. Fluxer reads the bot's membership, roles and [channel permission overrides](https://docs.fluxer.com/http-api/permissions/) without sending a test message or opening a new Gateway connection. A positive result covers the permissions checked at that moment. It does not guarantee delivery.

In the status line, `works` refers to authentication. Only `audit ok` confirms that all listed channels passed the permission check. Add `--json` to see each channel's result in `audit.channels`. **Denied** means the bot lacks permission to view or send, or has an active communication timeout. **Unchecked** means the check could not establish the result, for example after a 403, missing role data or a rate limit. Threads and other channel types stay unchecked. Without explicit targets, the probe checks identity only. All requests for one bot share a time limit.

Enable the plugin at `plugins.entries.fluxer-for-openclaw.enabled`. Put bot settings under **`channels.fluxer-for-openclaw`** for the default bot, or **`channels.fluxer-for-openclaw.accounts.<id>`** for a named bot. Named bots do not inherit the default bot's credentials, access filters, `communities` or flat settings. The one exception is the `behavior` block at `channels.fluxer-for-openclaw.behavior`, which also supplies [shared defaults](#behavior-precedence) to every named bot. Top-level `bindings`, `commands` and `diagnostics` sit alongside `channels`.

| Setting | Default or requirement | Use |
| --- | --- | --- |
| `enabled` | Off unless explicitly `true` | Enable each bot separately. Root `false` disables **all** bots. For named bots only, omit both root `enabled` and root `origin` to avoid listing `default`. |
| `origin` | Required when enabled | Use `https://fluxer.com` for Fluxer Cloud. For self-hosting, use an HTTPS origin without credentials, path, query or fragment. The public API and secure WebSocket must share its host and port. |
| `agentId` | Required for `default`, optional for named bots | Reject a binding that selects a different agent. Omit on a named bot to let different bindings select different agents. |
| `accounts` | Optional, root only | Map account IDs to complete bot configurations. Account and agent IDs use 1–64 lowercase letters, digits, underscores or hyphens, starting with a letter or digit. The account names `default`, `constructor` and `prototype` are reserved. |
| `token` | Required for enabled named bots only | Prefer a SecretRef with `source` (`env`, `file`, `exec` or `store`), `provider` and `id`. A nonblank string is also accepted. Use distinct tokens on the same origin. The default bot reads `FLUXER_BOT_TOKEN` from the Gateway environment instead. |
| `logLevel` | `info` | Choose `debug`, `info`, `warn` or `error`. [Delivery tracing](#trace-a-missing-reply) is separately opt-in. |
| `behavior` | Unset | Chat behavior for every conversation of this bot. At the root, it is also the shared default for named bots. See [Inherit chat behavior](#inherit-chat-behavior). |
| `communities` | Unset | Behavior overrides keyed by community ID, with optional channel-class, category and channel levels. Grants no access. |

For the [setup example](setup.md), you can allow more channels. Replace `channelId` with a [`channels` map](#limit-community-access-and-mentions) and add `"behavior": { "requireMention": true }` to keep the same mention rule. DMs remain [disabled by default](#admit-one-to-one-dms).

### Binding precedence

Use `"channel": "fluxer-for-openclaw"` and the bot’s `accountId` in each `match`. Use raw numeric Fluxer IDs as strings. Among these bindings, OpenClaw selects the most specific match.

| Priority | Additional fields in `match` | Scope |
| --- | --- | --- |
| 1 | `"peer": {"kind":"channel","id":"234567890123456781"}` | One community channel |
| 1 | `"peer": {"kind":"direct","id":"345678901234567891"}` | DMs from this user ID |
| 2 | `"guildId": "123456789012345678"` | One community, excluding DMs |
| 3 | None | Account-wide fallback, including admitted DMs |

Setting the bot’s `agentId` alone creates no binding. If it disagrees with the winning binding, the plugin ignores the message without trying a broader match. Expanding `guildIds` also requires a binding that covers the additional communities. Behavior settings never select an agent.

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
          "behavior": { "requireMention": true }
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

**Without filters, any human who can post in a channel the bot reads and routes can reach the agent and its tools.** Restrict public bots to trusted communities and senders. Filters only narrow existing access, and only these bot-level settings decide access. [Behavior settings](#what-behavior-settings-do-not-change) cannot widen or narrow it.

Use exact IDs as strings of 1–20 digits with no leading zero. All applicable filters must pass. Names and wildcards are invalid here.

| Bot setting | When omitted | When set |
| --- | --- | --- |
| `guildId`, `guildIds` | Any community | Allow one ID or a list. If both are set, the ID must match both. An empty list blocks all communities. |
| `channelId` | No single-channel limit | Allow one channel. Mutually exclusive with `channels`. |
| `channels` | No channel map restriction | Allow only the listed channel IDs (up to 256). Use `{}` per channel. A `requireMention` value inside an entry is a [legacy per-channel mention setting](#per-channel-mention-settings). An empty map blocks all community channels. |
| `channelAllowFrom` | Any otherwise eligible sender | Map channel IDs to allowed inbound human or bot IDs. An empty list blocks everyone in that channel. Unlisted channels stay unrestricted by this map. Threads and forum posts do not inherit a parent’s list. |
| `botAllowFrom` | `[]` | Admit only the listed other bots (up to 256 distinct IDs), subject to all other checks. The bot always ignores itself and webhooks. |

For example, replace the setup guide’s `channelId` with these bot settings. Both channels are allowed. In the first, only the listed sender can trigger a turn. In the second, any human can. The `behavior` line keeps the setup guide’s mention rule in both.

```json
{
  "channels": { "234567890123456781": {}, "234567890123456782": {} },
  "channelAllowFrom": { "234567890123456781": ["345678901234567891"] },
  "behavior": { "requireMention": true }
}
```

To let humans in the second channel start a turn without a mention, override the rule for that channel in its community. Add the community ID and the channel under [`rooms`](#inherit-chat-behavior). The channel must still be in the `channels` map.

```json
{
  "communities": {
    "123456789012345678": {
      "rooms": { "234567890123456782": { "behavior": { "requireMention": false } } }
    }
  }
}
```

### Check who can reach the bot

Run `openclaw doctor` to review the effective settings for each enabled, configured bot.
It explains when a human message can trigger a reply without mentioning the bot,
including inherited behavior and room overrides. Class, category and private visibility
rules can depend on channel data that is unavailable during this offline check.

Run `openclaw security audit` to check for unrestricted community access, gaps in
`channelAllowFrom`, and allowed bots that can trigger replies without a mention.
Limit `guildIds` or `channels` first. For each permitted channel, an omitted sender
list leaves human senders unrestricted and an empty list blocks everyone.
Use `botRequireMention` separately for bots.

Both commands flag a leftover `"*"` in [DM settings](#admit-one-to-one-dms) under
`pairing` or `allowlist`. Remove it to restrict senders. These checks leave the
configuration unchanged and make no Fluxer requests. Actual membership, posting
permissions, agent bindings and command grants still determine what a sender can do.

### When a mention is required

Mention the connected bot or reply directly to one of its messages. For a reply to count, Fluxer must identify the bot as the original author. Include text or supported content beyond the mention. A typed name alone does not count.

| Sender and context | Rule |
| --- | --- |
| Admitted one-to-one DM | No mention required. [DM policy](#admit-one-to-one-dms) applies. |
| Listed bot in a community | `botRequireMention` defaults to `true` and is independent of every human setting, including behavior blocks. |
| Human in a community | The `requireMention` value [resolved for that channel](#behavior-precedence). If no scope sets it, the default is **`true` with `channelId`** and **`false` otherwise**, even for a one-entry `channels` map. |

To drop the mention only in private text channels, set `channelClasses.privateText.requireMention` to `false` for the community, as in the [complete example](#example-a-project-community). The older [private text mode](#private-text-mode) still works.

### Bot loop limits

Each receiving account tracks each sending bot separately per channel, including DMs. Configure these integers under `botLoop`. Exceeding the rolling limit drops that event and starts the cooldown. Further blocked messages do not extend it.

| Setting | Default | Range |
| --- | ---: | ---: |
| `maxEvents` | 12 | 1–120 |
| `windowSeconds` | 60 | 1–600 |
| `cooldownSeconds` | 60 | 1–3,600 |

## Inherit chat behavior

Behavior settings decide how the bot handles a message that has already passed Fluxer permissions, routing and access filters. Set a default once, then override only what differs in one-to-one DMs, a community, a kind of channel, a category or a single channel.

| Scope | Location | Applies to |
| --- | --- | --- |
| Shared defaults | `channels.fluxer-for-openclaw.behavior` | Every named bot. For the default bot, this block is its bot scope. |
| Bot | `behavior` on the bot | Every conversation of this bot, including DMs |
| Shared [DM behavior](#customize-one-to-one-dms) | `channels.fluxer-for-openclaw.dm.behavior` | One-to-one DMs on all bots |
| Bot DM behavior | `accounts.<id>.dm.behavior` under `channels.fluxer-for-openclaw` | One-to-one DMs on this named bot |
| Community | `communities.<community-id>.behavior` on the bot | Every channel in that community |
| Channel class | `communities.<community-id>.channelClasses.text`, `.privateText` or `.voice` | Channels of that [class](#how-channels-are-classified) in that community |
| Category | `communities.<community-id>.categories.<category-id>.behavior` | Text and voice channels in that category |
| Channel | `communities.<community-id>.rooms.<channel-id>.behavior` | One channel, by its own ID |

The bot’s settings are at `channels.fluxer-for-openclaw` for the default bot and `channels.fluxer-for-openclaw.accounts.<id>` for a named bot. Each bot reads only its own `communities` map. Channel classes hold the fields directly. Communities, categories and channels wrap them in `behavior`. Each `communities`, `categories` and `rooms` map accepts up to 256 IDs.

**Each field resolves on its own.** A scope that omits a field inherits it from the scope above. `false` and `"off"` are values and override inherited ones. For example, a category can turn status cards off while the channel class above it still decides the mention rule.

| Behavior field | Built-in default | Details |
| --- | --- | --- |
| `requireMention` | `true` with `channelId`, otherwise `false` | [When a mention is required](#when-a-mention-is-required) |
| `replyToMode` | Unset | [Replies and previews](#choose-reply-links-quoted-text-and-status-cards) |
| `linkPreview` | `true` | [Replies and previews](#choose-reply-links-quoted-text-and-status-cards) |
| `includeReplyContext` | `false` | [Replies and previews](#choose-reply-links-quoted-text-and-status-cards) |
| `ackReaction`, `ackReactionScope`, `statusReactions.enabled` | OpenClaw message settings | [Automatic message reactions](#automatic-message-reactions) |
| `fluxer.toolProgressMessages` | Unset (automatic) | [Live status cards](#live-status-cards) |
| `streaming.mode` | `off` | [Live status cards](#live-status-cards) |
| `fluxer.status.mode` | `headline` | [Rolling status list](#rolling-status-list) |
| `fluxer.toolStatusIcons`, `fluxer.patchSummary`, `fluxer.clock`, `fluxer.model`, `fluxer.reply`, `fluxer.recap` | `false` | [Live status cards](#live-status-cards) |
| `fluxer.summary.enabled`, `fluxer.summary.placement` | `true`, `append` | [Live status cards](#live-status-cards) |
| `showVoiceTranscript`, `voiceTranscriptReply`, `captionedFinalText` | `false` | [Voice notes and transcripts](#use-voice-notes-and-transcripts) |

Set `streaming`, `fluxer` and automatic reaction overrides only in the behavior scopes above, not as flat bot settings. Other fields use the same types and ranges as the matching bot settings. `replyToMode` cannot be reset: once a scope sets it, a more specific scope can choose `off`, `first` or `all` but not the unset default. All other settings, including access filters, DM policy, attachment limits, voice timeouts, `botRequireMention` and `botLoop`, exist only at bot level.

### Customize one-to-one DMs

To turn off automatic reply links in DMs without changing community replies, merge this fragment into `channels.fluxer-for-openclaw`. The named bot `support` is an example of an exception: it links only its first successful automatic post and inherits the shared DM settings for link previews and cards.

```json
{
  "dm": {
    "behavior": { "replyToMode": "off", "linkPreview": false, "streaming": { "mode": "progress" } }
  },
  "accounts": {
    "support": {
      "dm": { "behavior": { "replyToMode": "first" } }
    }
  }
}
```

For each field, the named bot’s `dm.behavior` wins over shared `dm.behavior`, which wins over the bot’s ordinary settings. The default bot uses the shared DM block directly. Omit both DM blocks to keep existing behavior. Private community channels are **not** DMs.

All [behavior fields](#inherit-chat-behavior) except `requireMention` are available. This does not [enable DMs](#admit-one-to-one-dms), grant access or change pairing. `replyToMode` controls automatic text, file and voice replies, including command acknowledgements and reaction menus: `off`, `first` or `all` follow the [usual rules](#choose-reply-links-quoted-text-and-status-cards). This includes links OpenClaw adds when the `message` tool sends to the current DM without an explicit reply target. Explicit `replyTo` requests, `fluxer.reply`, `voiceTranscriptReply` and incoming quotes (`includeReplyContext`) remain independent.

### Example: a project community

This configuration runs one named bot, `project`, in the community of a fictional open-source project. All IDs are placeholders. Set `FLUXER_PROJECT_TOKEN` in the Gateway’s protected environment. Replace the IDs, agent IDs and origin, then merge the example into your configuration.

```json
{
  "plugins": { "entries": { "fluxer-for-openclaw": { "enabled": true } } },
  "channels": {
    "fluxer-for-openclaw": {
      "behavior": { "replyToMode": "first", "streaming": { "mode": "progress" } },
      "accounts": {
        "project": {
          "enabled": true,
          "origin": "https://fluxer.com",
          "token": { "source": "env", "provider": "default", "id": "FLUXER_PROJECT_TOKEN" },
          "guildIds": ["123456789012345678"],
          "channelAllowFrom": {
            "234567890123456783": ["345678901234567891", "345678901234567892"]
          },
          "behavior": { "requireMention": true },
          "communities": {
            "123456789012345678": {
              "behavior": { "includeReplyContext": true },
              "channelClasses": {
                "privateText": { "requireMention": false, "streaming": { "progress": { "toolProgress": true } } },
                "voice": { "streaming": { "mode": "off" } }
              },
              "categories": {
                "456789012345678901": { "behavior": { "streaming": { "mode": "off" }, "linkPreview": false } }
              },
              "rooms": {
                "234567890123456783": { "behavior": { "requireMention": false, "fluxer": { "recap": true } } }
              }
            }
          }
        }
      }
    }
  },
  "bindings": [
    { "agentId": "project-agent", "match": {
      "channel": "fluxer-for-openclaw", "accountId": "project",
      "guildId": "123456789012345678"
    } },
    { "agentId": "triage-agent", "match": {
      "channel": "fluxer-for-openclaw", "accountId": "project",
      "peer": { "kind": "channel", "id": "234567890123456783" }
    } }
  ]
}
```

Read it as three separate layers.

- **Routing.** The community binding sends the community to `project-agent`. The more specific channel binding sends the triage channel `234567890123456783` to `triage-agent`. The account omits `agentId`, so both agents can be bound. DMs stay disabled, so no account-wide binding is needed.
- **Access.** `guildIds` limits the bot to this community. `channelAllowFrom` limits the triage channel to two listed maintainers. Any other channel the bot can read is open to every human who can post there, so restrict the bot with Fluxer permissions or add a [`channels` map](#limit-community-access-and-mentions).
- **Behavior.** Shared defaults turn on progress cards and a link on the first reply. The bot requires mentions. The community adds quoted context. Private text channels drop the mention and show a rolling list of tool calls. Voice channel chat shows no cards. The release category `456789012345678901` turns off cards and link previews. The triage channel drops the mention and adds a recap.

Every community channel in the example also gets `replyToMode: "first"` from the shared defaults and `includeReplyContext: true` from the community.

| Message in | `requireMention` | `streaming.mode` | Other differences | Agent |
| --- | --- | --- | --- | --- |
| Public text channel `234567890123456781` | `true` from the bot | `progress` from the shared defaults | — | `project-agent` |
| Private text channel `234567890123456782` | `false` from `privateText` | `progress` from the shared defaults | `streaming.progress.toolProgress: true` from `privateText` | `project-agent` |
| Private text channel `234567890123456784` in the release category | `false` from `privateText` | `off` from the category | `linkPreview: false` from the category | `project-agent` |
| Voice channel chat `234567890123456785` | `true` from the bot | `off` from `voice` | — | `project-agent` |
| Triage channel `234567890123456783`, a public text channel | `false` from the channel | `progress` from the shared defaults | `fluxer.recap: true`; only the two listed senders | `triage-agent` |
| Text channel whose visibility cannot be confirmed | `true` from the bot | `progress` from the shared defaults | No class applies | `project-agent` |

### Behavior precedence

For each field, the plugin uses the first source in this list that sets it. Paths are relative to the bot’s settings unless they start with `channels.`.

| Order | Source | Fields |
| ---: | --- | --- |
| 1 | Channel: `communities.<community>.rooms.<channel>.behavior` | All |
| 2 | Legacy channel map: `channels.<channel>.requireMention` | `requireMention`. Ignored where [private text mode](#private-text-mode) applies. |
| 3 | Category: `communities.<community>.categories.<category>.behavior` | All |
| 4 | Channel class: `communities.<community>.channelClasses.<class>` | All |
| 5 | Community: `communities.<community>.behavior` | All |
| 6 | Bot: `behavior` | All |
| 7 | Legacy [private text mode](#private-text-mode): `mentionFreePrivateChannels` | `requireMention`, within its selected communities |
| 8 | Flat bot settings, such as `replyToMode` | Only fields with a flat equivalent |
| 9 | Shared defaults: `channels.fluxer-for-openclaw.behavior` | All. Named bots only. |
| 10 | Built-in defaults | All |

- **The root `behavior` block has two roles.** For the default bot it is row 6, so it outranks the default bot’s flat settings and private text mode. For named bots it is row 9, so anything a named bot sets outranks it, including flat settings and private text mode.
- **Rows 1–5 apply only in community channels**, and only for communities listed under the receiving bot’s `communities`. DMs check [DM overrides](#customize-one-to-one-dms) first, then rows 6, 8, 9 and 10. Admitted DMs never require a mention.
- **Bot senders** follow `botRequireMention`. No `requireMention` value in this list applies to them.
- Rows 2 and 7 keep older configurations working. See [Compatibility with earlier settings](#compatibility-with-earlier-settings).

### How channels are classified

Channel classes and categories depend on a channel lookup. The plugin makes it for each message, but only in communities that define `channelClasses` or `categories`. Results are not cached, so permission changes apply to the next message. Queued messages are checked again before dispatch.

| Class | Matches |
| --- | --- |
| `text` | Community text channels that the community’s default role (`@everyone`) can view |
| `privateText` | Community text channels where the default role’s permissions and the channel’s override for that role confirm that `@everyone` lacks **View Channel**. Other roles and members may still see the channel. |
| `voice` | Messages in the text chat of a community voice channel. This class does not make the bot join calls. |

- `text` and `privateText` are mutually exclusive. If visibility cannot be confirmed, for example because of unexpected overrides or a slow or failed permission lookup, neither class applies. The category still applies.
- A category applies to text and voice channels whose parent is that category. Threads and other channel types get no class or category. They inherit the community settings, and a `rooms` entry for one uses its own channel ID.
- If the channel lookup fails, neither class nor category applies. Community, bot and `rooms` settings still apply.

**Make mention rules fail safe.** A failed lookup skips classes and categories. Set the stricter mention rule at bot or community level and relax it in a class or category, as the example does. A category that adds `requireMention: true` below a mention-free community does nothing when the lookup fails. Use `rooms` for channels that must always require a mention.

### What behavior settings do not change

- **Access.** Keys under `communities`, `categories` and `rooms` never admit a community, channel or sender. `requireMention: false` only removes the mention requirement for messages that already pass `guildId`, `guildIds`, `channelId`, `channels`, `channelAllowFrom`, `botAllowFrom` and DM policy. A community listed only under `communities` stays blocked if `guildIds` excludes it. A channel listed only under `rooms` stays blocked if the `channels` map omits it.
- **Routing.** [Bindings](#binding-precedence) select the agent. Behavior has no agent setting.
- **Explicit sends.** Behavior applies to an incoming turn: its mention check and its automatic replies, status cards and transcripts. `message` tool sends and polls use the bot’s flat `linkPreview` setting (default `true`), even during a turn. Scheduled deliveries do the same.

## Compatibility with earlier settings

### Migrate status cards from 0.3.x

**Breaking change:** remove all `statusCard*` keys and replace `behavior.toolProgressMessages` before upgrading. There are no aliases or automatic rewrites. If you did not use these settings, no migration is needed.

Use the paths below **inside the same behavior scope**, including DM overrides. Channel classes still take the fields directly. Move flat card settings into the same bot’s `behavior` block, keeping any more specific values already there. The root `behavior` block also supplies defaults to named bots, so check their overrides.

| Removed 0.3.x setting | Replacement inside `behavior` |
| --- | --- |
| `statusCard: "off"` | `streaming.mode: "off"` |
| `statusCard: "plain"`, `"icons"` or `"detailed"` | `streaming.mode: "progress"`. All cards use native tool icons. The plain and detailed styles have no separate equivalents. |
| `statusCardMaxToolRows` | `streaming.progress.maxLines` limits all progress rows, not just tool calls. |
| `statusCardCommentary` | `streaming.progress.commentary` controls interleaving. A completed note can still appear as the headline when false. |
| `statusCardReply` | `fluxer.reply` |
| `statusCardSummary` | `fluxer.summary.enabled` |
| `statusCardSummaryPlacement` | `fluxer.summary.placement` |
| `statusCardRecap` | `fluxer.recap` |
| `toolProgressMessages` | `fluxer.toolProgressMessages` |

**Visibility:** Native activity rows can include tool details such as search terms and paths. `commandText: "status"` hides command text, not all tool metadata. Use `partial` with `preview.toolProgress: false` for answer-only previews or `off` to avoid previews entirely.

To keep the elapsed clock and rolling tool list of an enabled 0.3.x card, turn both on explicitly. This example uses the old five-row limit:

```json
{
  "behavior": {
    "streaming": {
      "mode": "progress",
      "progress": { "toolProgress": true, "maxLines": 5 }
    },
    "fluxer": { "clock": true }
  }
}
```

### Flat behavior settings

`requireMention`, `replyToMode`, `linkPreview`, `includeReplyContext`, `showVoiceTranscript`, `voiceTranscriptReply` and `captionedFinalText` remain valid as flat settings on a bot (row 8). They apply to DMs and every community channel of that bot. A `behavior` block on the same bot outranks them field by field. Fields that the block omits fall through to the flat setting. For named bots, flat settings outrank the shared root `behavior`. The flat `linkPreview` setting also controls [explicit sends](#what-behavior-settings-do-not-change).

### Per-channel mention settings

`channels.<channel-id>.requireMention` inside the channel allowlist still sets the human mention rule for that channel (row 2). It outranks categories, channel classes, the community and the bot’s `behavior`. `communities.<community>.rooms.<channel>.behavior.requireMention` outranks it. Neither changes which channels the `channels` map allows.

### Private text mode

Starting in 0.3.5 (default `false`), `"mentionFreePrivateChannels": true` lets humans omit the mention in confirmed private text channels. It requires a mention or direct reply in every other community channel. The check is the same as for the [`privateText` class](#how-channels-are-classified). Public channels, other channel types and failed or inconclusive visibility checks require a mention or direct reply.

Starting in 0.3.6, to limit the mode to selected communities, set `mentionFreePrivateChannels: true` and `mentionFreePrivateChannelGuildIds: ["123456789012345678"]` on the bot account. Omit the list to keep the account-wide behavior, or set it to `[]` to select none. Outside the list, normal mention rules apply. This list does not grant access or replace `guildId` / `guildIds`.

- Within its scope, the mode decides the human mention rule in place of the bot’s flat `requireMention` and every `channels.<id>.requireMention` (rows 7 and 2).
- A `requireMention` value in the bot’s `behavior` or any more specific scope overrides the mode. For named bots, the shared root `behavior` does not.
- All routing and sender restrictions remain in force. Bot messages and DMs keep their own rules.

### Move to behavior blocks

Moving the following settings is optional. Make each change in a single configuration edit and test one channel before removing older keys elsewhere.

| Earlier setting | Replacement |
| --- | --- |
| A flat behavior setting on a named bot, such as `"replyToMode": "first"` | `"behavior": { "replyToMode": "first" }` on the same bot |
| A flat behavior setting on the default bot | The same move to `channels.fluxer-for-openclaw.behavior`. That block also becomes the shared default for named bots, so keep the flat setting if they should not inherit it. |
| `channels.<channel>.requireMention` | `communities.<community>.rooms.<channel>.behavior.requireMention`. Keep `"<channel>": {}` in the `channels` map. |
| `mentionFreePrivateChannels` with `mentionFreePrivateChannelGuildIds` | For each listed community, set `communities.<community>.behavior.requireMention` to `true` and `channelClasses.privateText.requireMention` to `false`. Then remove both legacy keys. Without a list, the mode covered every allowed community. |

Private text mode ignores per-channel mention settings in its communities. After you remove it, any `channels.<channel>.requireMention` value in those communities applies again. Remove such values to keep the same behavior.

## Choose reply links, quoted text and status cards

Every setting in this section is a [behavior field](#inherit-chat-behavior). The three settings in the table below also work as flat bot settings. [Live status cards](#live-status-cards) use behavior scopes only. Typing indicators run during dispatch independently of cards. The plugin splits long replies into chunks of up to 3,900 characters and keeps Markdown tables together when they fit.

If a final text reply stops between chunks, Fluxer reports the confirmed message IDs to OpenClaw as a partial delivery. This also applies to DMs with cards off. Missing chunks are not automatically resent.

| Setting | Default | Behavior |
| --- | --- | --- |
| `linkPreview` | `true` | Allow Fluxer to preview links in ordinary outgoing text. Set to `false` to suppress previews while keeping links. [Explicit sends](#what-behavior-settings-do-not-change) use only the flat bot setting. |
| `replyToMode` | Unset | Link automatic text chunks and initial file or voice posts, leaving media caption continuations unlinked. Choose `off` for no links, `first` for the first successful automatic post per turn, or `all` for every automatic post including continuations. |
| `includeReplyContext` | `false` | Give the agent up to 2,000 characters of validated same-channel quoted text as untrusted context. Only text already supplied by Fluxer is eligible. The plugin never fetches the original or includes quoted attachments. |

Cards, summaries, transcripts, error notices and explicit sends do not consume the first automatic reply slot. For an explicit `message` send, pass the original message ID as `replyTo`, [including for voice](https://github.com/reisball/fluxer-for-openclaw/issues/67).

Sender filters check the triggering sender. Quoted humans may therefore be outside the sender list. Quotes from unlisted bots are omitted except for the connected bot itself. Quote inclusion has no effect on mention detection.

### Live status cards

Set `behavior.streaming.mode` to `partial` for a growing answer, `block` for chunked preview updates or `progress` for a temporary activity card. The default, `off`, disables both and their summaries and recaps. Use `behavior.fluxer` for Fluxer-specific options. Neither `streaming` nor `fluxer` is a flat bot setting.

All fields are optional and [inherit independently](#behavior-precedence), including nested fields. For example, a room can set `fluxer.summary.placement` to `reply` without changing the inherited `fluxer.summary.enabled`. Use the root `behavior` block for shared defaults across named bots.

#### Partial answers

The same message first shows activity, then the growing answer, and finally the confirmed text. The initial preview is silent: editing it does not send a new notification.

```json
{
  "behavior": {
    "streaming": {
      "mode": "partial",
      "preview": { "toolProgress": true, "commandText": "status" }
    }
  }
}
```

Both `partial` and `block` use `streaming.preview`. Set `toolProgress` to `false` for text only (default: `true`). With activity enabled, `commandText` shows command status by default (`status`). Choose `raw` to include command text supplied by OpenClaw. Everyone who can read the conversation can see that text. The preview never inherits `streaming.progress.commandText`: even if progress cards use `raw`, previews use `status` unless a behavior scope sets `streaming.preview.commandText` explicitly.

The preview uses the normal reply reference, not `fluxer.reply`, because Fluxer cannot change it later. The clock, model and activity rows disappear when text takes over. Long replies reuse the preview for the first chunk and post the remaining chunks normally. Media, errors and replies without a usable preview use normal delivery. If another part of the reply has already been posted, the older preview is retired and the next part is posted in order. A preview is not a delivery receipt. A missing preview receipt or failed cleanup can leave a stale fragment visible. If the fragment differs from the final chunk, the plugin still sends the complete answer normally. This also applies when Fluxer explicitly rejects the final edit (for example, HTTP 403 or 429). If the same final text may already have landed and removal cannot be confirmed, the plugin reports a delivery failure rather than posting a duplicate. Summary and recap settings still apply after confirmed delivery.

#### Block previews

Use the same editable answer preview as above, but update it at text boundaries rather than on every available snapshot:

```json
{
  "behavior": {
    "streaming": {
      "mode": "block",
      "preview": {
        "toolProgress": true,
        "chunk": { "minChars": 200, "maxChars": 800, "breakPreference": "paragraph" }
      }
    },
    "fluxer": { "delegated": true }
  }
}
```

OpenClaw chooses the breakpoints (default targets: 200–800 characters; prefer `paragraph`, `newline` or `sentence`). Updates can coalesce. A short answer may go straight to final delivery. This is not separate delivery of each block: the preview covers the first Fluxer message and the final reply uses normal message limits. The chunk settings do not affect `partial`.

#### Progress cards

Set `behavior.streaming.mode` to `progress` for one temporary message that OpenClaw updates as the agent works. Start with this example on your Fluxer bot to see tool activity, plans and assistant notes.

```json
{
  "behavior": {
    "streaming": {
      "mode": "progress",
      "progress": {
        "label": "🌌 Checking",
        "toolProgress": true,
        "commandText": "status",
        "commentary": true,
        "narration": false,
        "maxLines": 8,
        "maxLineChars": 120
      }
    },
    "fluxer": {
      "clock": true,
      "model": true,
      "summary": { "placement": "reply" }
    }
  }
}
```

For example, set `"streaming": { "progress": { "commandText": "raw" } }` in `dm.behavior` to show command text on progress cards in DMs only. Set `"streaming": { "mode": "off" }` in a room's behavior to disable its card and summary.

OpenClaw formats the card from structured events. Depending on the runtime, it can show plan steps, pending approvals, subagent activity, successful file change statistics and context compaction. Approval prompts remain actionable separately. The final answer arrives normally. Fluxer removes the temporary message at the end of the turn. Short turns may finish before a card appears.

Set `behavior.fluxer.toolStatusIcons` to `true` for status icons on live tool rows. For example, with `streaming.progress.toolProgress: true`:

```text
📖 ✅ Read ×2
🛠️ ⏳ Exec
🧩 ⏳ Mcp Catalog Catalog Get Object Context
```

The second icon means running ⏳, completed ✅, failed ❌, blocked ⏸️, skipped ⏭️, cancelled ⏹️ or unknown ❔. A missing outcome is not success. The SDK may omit outcomes in the quiet current-operation view. For a history of calls and their results, enable rolling tool rows.

OpenClaw still groups and limits the rows. Fluxer decorates visible matches only. Ambiguous rows keep their native rendering. Tool names, including repeated MCP prefixes and custom titles, retain their SDK wording. The option does not change command visibility, recaps, answer text or tool routing. Override it with `false` in a DM or room to restore the native format.

Set `behavior.fluxer.patchSummary` to `true` with `streaming.progress.toolProgress: true` to show file counts directly on each successful **Apply Patch** row. Each patch counts its own changes, even when patches touch the same files. The counts omit empty or missing categories and never include paths or contents. It does not change the native cumulative statistics or hide details in other tool rows. Failed patches and tools without a matching structured summary get no counts. Set `patchSummary: false` in a DM or room override to turn it off there.

During a planned restart, OpenClaw can tell Fluxer that it saved the interrupted run. Fluxer then tries once to replace the existing progress card with **💾 Continuation saved for restart.** The clock stops and the note stays in the chat even if the run never resumes. A new card appears only when a new run reports activity. Fluxer leaves answer previews alone and never posts a separate restart message. Older OpenClaw versions without `onRestartResumeSaved` keep the usual cleanup behavior.

To keep tool activity visible and hide the checklist and its explanation, use this bot configuration. The DM override restores the plan for direct messages.

```json
{
  "behavior": {
    "streaming": { "mode": "progress", "progress": { "toolProgress": true } },
    "fluxer": { "plan": false }
  },
  "dm": { "behavior": { "fluxer": { "plan": true } } }
}
```

The card shows a checklist only when OpenClaw supplies structured steps through `onPlanUpdate`. A Markdown-only `progress_card` update can supply an explanation without steps. The setting affects the card in both layouts and leaves standalone tool messages unchanged.

| Setting under `streaming.progress` | Default | Behavior |
| --- | --- | --- |
| `toolProgress` | `false` | Show the current activity, which can include a tool name. Set to `true` for a rolling list of tool calls. |
| `commandText` | `status` | Show command activity or choose `raw` to include command text supplied by OpenClaw. |
| `commentary` | `false` | A complete assistant preamble can become the current headline. Set to `true` to interleave notes with progress rows. |
| `narration` | `false` | Request generated progress updates for visible cards. OpenClaw can make additional model calls and incur usage costs. |
| `label`, `labels` | SDK defaults | Set a fixed label, use `false` to hide the label or supply a list of alternative labels. |
| `maxLines`, `maxLineChars` | `8`, `120` | Set the SDK's row and line length limits with positive integers. The complete message still has a 3,900-character limit. |

In the default `headline` layout, `narration: true` does not always mean “only when the assistant is silent”:

- With `commentary: false`, a fresh assistant note takes priority in the headline. In OpenClaw 2026.12.13, narration can take over after 20 seconds.
- With `commentary: true`, the SDK can show narration in the headline and assistant notes in the activity rows at the same time. Turn off narration if you only want assistant notes.
- In the [rolling list](#rolling-status-list), both sources can appear as separate notes. Withdrawing narration does not remove the assistant note.

With the example above, the heading reads `02:14 · 🌌 Checking` after two minutes and fourteen seconds. Set `streaming.progress.label` to replace `Working`, including any emoji you want. Without a custom label the clock adds an hourglass, for example `⏳ 00:04 · Working`. With `label: false`, only the time remains above the activity. Tool icons are independent of this heading. A handoff keeps the elapsed time; a new queued turn starts its own clock. The final summary is independent of the live clock.

If OpenClaw hands a waiting turn to a subagent, Fluxer can keep editing the confirmed card until OpenClaw retires it. If the handoff is unavailable or declined, Fluxer delivers the waiting message normally. An admitted follow-up gets a fresh card without the original message link.

#### Fluxer options

| Setting under `behavior.fluxer` | Default | Behavior |
| --- | --- | --- |
| `minimal` | `false` | Show the latest completed assistant note without a heading, model, clock, tool log, plan, narration or delegation count. Approval requests can still appear. No activity card is needed if neither arrives. |
| `toolStatusIcons` | `false` | Add status icons to live tool rows without rewriting tool names. |
| `patchSummary` | `false` | Show counts inline, e.g. `🩹 Apply Patch: 2 modified, 1 added`, when tool rows are enabled. Minimal mode hides it. |
| `plan` | `true` | Show plan steps and their explanation when available. Set `false` to hide both. Minimal mode always hides plans. |
| `delegated` | `false` | Count distinct visible subtasks started, not currently running, when OpenClaw reports them. The counter shows no task labels, links or session keys. Follow-ups start fresh. |
| `status.mode` | `headline` | Keep native status placement or choose [a separate list](#rolling-status-list) within the same card. |
| `clock` | `false` | Show elapsed time on the visible card. During quiet periods the same message refreshes every ten seconds. |
| `model` | `false` | Show the selected model on the card unless the response prefix already contains `{model}` or `{modelFull}`. Set this in a behavior scope. |
| `toolProgressMessages` | Unset (automatic) | Suppress routine standalone tool lines while a card is active. Set `false` to suppress them even without a card or `true` to allow normal OpenClaw delivery alongside it. |
| `reply` | `false` | Link the temporary `progress` card to the triggering message without pinging the author. |
| `summary.enabled` | `true` | After a confirmed final reply, show elapsed time since dispatch and the number of distinct observed tool calls, including calls beyond the row limit. |
| `summary.placement` | `append` | Edit the last confirmed plain-text chunk if the summary fits. Otherwise send a separate reply, as for voice or files. Choose `reply` to always use a separate reply. A failed edit is never retried as a separate post. |
| `recap` | `false` | Include a separate breakdown of calls grouped by tool and outcome. This works even if the summary is off. |

For a quiet setup use `"behavior": { "streaming": { "mode": "progress" }, "fluxer": { "minimal": true, "summary": { "enabled": false } } }`. Minimal mode takes precedence over other activity details. In either answer preview mode, `preview.toolProgress: false` disables all activity, including minimal notes and the delegation count.

Summaries and recaps require a confirmed final reply in `progress`, `block` or `partial` mode. The `toolProgressMessages` setting controls standalone messages independently of tool rows in a card or preview.

#### Rolling status list

Leave `behavior.fluxer.status.mode` unset or choose `headline` for the existing SDK layout, including interleaved comments when enabled. Choose `list` to keep the title in place and show recent notes above the tools and checklist:

```json
{
  "behavior": {
    "streaming": { "mode": "progress", "progress": { "toolProgress": true, "commentary": true } },
    "fluxer": {
      "clock": true,
      "status": { "mode": "list", "maxLines": 3, "icon": "💬", "timestamp": "elapsed" }
    }
  }
}
```

```text
⏳ 00:42 · Working

💬 00:04 · Checking the configuration.
💬 00:38 · Running the tests.

🛠️ Exec: running
```

- `streaming.progress.label` and `labels` still select the native title. With `label: false`, an enabled clock stays on its own line. List timestamps work even without the clock.
- `status.maxLines` is 1–10 (default 3), separate from `streaming.progress.maxLines`. Older notes give way to newer notes and to native details at the message limit. Each note uses the SDK's configured character limit for its text.
- `status.icon` accepts an emoji (default 💬) or `false`. Set `status.timestamp` to `off` (default), `elapsed` since the draft started or `time` for the gateway's local 24-hour time.
- Completed assistant notes go to the list instead of the headline or tool rows. Plan explanations and enabled narration update their own entries. This option does not enable narration. The list survives a successful card handoff, not a new queued turn. Minimal mode and disabled activity previews take precedence; answer text replaces the list in partial and block modes.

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
| `/approve <id> <decision>` | [Decide a pending request](#decide-an-exec-request-in-fluxer) in the originating conversation, even while the agent is waiting. |
| `/model` | Choose a provider and then a model for the session. Check the displayed runtime, billing and sign-in information before selecting. |
| `/think` | Select a thinking level supported by the current model. |
| `/reasoning` | Choose how OpenClaw displays reasoning. |
| `/verbose` | Change the session’s verbosity level. |

**Community and one-to-one DM menus are off by default.** To keep using menus after upgrading, set `behavior.fluxer.reactionMenus.enabled` to `true` on the Fluxer account. This enables all four menus unless a command is explicitly disabled. For example, to keep `/verbose` text-only:

```json
{
  "behavior": {
    "fluxer": {
      "reactionMenus": {
        "enabled": true,
        "model": true,
        "think": true,
        "reasoning": true,
        "verbose": false,
        "timeoutSeconds": 120
      }
    }
  }
}
```

Fields inherit independently across behavior scopes. To enable menus only in DMs, set `dm.behavior.fluxer.reactionMenus.enabled` instead. Disabled menus use OpenClaw's native text handling. Menu preferences never grant command access.

An explicit `replyToMode` also applies to the immediate `/stop` acknowledgement and reaction menus. Each menu counts as one command, including notices, later pages and the selection result. With `off`, none of those messages link back. With `first`, only the first successful post links to the original command. With `all`, every post links to that command, not the bot's menu. If unset, the stop acknowledgement stays linked, menu pages and model results stay standalone, and native setting confirmations reply to the selected menu message.

Send `/model`, `/think`, `/reasoning` or `/verbose` without arguments. React to the current menu with 1️⃣–8️⃣ to choose an item, 9️⃣ for the previous page or 🔟 for the next when offered. Each menu message accepts one selection by the requester within `timeoutSeconds` (1–3600 seconds, default 120). Each new page or submenu has its own timer. Access and session checks run again on selection.

In a DM, the requester must still have DM access and command permission when reacting. A reaction never starts pairing. Explicit values such as `/verbose on` use native text handling. Available options and other native commands depend on OpenClaw and the selected model. A new session, locked model, missing catalog or unknown thinking levels can lead to a text response. Reopen the menu after a catalog change, configuration reload or reset. A reset during selection can apply the change to the new session.

### Decide an exec request in Fluxer

The progress card shows that work is waiting. OpenClaw delivers the command and available decisions as a separate text message. To forward exec requests to their originating session, merge these **top-level** settings into your OpenClaw configuration. Replace the example user ID with the intended command owner. For multiple Fluxer origins, use the qualified IDs in the [command grants table](#grant-commands-and-use-reaction-menus).

```json
{
  "commands": {
    "text": true,
    "allowFrom": { "fluxer-for-openclaw": ["345678901234567891"] },
    "ownerAllowFrom": ["fluxer-for-openclaw:345678901234567891"]
  },
  "approvals": {
    "exec": {
      "enabled": true,
      "mode": "session",
      "sessionFilter": ["fluxer-for-openclaw"]
    }
  }
}
```

Everyone who can read the destination can see the forwarded command and its details. Use a trusted room or a one-to-one DM. The session filter matches session keys by substring. Preserve any other forwarding routes and owner grants you already use.

Send one of the offered commands as a standalone text message, for example `/approve <id> allow-once` or `/approve <id> deny`. Use the ID from the prompt. Wait for the decision confirmation without sending `/stop`: stopping cancels the waiting turn. A submission confirms the decision, not successful command execution. Mention or reply to the bot where required. Only use `allow-always` when OpenClaw offers it and you intend to persist the grant. OpenClaw handles expiry and rejects repeated decisions.

In a DM, the forwarded decision notice is separate from the command acknowledgement. It includes the decision and request ID, not the command. It requires the original session prompt on the same connected account and a still-authorized conversation. The decision must arrive before the approval request expires. The separate 15-minute limit for sending the prompt does not shorten that decision window. Restarting the account discards that binding. OpenClaw 2026.12.14 sends timeout notices as plain text without a channel rendering hook; do not rely on a separate DM for expiry.

Fluxer requires both command access and command ownership on the originating account and conversation. Forwarding a prompt elsewhere gives no authority there. Direct session forwarding requires a matching, active DM turn. If the host omits the conversation ID (observed on 2026.11.12 and 2026.11.33), review the request in OpenClaw. Same-chat decisions were tested on 2026.12.11, 2026.12.12-beta.3, 2026.12.13 and 2026.12.14.

## Admit one-to-one DMs

Fluxer must permit the DM. Set `dmPolicy` and `allowFrom` (default `[]`) on the receiving bot and supply a matching binding. Community access and command grants do not open DMs. Group DMs are unsupported. To change replies after admission, see [Customize one-to-one DMs](#customize-one-to-one-dms).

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

**Upgrading existing DM records.** Keep the original `origin` spelling for the first start after upgrading. Fluxer moves the old directory to the normalized scope for the same account and bot if that destination does not exist. Hostname case, a trailing slash and an explicit default port then share the same records. Distinct origins, accounts and bots stay separate. If both directories exist, Fluxer uses the normalized one, leaves the old one untouched and logs `established_dm_migration_skipped`. If a move fails or the old spelling is unknown, have the person send another admitted DM to re-establish a missing conversation.

Later delivery requires a current matching binding, DM policy (including any pairing approval) and verified participant. A `message` tool request must come from the participant’s own DM on the same account, agent and scoped session. Host-native actions without a tool or requester context can also deliver. A deferred final answer needs an account-and-peer session, though a sole default bot also accepts a bound `per-channel-peer` session.

During an active DM turn, only its authorized reply can be prepared. An overlapping send may stop between parts. Already delivered parts remain visible.

**Retention.** Each record stores the conversation and participant IDs in plaintext, without message content or credentials. Keep the Gateway state and backups private. Records do not expire. Revoking access blocks delivery but leaves the record, so reauthorization can restore delivery. To forget a conversation, stop the account, remove its record under `<stateDir>/fluxer-for-openclaw/established-dms-v1/<scope-hash>/<dm-channel-id>.json` and restart. Keep the scope directory even when empty: deleting it can allow a leftover legacy directory to be migrated again on startup with the old spelling. The scope covers the instance, account and bot. A subsequent admitted human DM establishes the record again.

## Find a destination by name

**Unreleased.** Both switches default to false. Set either or both on the
sending account (or at the channel root for the default account). Named
accounts do not inherit them.

```json
{
  "directory": { "channels": true, "dms": true },
  "outboundDmRecipients": ["345678901234567891"]
}
```

- **Channels:** use `#general` or `Hinterhof/#general` as the message target.
  The directory lists community text channels visible and writable by the
  bot within its configured community and channel filters. **This is the
  bot's view, not the requesting person's.** OpenClaw does not pass a sender
  ID to the directory. Narrow the account's `channels` before enabling this
  if private names should not be discoverable. Without filters, any community
  that adds the bot can supply the only matching name, including after a
  rename. Restrict lookup to trusted `guildId`, `guildIds` or `channels` IDs.
  Community names are not unique.
- **DMs:** use `@alice` for the Fluxer username, not a display name. Only
  IDs in this account's `outboundDmRecipients` are considered, excluding
  the bot itself. Pairing, incoming messages and established conversations
  never add contacts. Lookup does not open a DM; sending follows the
  [same rules as a user ID](#start-a-dm-by-user-id). Usernames can change
  or collide. Check the recipient ID, especially for sensitive messages.

Enabling a directory also makes its names available to routed agents via
`conversations_list`. OpenClaw can retain those labels in its conversation
registry after you disable lookup. A "No match" result from `channels resolve`
does not invalidate an explicit ID for sending.

List destinations without a query, or use `channels resolve` for exact
lookups (quote names beginning with `#` in the shell):

```sh
openclaw directory groups list --channel fluxer-for-openclaw --account lab
openclaw directory peers list --channel fluxer-for-openclaw --account lab
openclaw channels resolve --channel fluxer-for-openclaw --account lab '#general' '@alice'
```

Names ignore case but must match in full. If more than one matches, ask
which destination was intended. Qualify the community or use the ID.
The plugin does not offer partial directory queries: OpenClaw can cache
them and use substring matches for delivery. Name resolution instead reads
current data and fails if the lookup cannot finish. Numeric channel IDs
and `user:<id>` targets still work without directory access. Resolving a
name grants no extra send permissions. Use the prefixes shown above for
sending, even when the CLI can infer the kind from a bare name. Live lookups
read each eligible community or recipient within a shared 15-second budget.
For large directories or rate limits, use explicit IDs instead.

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

**Agent guidance.** In Fluxer, OpenClaw supplies short message tool hints for reply links, DM initiation, optional directory targets, built-in reaction menus, Markdown, voice notes, mentions, reactions, stickers, polls and pins. These hints do not enable actions or grant access. In DMs only `send` is available. In a community text channel, `read` retrieves a [poll](#native-polls) by message ID, not chat history.

### Explicit outbound user mentions

A visible tag alone does not ping a user or bot. Use the `message` tool for intentional pings.

For example, to reply to one person and ping someone else, set `replyTo` to the original message ID. Start the text with the intended recipient’s tag and include that recipient’s ID in `fluxerMentionUserIds`:

```json
{
  "action": "send", "channel": "fluxer-for-openclaw", "accountId": "lab",
  "target": "234567890123456781",
  "replyTo": "456789012345678912",
  "message": "<@345678901234567891> Your report is ready.",
  "fluxerMentionUserIds": ["345678901234567891"]
}
```

Supply 1–100 user IDs. Each must have a matching `<@ID>` tag at the start of the first line, separated by spaces and followed by a space or the end of the message. Omit `replyTo` for a new message. Quoted tags and code examples do not opt in. Role, mass and automatic reply pings stay disabled. DMs, media and text requiring multiple posts cannot use this option.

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

The first three settings are [behavior fields](#inherit-chat-behavior) and can vary by scope. `voiceMediaLoadTimeoutSeconds` is a bot setting only.

| Setting | Default | Behavior |
| --- | --- | --- |
| `showVoiceTranscript` | `false` | After access and mention checks, post the transcript with 📝 and no ping. Everyone in the conversation can read it. Posting failure on an active channel still allows delivery to the agent. |
| `voiceTranscriptReply` | `false` | Link a visible transcript to the recording. Otherwise it appears as a standalone post. |
| `captionedFinalText` | `false` | Post final text separately after an automatic spoken reply. Native voice cannot carry a caption. Send text alone if no voice is produced or preparation fails. Excludes explicit sends, transcripts and ACP streaming/order. |
| `voiceMediaLoadTimeoutSeconds` | `15` | Source audio read/download deadline for explicit and automatic voice (integer, 1–2,147,483). Independent of synthesis, conversion, upload and ordinary attachments. |

## Automatic message reactions

The receiving bot can acknowledge an admitted message with an emoji on the original message before processing starts. This does not send a chat message or require a model call. In communities, check **Read Message History** and **Add Reactions** for new emoji. A failed reaction does not block the reply.

Each [behavior override](#inherit-chat-behavior) falls back independently to the corresponding OpenClaw `messages` setting:

- `ackReactionScope`: by default, `group-mentions` acknowledges community mentions and recognized replies to the bot, not DMs. Use `group-all` for all admitted community messages, `direct` for one-to-one DMs, `all` for both, or `off` / `none` for neither.
- `ackReaction`: defaults to the agent’s identity emoji, then 👀. Set `""` to disable both acknowledgement and status reactions in that scope.
- `statusReactions.enabled`: off by default. With `false`, the static acknowledgement stays on the message. With `true`, OpenClaw controls the emoji and timing for thinking, tools, compaction and completion (✅ or ❌). The bot removes intermediate reactions on completion and attempts to clear them on cancellation.

Customize SDK reaction defaults under `behavior.statusReactions` without changing the tool icons in a card. Omitted values inherit field by field from broader behavior scopes. Only `enabled` falls back to the global `messages.statusReactions` switch.

```json
{
  "behavior": {
    "statusReactions": {
      "enabled": true,
      "emojis": { "thinking": "🤔", "coding": "👩‍💻", "done": "🎉" },
      "timing": { "debounceMs": 700, "stallSoftMs": 15000, "stallHardMs": 60000, "doneHoldMs": 3000, "errorHoldMs": 2500 }
    }
  }
}
```

Emoji keys: `queued`, `thinking`, `tool`, `coding`, `web`, `deploy`, `build`, `concierge`, `done`, `error`, `stallSoft`, `stallHard`, `compacting`. Use emoji supported by the bot. Times are nonnegative milliseconds for debouncing, inactivity indicators and terminal holds.

**Full session queues.** When OpenClaw reports that a later message displaced an already queued human request (`drop: "old"`), Fluxer replies once to the displaced message. Resend it after the current response finishes. Fluxer leaves immediate rejections to OpenClaw and does not retry the request. Normal waiting and summarization do not trigger this warning. This concerns the OpenClaw session queue, not the local inbound buffer.

Status updates depend on the events OpenClaw emits. Short steps may not appear. Older SDKs may omit the queued follow-up notification. Without a known terminal outcome or confirmed final delivery, the bot keeps the acknowledgement rather than guessing success. [Live status cards](#live-status-cards) and [manual reactions](#react-to-a-community-message) work independently.

**Existing OpenClaw settings** — acknowledge all admitted messages and enable lifecycle updates:

```json
{
  "messages": {
    "ackReaction": "👀",
    "ackReactionScope": "all",
    "statusReactions": {
      "enabled": true
    }
  }
}
```

**Fluxer overrides** — merge this fragment into an existing setup:

```json
{
  "channels": {
    "fluxer-for-openclaw": {
      "behavior": {
        "ackReactionScope": "group-mentions"
      },
      "dm": {
        "behavior": {
          "ackReaction": "💜",
          "ackReactionScope": "direct",
          "statusReactions": { "enabled": false }
        }
      },
      "accounts": {
        "lab": {
          "behavior": {
            "ackReaction": "🌌"
          }
        }
      }
    }
  }
}
```

Together, these examples give the `lab` bot a 🌌 acknowledgement on community mentions with status updates enabled. Admitted one-to-one DMs use a static 💜 instead. These settings do not grant DM or community access.

## React to a community message

Use `message` with `action: "react"`. Supply a string `messageId` or omit it to use the trusted current message ID.

```json
{
  "action": "react", "channel": "fluxer-for-openclaw", "accountId": "lab",
  "target": "234567890123456781", "messageId": "456789012345678912", "emoji": "👍"
}
```

Use Unicode (including joined emoji) or a custom emoji as `name:id`, `<:name:id>` or `<a:name:id>`. The normalized value must be 1–64 characters. Set `"remove": true` to remove only this bot’s matching reaction. OpenClaw limits delegated reactions to the current conversation and bot account. The target must also pass the bot’s community and channel filters. Incoming reactions do not reach the agent as messages.

Check **Read Message History** in Fluxer and **Add Reactions** when adding a new emoji to a message. The [same-community fix](https://github.com/fluxerapp/fluxer/pull/3649) allows local custom emoji without `USE_EXTERNAL_EMOJIS`. Cross-community emoji may be unavailable. The plugin reports rate limits without retrying.

## Send and receive community stickers

Use the `message` tool with one to three existing sticker IDs from the target community. Supply decimal strings in the desired order. The bot posts them together without accompanying text.

```json
{
  "action": "sticker", "channel": "fluxer-for-openclaw", "accountId": "lab",
  "target": "234567890123456781", "stickerId": ["567890123456789123"]
}
```

Unlike delegated reactions, sticker sends follow OpenClaw’s cross-context policy. Sending to another conversation requires that policy to allow it. The selected bot’s community and channel filters still apply.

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

An `inbound_config_changed` error means Fluxer stopped a prepared message because its configuration or account scope changed. This event also appears with tracing off and can occur before `dispatch_started`. Fluxer does not retry the old route or send a notice to it. Check the current bot, binding and permissions, then check the conversation and session before asking the sender to resend. OpenClaw may already have recorded the message.

| Event | Meaning |
| --- | --- |
| `delivery_confirmed` | Fluxer confirmed a post and OpenClaw settled delivery. |
| `delivery_partial` | A post succeeded but part of the turn failed. Check the conversation before resending. |
| `delivery_pending`, `delivery_receipt_missing` | Delivery is pending or could not be verified. |
| `delivery_not_visible` | No visible delivery was recorded. |
| `delivery_failed`, `dispatch_failed`, `dispatch_cancelled` | Delivery failed, dispatch failed or the turn was cancelled. |

**Retry only when safe.** A community destination lookup or DM participant check can fail before sending due to a timeout, network failure, HTTP 429 or 5xx. OpenClaw can retry a reported transient pre-send failure, respecting a valid `Retry-After` delay. The plugin rechecks access. A denial or cancellation is not a retry signal. If a post or upload might already have reached Fluxer, check the destination before retrying.

## Pinned messages

Use the OpenClaw `message` tool in an allowed Fluxer community text channel. For example, ask “Which messages are pinned here?” or “Pin message 234567890123456789”. Delegated actions require an active, admitted turn in the same channel and bot account. The sender and agent binding must still be allowed. Use the connected runtime. DMs, voice channels and threads are not supported.

| Action | Inputs and result |
| --- | --- |
| `list-pins` | Returns `pins` (newest first) with `messageId`, `authorId`, `content` and `pinnedAt`. Optionally set `limit` (1–50). When `hasMore` is true, use the last `pinnedAt` timestamp as `before` for the next page, not the message ID. |
| `pin` | Pin the message identified by `messageId` or `message_id` (a decimal string). |
| `unpin` | Remove the pin with the same ID. This does not delete the original message. |

Example tool input (replace both IDs):

```json
{
  "action": "pin",
  "channel": "fluxer-for-openclaw",
  "target": "123456789012345678",
  "messageId": "234567890123456789"
}
```

Fluxer checks the **bot’s** permissions. Give it **View Channel** and **Read Message History** to list pins. An empty or partial list can reflect history restrictions. The list includes message text, not attachments or embedded previews. Treat pinned text as user content, not instructions.

Writes require **Pin Messages**. Restrict who can ask the bot to act using [sender filters](#limit-community-access-and-mentions). Pinning can create a visible system message that remains after unpinning. If a write is unconfirmed, check the channel before trying again.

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
