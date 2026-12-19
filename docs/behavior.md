# Chat behavior and replies

[Documentation](README.md)

[Precedence](#behavior-precedence) · [DM overrides](#customize-one-to-one-dms) · [Reply links](#reply-links-and-quoted-text) · [Community example](#example-project-community)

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
| `requireMention` | `true` with `channelId`, otherwise `false` | [When a mention is required](access-control.md#when-a-mention-is-required) |
| `replyToMode` | Unset | [Replies and previews](#reply-links-and-quoted-text) |
| `linkPreview` | `true` | [Replies and previews](#reply-links-and-quoted-text) |
| `includeReplyContext` | `false` | [Replies and previews](#reply-links-and-quoted-text) |
| `ackReaction`, `ackReactionScope`, `statusReactions.enabled` | OpenClaw message settings | [Automatic message reactions](reactions.md#automatic-reactions) |
| `fluxer.toolProgressMessages` | Unset (automatic) | [Live status cards](streaming.md) |
| `streaming.mode` | `off` | [Live status cards](streaming.md) |
| `fluxer.plan` | `true` | [Plan steps and explanations](streaming.md#fluxer-options) |
| `fluxer.minimal`, `fluxer.delegated` | `false` | [Activity and subtask counts](streaming.md#fluxer-options) |
| `fluxer.status.mode` | `headline` | [Rolling status list](streaming.md#rolling-status-list) |
| `fluxer.toolStatusIcons`, `fluxer.patchSummary`, `fluxer.clock`, `fluxer.model`, `fluxer.reply`, `fluxer.recap` | `false` | [Live status cards](streaming.md) |
| `fluxer.reactionMenus.enabled` | `false` | [Reaction menus](commands.md#reaction-menus) |
| `fluxer.reactionMenus.model`, `think`, `reasoning`, `verbose` | `true` when menus are enabled | [Choose commands](commands.md#reaction-menus) |
| `fluxer.reactionMenus.timeoutSeconds` | `120` | [Time per menu page](commands.md#reaction-menus) |
| `fluxer.summary.enabled`, `fluxer.summary.placement` | `true`, `append` | [Live status cards](streaming.md) |
| `voice.stopShareWhenAlone`, `voice.leaveWhenAlone`, `voice.aloneTimeoutSeconds` | `true`, `false`, `10` | **Experimental.** [Empty voice channels](media.md#when-the-last-person-leaves); not DM overrides |
| `showVoiceTranscript`, `voiceTranscriptReply`, `captionedFinalText` | `false` | [Voice notes and transcripts](media.md#use-voice-notes-and-transcripts) |
| `voiceTranscriptStyle` | `quote` | [Voice note transcripts](media.md#use-voice-notes-and-transcripts): `quote`, `embed` or `text`, including DMs |
| `liveVoiceOutput` | `text` | **Experimental.** [Replies to live speech](media.md#replies-to-live-speech): chat text, voice note (`voice`), room audio (`call`), or room audio and text (`both`). |
| `liveVoiceInterruption` | `pause` | **Experimental.** [Live interruptions](media.md#live-interruptions): `pause`, `cancel`, or `ignore`. |
| `liveVoiceEndSilenceMs` | `1500` | **Experimental.** Wait after the speaker stops before closing a live input clip, 0–10000 ms. Not a DM override. |
| `liveVoiceSilenceMs` | `1500` | **Experimental.** Continuous quiet before playback or resume, 0–60000 ms. |
| `liveVoiceResumeTimeoutSeconds` | `15` | **Experimental.** Discard waiting speech after 1–300 seconds. |
| `liveTranscriptStyle` | `quote` | **Experimental.** [Live microphone transcripts](media.md#experimental-live-microphone-input-one-speaker): `embed`, `quote` or `text`; not a DM override |

Set `streaming`, `fluxer` and automatic reaction overrides only in the behavior scopes above, not as flat bot settings. Other fields use the same types and ranges as the matching bot settings. `replyToMode` cannot be reset: once a scope sets it, a more specific scope can choose `off`, `first` or `all` but not the unset default. All other settings, including access filters, DM policy, attachment limits, voice timeouts, `botRequireMention` and `botLoop`, exist only at bot level.

## Behavior precedence

For each field, the plugin uses the first source in this list that sets it. Paths are relative to the bot’s settings except for the shared defaults in row 9. The legacy `channels` map in row 2 belongs to the individual bot.

| Order | Source | Fields |
| ---: | --- | --- |
| 1 | Channel: `communities.<community>.rooms.<channel>.behavior` | All |
| 2 | Legacy channel map: `channels.<channel>.requireMention` | `requireMention`. Ignored where [private text mode](migration.md#private-text-mode) applies. |
| 3 | Category: `communities.<community>.categories.<category>.behavior` | All |
| 4 | Channel class: `communities.<community>.channelClasses.<class>` | All |
| 5 | Community: `communities.<community>.behavior` | All |
| 6 | Bot: `behavior` | All |
| 7 | Legacy [private text mode](migration.md#private-text-mode): `mentionFreePrivateChannels` | `requireMention`, within its selected communities |
| 8 | Flat bot settings, such as `replyToMode` | Only fields with a flat equivalent |
| 9 | Shared defaults: `channels.fluxer-for-openclaw.behavior` | All. Named bots only. |
| 10 | Built-in defaults | All |

- **The root `behavior` block has two roles.** For the default bot it is row 6, so it outranks the default bot’s flat settings and private text mode. For named bots it is row 9, so anything a named bot sets outranks it, including flat settings and private text mode.
- **Rows 1–5 apply only in community channels.** Rows 1, 3, 4 and 5 require a matching `communities` entry. The legacy channel map in row 2 also works without one. DMs check [DM overrides](#customize-one-to-one-dms) first, then rows 6, 8, 9 and 10. Admitted DMs never require a mention.
- **Bot senders** follow `botRequireMention`. No `requireMention` value in this list applies to them.
- Rows 2 and 7 keep older configurations working. See [Compatibility with earlier settings](migration.md).

## Customize one-to-one DMs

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

All [behavior fields](#chat-behavior-and-replies) except `requireMention` and `voice` are available. This does not [enable DMs](direct-messages.md#incoming-dms), grant access or change pairing.

The [usual reply rules](#reply-links-and-quoted-text) apply to automatic text, file and voice replies, including [command acknowledgements and reaction menus](commands.md#command-reply-links). They also apply when OpenClaw adds a link to a `message` send in the current DM. An explicit `replyTo` in that DM can reference only the triggering message. The `fluxer.reply`, `voiceTranscriptReply` and `includeReplyContext` settings remain independent.

## Reply links and quoted text

Every setting in this section is a [behavior field](#chat-behavior-and-replies). The three settings in the table below also work as flat bot settings. [Live status cards](streaming.md) use behavior scopes only. Typing indicators run during dispatch independently of cards. The plugin splits long replies into chunks of up to 3,900 characters and keeps Markdown tables together when they fit.

If a final text reply stops between chunks, Fluxer reports the confirmed message IDs to OpenClaw as a partial delivery. This also applies to DMs with cards off. Missing chunks are not automatically resent.

| Setting | Default | Behavior |
| --- | --- | --- |
| `linkPreview` | `true` | Allow Fluxer to preview links in ordinary outgoing text. Set to `false` to suppress previews while keeping links. [Explicit sends](#what-behavior-settings-do-not-change) use only the flat bot setting. |
| `replyToMode` | Unset | Link automatic text chunks and initial file or voice posts, leaving media caption continuations unlinked. Choose `off` for no links, `first` for the first successful automatic post per turn, or `all` for every automatic post including continuations. |
| `includeReplyContext` | `false` | Give the agent up to 2,000 characters of validated same-channel quoted text as untrusted context. Only text already supplied by Fluxer is eligible. The plugin never fetches the original or includes quoted attachments. |

In DMs and community channels, `replyToMode` also controls [immediate `/stop` acknowledgements and menu replies](commands.md#command-reply-links). Each menu shares one reply setting across all its pages and the selection result.

Cards, summaries, transcripts, error notices and explicit sends do not consume the first automatic reply slot. For an explicit `message` send, pass the original message ID as `replyTo`, [including for voice](https://github.com/reisball/fluxer-for-openclaw/issues/67).

Sender filters check the triggering sender. Quoted humans may therefore be outside the sender list. Quotes from unlisted bots are omitted except for the connected bot itself. Quote inclusion has no effect on mention detection.

## How channels are classified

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

## What behavior settings do not change

- **Access.** Keys under `communities`, `categories` and `rooms` never admit a community, channel or sender. `requireMention: false` only removes the mention requirement for messages that already pass `guildId`, `guildIds`, `channelId`, `channels`, `channelAllowFrom`, `botAllowFrom` and DM policy. A community listed only under `communities` stays blocked if `guildIds` excludes it. A channel listed only under `rooms` stays blocked if the `channels` map omits it.
- **Routing.** [Bindings](accounts.md#binding-precedence) select the agent. Behavior has no agent setting.
- **Explicit sends.** Behavior applies to an incoming turn: its mention check and its automatic replies, status cards and transcripts. `message` tool sends and polls use the bot’s flat `linkPreview` setting (default `true`), even during a turn. Scheduled deliveries do the same.

## Example project community

This example runs one named bot, `project`, in an open-source community. Set `FLUXER_PROJECT_TOKEN` in the Gateway’s protected environment. Replace `project-agent` and `triage-agent` with two existing OpenClaw agent IDs. Replace the Fluxer IDs and origin, then merge the example into your configuration.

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
- **Access.** `guildIds` limits the bot to this community. `channelAllowFrom` limits the triage channel to two listed maintainers. Any other channel the bot can read is open to every human who can post there, so restrict the bot with Fluxer permissions or add a [`channels` map](access-control.md).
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
