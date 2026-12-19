# Chat behavior and replies

[Documentation](README.md)

[Precedence](#behavior-precedence) · [DM overrides](#customize-one-to-one-dms) · [Reply links](#reply-links-and-quoted-text) · [Community example](#example-project-community)

Behavior settings decide how the bot handles a message that has already passed Fluxer permissions, routing and access filters. Set a default once, then override only what differs in one-to-one DMs, a community, a kind of channel, a category or a single channel.

## Behavior precedence

For community messages, apply the following scopes in order. **The last explicit value wins for each field**, even inside nested objects. Omitted fields inherit, arrays replace rather than append, and `false`, `0` and `"off"` override earlier values. Built-in defaults apply only after merging. For example, a category can turn off status cards while retaining the channel type’s mention rule.

| Order | Scope | Path under `channels.fluxer-for-openclaw` |
| ---: | --- | --- |
| 1 | Shared defaults | `behavior` |
| 2 | Bot | `accounts.<id>.behavior` |
| 3 | Confirmed private text channels across communities | `accounts.<id>.channelTypes.privateText.behavior` |
| 4 | Community | `accounts.<id>.communities.<community>.behavior` |
| 5 | Channel type | `accounts.<id>.communities.<community>.channelTypes.<type>.behavior` |
| 6 | Category | `accounts.<id>.communities.<community>.categories.<category>.behavior` |
| 7 | Individual channel | `accounts.<id>.communities.<community>.channels.<channel>.behavior` |

Only `privateText` is available at account level. A community can set [all three types](#how-channels-are-classified). Its `channelTypes`, `categories` and `channels` are siblings. Each `communities`, `categories` and `channels` map accepts up to 256 IDs. Incoming bot messages follow `access.bots.requireMention`, not the human mention rule.

| Under `behavior` | Built-in default | Details |
| --- | --- | --- |
| `requireMention` | `true` | [Humans in communities](access-control.md#when-a-mention-is-required) |
| `messages.replyToMode`, `messages.linkPreview`, `messages.includeReplyContext` | Unset, `true`, `false` | [Replies and previews](#reply-links-and-quoted-text) |
| `reactions.acknowledgement.emoji`, `reactions.acknowledgement.scope`, `reactions.status.enabled` | OpenClaw message settings | [Automatic reactions](reactions.md#automatic-reactions) |
| `streaming.mode`, `streaming.toolProgressMessages` | `off`, automatic | [Live previews and progress](live-status-cards.md) |
| `statusCard` | Plan and appended summary on when applicable; other details opt-in | [Card layout](live-status-cards.md#fluxer-options) |
| `reactionMenus.enabled`, `reactionMenus.timeoutSeconds` | `false`, `120` | [Command choices](commands.md#reaction-menus) |
| `voiceNote` | Transcript, reply link and additional final text off; style `quote` | [Voice notes](media.md#use-voice-notes-and-transcripts) |
| `voiceCall` | Stop sharing after 10 seconds alone; stay connected | **Experimental.** [Empty calls](media.md#when-the-last-person-leaves) |
| `voiceCall.input` | 1500 ms end silence; transcript off; style `quote` | **Experimental.** [Microphone transcripts](media.md#live-transcripts) |
| `voiceCall.output` | `text`; for playback, `pause`, 1500 ms quiet and 15 seconds timeout | **Experimental.** [Live replies](media.md#replies-to-live-speech) |

## Customize one-to-one DMs

To turn off automatic reply links in DMs without changing community replies, merge this fragment into `channels.fluxer-for-openclaw`. The named bot `support` is an example of an exception: it links only its first successful automatic post and inherits the shared DM settings for link previews and cards.

```json
{
  "dm": {
    "behavior": { "messages": { "replyToMode": "off", "linkPreview": false }, "streaming": { "mode": "progress" } }
  },
  "accounts": {
    "support": {
      "dm": { "behavior": { "messages": { "replyToMode": "first" } } }
    }
  }
}
```

DMs use only these scopes, in order: shared `behavior` → account `behavior` → shared `dm.behavior` → account `dm.behavior`. Private community channels are **not** DMs.

All [behavior fields](#chat-behavior-and-replies) except `requireMention` and `voiceCall` are available as DM overrides. This does not [enable DMs](direct-messages.md#incoming-dms), grant access or change pairing.

The [usual reply rules](#reply-links-and-quoted-text) apply to automatic text, file and voice replies, including [command acknowledgements and reaction menus](commands.md#command-reply-links). They also apply when OpenClaw adds a link to a `message` send in the current DM. An explicit `replyTo` in that DM can reference only the triggering message. The `statusCard.replyToMessage`, `voiceNote.transcriptReply` and `messages.includeReplyContext` settings remain independent.

## Reply links and quoted text

Every setting in this section is a [behavior field](#chat-behavior-and-replies). Put these settings under `behavior.messages`. [Live status cards](live-status-cards.md) use behavior scopes only. Typing indicators run during dispatch independently of cards. The plugin splits long replies into chunks of up to 3,900 characters and keeps Markdown tables together when they fit.

If a final text reply stops between chunks, Fluxer reports the confirmed message IDs to OpenClaw as a partial delivery. This also applies to DMs with cards off. Missing chunks are not automatically resent.

| Setting | Default | Behavior |
| --- | --- | --- |
| `linkPreview` | `true` | Allow Fluxer to preview links in ordinary outgoing text. Set to `false` to suppress previews while keeping links. [Explicit sends](#what-behavior-settings-do-not-change) use only the account’s `outbound.linkPreview`. |
| `replyToMode` | Unset | Link automatic text chunks and initial file or voice posts, leaving media caption continuations unlinked. Choose `off` for no links, `first` for the first successful automatic post per turn, or `all` for every automatic post including continuations. A narrower scope can change an explicit mode, but cannot restore the unset default. |
| `includeReplyContext` | `false` | Give the agent up to 2,000 characters of validated same-channel quoted text as untrusted context. Only text already supplied by Fluxer is eligible. The plugin never fetches the original or includes quoted attachments. |

In DMs and community channels, `replyToMode` also controls [immediate `/stop` acknowledgements and menu replies](commands.md#command-reply-links). Each menu shares one reply setting across all its pages and the selection result.

Cards, summaries, transcripts, error notices and explicit sends do not consume the first automatic reply slot. For an explicit `message` send, pass the original message ID as `replyTo`, [including for voice](https://github.com/reisball/fluxer-for-openclaw/issues/67).

Sender filters check the triggering sender. Quoted humans may therefore be outside the sender list. Quotes from unlisted bots are omitted except for the connected bot itself. Quote inclusion has no effect on mention detection.

## How channels are classified

Channel types and categories depend on channel data. The plugin looks it up when needed for `channelTypes` or `categories`, including account-wide `privateText`. Results are not cached, so permission changes apply to the next message. Queued messages are checked again before dispatch.

| Class | Matches |
| --- | --- |
| `text` | Community text channels that the community’s default role (`@everyone`) can view |
| `privateText` | Community text channels where the default role’s permissions and the channel’s override for that role confirm that `@everyone` lacks **View Channel**. Other roles and members may still see the channel. |
| `voice` | Messages in the text chat of a community voice channel. This class does not make the bot join calls. |

- `text` and `privateText` are mutually exclusive. If visibility cannot be confirmed, for example because of unexpected overrides or a slow or failed permission lookup, neither class applies. A known category still applies.
- A category applies to text and voice channels whose parent is that category. Threads and other channel types get no class or category. They inherit the community settings, and a `channels` entry for one uses its own channel ID.
- If the channel lookup fails, neither class nor category applies. Community, bot and `channels` settings still apply.

**Make mention rules fail safe.** A failed lookup skips classes and categories. Set the stricter mention rule at bot or community level and relax it in a class or category, as the example does. A category that adds `requireMention: true` below a mention-free community does nothing when the lookup fails. Use `channels` for channels that must always require a mention.

## What behavior settings do not change

- **Access.** Keys under `communities`, `categories` and `channels` never admit a community, channel or sender. `requireMention: false` only removes the human mention requirement after [account access checks](access-control.md). For example, a channel override cannot bypass `access.channelIds`.
- **Routing.** [Bindings](accounts.md#binding-precedence) select the agent. Behavior has no agent setting.
- **Explicit sends.** Behavior applies to an incoming turn: its mention check and its automatic replies, status cards and transcripts. `message` tool sends and polls use the bot’s `outbound.linkPreview` setting (default `true`), even during a turn. Scheduled deliveries do the same.

## Example project community

This example runs one named bot, `project`, in an open-source community. Set `FLUXER_PROJECT_TOKEN` in the Gateway’s protected environment. Replace `project-agent` and `triage-agent` with two existing OpenClaw agent IDs. Replace the Fluxer IDs and origin, then merge the example into your configuration.

```json
{
  "plugins": { "entries": { "fluxer-for-openclaw": { "enabled": true } } },
  "channels": {
    "fluxer-for-openclaw": {
      "behavior": { "messages": { "replyToMode": "first" }, "streaming": { "mode": "progress" } },
      "accounts": {
        "project": {
          "enabled": true,
          "origin": "https://fluxer.com",
          "token": { "source": "env", "provider": "default", "id": "FLUXER_PROJECT_TOKEN" },
          "access": {
            "communityIds": ["123456789012345678"],
            "channelAllowFrom": {
              "234567890123456783": ["345678901234567891", "345678901234567892"]
            }
          },
          "behavior": { "requireMention": true },
          "communities": {
            "123456789012345678": {
              "behavior": { "messages": { "includeReplyContext": true } },
              "channelTypes": {
                "privateText": { "behavior": { "requireMention": false, "streaming": { "progress": { "toolProgress": true } } } },
                "voice": { "behavior": { "streaming": { "mode": "off" } } }
              },
              "categories": {
                "456789012345678901": { "behavior": { "streaming": { "mode": "off" }, "messages": { "linkPreview": false } } }
              },
              "channels": {
                "234567890123456783": { "behavior": { "requireMention": false, "statusCard": { "showRecap": true } } }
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
- **Access.** `access.communityIds` limits the bot to this community. `access.channelAllowFrom` limits the triage channel to two listed maintainers. Any other channel the bot can read is open to every human who can post there, so restrict the bot with Fluxer permissions or add an [`access.channelIds` list](access-control.md).
- **Behavior.** Shared defaults turn on progress cards and a link on the first reply. The bot requires mentions. The community adds quoted context. Private text channels drop the mention and show a rolling list of tool calls. Voice channel chat shows no cards. The release category `456789012345678901` turns off cards and link previews. The triage channel drops the mention and adds a recap.

Every community channel in the example also gets `replyToMode: "first"` from the shared defaults and `includeReplyContext: true` from the community.

| Message in | `requireMention` | `streaming.mode` | Other differences | Agent |
| --- | --- | --- | --- | --- |
| Public text channel `234567890123456781` | `true` from the bot | `progress` from the shared defaults | — | `project-agent` |
| Private text channel `234567890123456782` | `false` from `privateText` | `progress` from the shared defaults | `streaming.progress.toolProgress: true` from `privateText` | `project-agent` |
| Private text channel `234567890123456784` in the release category | `false` from `privateText` | `off` from the category | `linkPreview: false` from the category | `project-agent` |
| Voice channel chat `234567890123456785` | `true` from the bot | `off` from `voice` | — | `project-agent` |
| Triage channel `234567890123456783`, a public text channel | `false` from the channel | `progress` from the shared defaults | `statusCard.showRecap: true`; only the two listed senders | `triage-agent` |
| Text channel whose visibility cannot be confirmed | `true` from the bot | `progress` from the shared defaults | No class applies | `project-agent` |
