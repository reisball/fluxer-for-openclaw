# Chat behavior and replies

[Documentation](README.md)

[Precedence](#behavior-precedence) · [Join greetings](#community-join-greetings) · [DM overrides](#customize-one-to-one-dms) · [Reply links](#reply-links-and-quoted-text) · [Community example](#example-project-community)

When you ask your agent a question in Fluxer, you might need to mention the bot in a community channel but not in a one-to-one DM. The bot can also show progress or link its answer to your question.

**Bot configuration.** Behavior settings apply only after Fluxer permissions, OpenClaw routing and the plugin’s access checks. Set a default once, then override only what differs in one-to-one DMs, a community, a channel type, a category or a single channel.

## Behavior precedence

For community messages, the plugin applies these settings in order. **The last explicit value wins for each field**, even inside nested objects. Omitted fields inherit, arrays replace rather than append, and `false`, `0` and `"off"` override earlier values. Built-in defaults apply only after merging. For example, a category can turn off status cards while retaining the channel type’s mention rule.

| Order | Scope | Path under `channels.fluxer-for-openclaw` |
| ---: | --- | --- |
| 1 | Shared defaults | `behavior` |
| 2 | Bot | `accounts.<id>.behavior` |
| 3 | Confirmed private text channels across communities | `accounts.<id>.channelTypes.privateText.behavior` |
| 4 | Community | `accounts.<id>.communities.<community>.behavior` |
| 5 | Channel type | `accounts.<id>.communities.<community>.channelTypes.<type>.behavior` |
| 6 | Category | `accounts.<id>.communities.<community>.categories.<category>.behavior` |
| 7 | Individual channel | `accounts.<id>.communities.<community>.channels.<channel>.behavior` |

For [public threads](accounts.md#public-threads), the parent channel settings apply first, then any overrides for the thread ID.

Only `privateText` is available at account level. A community can set [all three types](#how-channels-are-classified). Its `channelTypes`, `categories` and `channels` are siblings. Each `communities`, `categories` and `channels` map accepts up to 256 IDs. Incoming bot messages follow `access.bots.requireMention`, not the human mention rule.

| Under `behavior` | Built-in default | Details |
| --- | --- | --- |
| `greetings.communityJoin.enabled` | `false` | [Community join greetings](#community-join-greetings) (shared, account and community only) |
| `requireMention` | `true` | [Humans in communities](access-control.md#when-a-mention-is-required) |
| `messages.replyToMode`, `messages.linkPreview`, `messages.includeReplyContext` | Unset, `false`, `false` | [Replies and previews](#reply-links-and-quoted-text) |
| `reactions.acknowledgement.emoji`, `reactions.acknowledgement.scope`, `reactions.status.enabled` | OpenClaw message settings | [Automatic reactions](reactions.md#automatic-reactions) |
| `streaming.mode`, `streaming.toolProgressMessages` | `off`, automatic | [Live previews and progress](live-status-cards.md) |
| `statusCard` | Plan and appended summary on when applicable; other details opt-in | [Card layout](live-status-cards.md#fluxer-options) |
| `reactionMenus.enabled`, `reactionMenus.timeoutSeconds` | `true`, `120` | [Command choices](commands.md#reaction-menus) |
| `voiceNote` | Transcript inherits `tools.media.audio.echoTranscript` (otherwise off); reply link and additional final text off; style `quote` | [Voice notes](media.md#use-voice-notes-and-transcripts) |
| `voiceCall` | Stop sharing after 10 seconds alone; stay connected | **Experimental.** [Empty calls](media.md#when-the-last-person-leaves) |
| `voiceCall.mode` | `stt-tts`; optional `agent-proxy` or `bidi` | **Experimental.** [Realtime voice](media.md#realtime-voice-experimental) |
| `voiceCall.input` | 1500 ms end silence; transcript off; style `quote` | **Experimental.** [Microphone transcripts](media.md#live-transcripts) |
| `voiceCall.output` | `text`; for playback, `pause`, 1500 ms quiet and 15 seconds timeout | **Experimental.** [Live replies](media.md#replies-to-live-speech) |

## Community join greetings

When someone joins your community, the bot can welcome them in a text channel, in a one-to-one DM or both. **Off by default** (`enabled: false`): no message and no model call.

The plugin greets only human members when Fluxer reports a new join. Loading the member list, joining a text channel or voice room, reconnecting and replaying the same join do not trigger another greeting. For each running bot account, the plugin remembers the latest join for up to 10,000 community/member pairs. Restarting the account resets replay protection and the position in each greeting rotation.

For a fixed channel greeting without a model, merge this fragment into the **community entry** under `channels.fluxer-for-openclaw.accounts.<id>.communities.<community-id>`:

```json
{
  "behavior": {
    "greetings": {
      "communityJoin": {
        "enabled": true,
        "channel": { "message": { "mode": "template", "text": "Welcome, {displayName}!" } }
      }
    }
  }
}
```

Set `behavior.greetings.communityJoin` at **only three scopes**: shared defaults, named account, then community. As in [behavior precedence](#behavior-precedence), omitted fields inherit, lists such as `items` and `context` replace inherited lists, and a community can set just `enabled: false` to opt out. Channel types, categories, individual channels and `dm.behavior` cannot override join greetings, even when they are the destination.

### Choose where to send

| `delivery` | Message source and recipients |
| --- | --- |
| `channel` (default) | The bot posts `channel.message` in the community text channel only. |
| `dm` | Only the joining member receives `dm.message`. |
| `both` | The plugin prepares `channel.message` once and ignores `dm.message`. Both destinations get identical text, including the same placeholder values, pool choice or model output. |
| `separate` | The plugin prepares `channel.message` and `dm.message` independently. Use this for private onboarding instructions. |

- **Channel:** Set `channel.channelId` to a text channel ID in the community. If omitted, exactly one text channel must match either `general` or `Allgemein` (case-insensitive). If both exist, set the ID. A missing, ambiguous, invalid or inaccessible target produces a diagnostic and no post. The bot never substitutes another channel.
- **DM:** The member must already be eligible for an [outbound DM by user ID](direct-messages.md#start-a-dm-by-user-id) on this bot (`dm.outboundRecipients`, default `[]`). Joining does not grant permission.
- The plugin checks [access rules](access-control.md), Fluxer permissions and DM policy independently for each route. Failure on one route does not block the other. A denied or failed DM is never redirected to the channel.

### Write the message

For either destination, you can write a fixed greeting, give the plugin a pool to choose from or ask your agent’s model to write one. Only `mode: "agent"` needs a model.

- **`template` (default):** Supply fixed `text`, optionally with placeholders.
- **`pool`:** Supply `items`, each with its own `text` and optional placeholders. Set `selection` to `random` (default), `roundRobin` (rotate in list order) or `timeOfDay` (first matching local time window). For `timeOfDay`, give each item a `from` (inclusive) and `until` (exclusive) in 24-hour `HH:mm`. Windows can cross midnight.
- **`agent`:** Supply a `prompt` and optionally a list of `context` field names (default `[]`). The plugin uses the [existing binding](accounts.md#binding-precedence), not a destination override. It asks OpenClaw to send the prompt and only the selected fields to the bound agent’s model in a separate call without tools or chat history. If OpenClaw refuses the bound agent (for example, because a cross-agent override is not permitted), the plugin skips generation rather than using another agent. The model supplies text only. The plugin chooses the recipients and sends the greeting through the bot.

Use placeholders in templates and pool entries, or use their names **without braces** in agent `context`. Set `timeZone` on `communityJoin` to an IANA time zone (default `UTC`) for the clock, salutation and pool windows.

| Placeholder | Value |
| --- | --- |
| `{username}` | Joining member’s username |
| `{displayName}` | Community nickname, then profile name, then username |
| `{communityName}` | Name of the community joined |
| `{time}` | Local time in 24-hour `HH:mm` |
| `{salutation}` | “Good morning” from 05:00, “Good afternoon” from 12:00, “Good evening” from 18:00 until 05:00 |

### One shared greeting

In this example, the new member gets the same greeting by DM that the bot posts in the channel. At exactly 18:00 local time, both destinations switch to the overnight text. Use only wording suitable for the channel. Merge this alternative into the community entry.

```json
{
  "behavior": {
    "greetings": {
      "communityJoin": {
        "enabled": true,
        "delivery": "both",
        "timeZone": "Europe/Berlin",
        "channel": {
          "message": {
            "mode": "pool",
            "selection": "timeOfDay",
            "items": [
              { "from": "05:00", "until": "18:00", "text": "{salutation}, {displayName}!" },
              { "from": "18:00", "until": "05:00", "text": "Welcome to the night shift, {displayName}!" }
            ]
          }
        }
      }
    }
  }
}
```

### Two different greetings

In this example, the bot alternates between two greetings in the channel. Only the joining member receives the tip your agent’s model writes. Replace the channel ID in this community entry with your own.

```json
{
  "behavior": {
    "greetings": {
      "communityJoin": {
        "enabled": true,
        "delivery": "separate",
        "timeZone": "Europe/Berlin",
        "channel": {
          "channelId": "123456789012345678",
          "message": {
            "mode": "pool",
            "selection": "roundRobin",
            "items": [
              { "text": "{salutation}, {displayName}! Welcome to {communityName}." },
              { "text": "Glad you're here, {displayName}!" }
            ]
          }
        },
        "dm": {
          "message": {
            "mode": "agent",
            "prompt": "Welcome the member by name and invite them to read the community rules. Keep it to two sentences.",
            "context": ["displayName", "communityName"]
          }
        }
      }
    }
  }
}
```

## Customize one-to-one DMs

In this example, when you message a bot directly, it shows progress cards but omits link previews and automatic reply links. The `support` bot is an exception: it links only its first successful automatic post and inherits the shared DM settings for link previews and cards.

To apply these settings without changing community replies, merge this fragment into `channels.fluxer-for-openclaw`.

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

All [behavior fields](#chat-behavior-and-replies) except `requireMention`, `greetings` and `voiceCall` are available as DM overrides. This does not [enable DMs](direct-messages.md#incoming-dms), grant access or change pairing.

The [usual reply rules](#reply-links-and-quoted-text) apply to automatic text, file and voice replies, including [command acknowledgements and reaction menus](commands.md#command-reply-links). They also apply when OpenClaw adds a link to a `message` send in the current DM. An explicit `replyTo` in that DM can reference only the triggering message. The `statusCard.replyToMessage`, `voiceNote.transcriptReply` and `messages.includeReplyContext` settings remain independent.

## Reply links and quoted text

When you ask a question, the bot can link its answer to your message. If you reply to an earlier post and ask about it, your agent gets the quoted text only if `includeReplyContext` is enabled and the quote passes validation. A reply link alone does not share the quoted text.

**While you wait.** [Live status cards](live-status-cards.md) use behavior scopes only. Typing indicators run independently of cards. The bot signals once when dispatch starts, then every seven seconds until dispatch ends or is cancelled. It skips a refresh if the previous request is still in progress. The plugin splits long replies into chunks of up to 3,900 characters and keeps Markdown tables together when they fit.

If a final text reply stops between chunks, the plugin reports the confirmed message IDs to OpenClaw as a partial delivery. This also applies to DMs with cards off. Missing chunks are not automatically resent.

**Bot configuration.** Set each [behavior field](#chat-behavior-and-replies) in the table under `behavior.messages`.

| Setting | Default | Behavior |
| --- | --- | --- |
| `linkPreview` | `false` | Links stay clickable without a preview. Set to `true` to allow previews for ordinary automatic replies. This includes [explicit text sends](#what-behavior-settings-do-not-change) to this destination. |
| `replyToMode` | Unset | Link automatic text chunks and initial file or voice posts, leaving media caption continuations unlinked. Choose `off` for no links, `first` for the first successful automatic post per turn, or `all` for every automatic post including continuations. A narrower scope can change an explicit mode, but cannot restore the unset default. |
| `includeReplyContext` | `false` | Give the agent up to 2,000 characters of validated same-channel quoted text as untrusted context. Only text already supplied by Fluxer is eligible. The plugin never fetches the original or includes quoted attachments. |

In DMs and community channels, `replyToMode` also controls [immediate `/stop` acknowledgements and menu replies](commands.md#command-reply-links). Each menu shares one reply setting across all its pages and the selection result.

**Message tool.** The same mode applies when your agent uses the `message` tool to post in the current DM or community channel without specifying a reply target. With `off`, the message stands alone. To link a post explicitly, the agent supplies the original message’s valid Fluxer ID as `replyTo`, [including for voice](https://github.com/reisball/fluxer-for-openclaw/issues/67).

Internal session events do not supply a Fluxer message to link to. Their implicit replies are standalone even with `first` or `all`. If a continuation has lost its inbound mode, OpenClaw can request the account default (including DM settings for direct chats), but cannot reconstruct a channel override from the account and chat type alone.

**Queued questions.** If you send another question while your agent is busy and OpenClaw queues it, the bot can link the answer to that question rather than the earlier one. On versions that support `queuedOriginReply`, the plugin passes the triggering message ID and effective mode to OpenClaw. With `off`, the plugin supplies no implicit target. OpenClaw 2026.11.33 (Extended Stable) does not apply the queued origin when routing a final answer. On that host, a queued answer without an explicit reference is sent as a standalone message even for `first` or `all`.

Cards, summaries, transcripts, error notices and explicit sends do not consume the first automatic reply slot.

**Quoted text.** When you reply to a post, the plugin checks you against the sender list, not the person you quoted. Quoted humans may therefore be outside the sender list. Quotes from unlisted bots are omitted except for the connected bot itself. Quote inclusion has no effect on mention detection.

## How channels are classified

When you post in a community, the bot can follow different rules in public text channels, private text channels and voice channel chats. The plugin looks up channel data when needed for `channelTypes` or `categories`, including account-wide `privateText`. Results are not cached, so permission changes apply to the next message. Queued messages are checked again before dispatch.

| Class | Matches |
| --- | --- |
| `text` | Community text channels that the community’s default role (`@everyone`) can view |
| `privateText` | Community text channels where the default role’s permissions and the channel’s override for that role confirm that `@everyone` lacks **View Channel**. Other roles and members may still see the channel. |
| `voice` | Messages in the text chat of a community voice channel. This class does not make the bot join calls. |

- `text` and `privateText` are mutually exclusive. If visibility cannot be confirmed, for example because of unexpected overrides or a slow or failed permission lookup, neither class applies. A known category still applies.
- A category applies to text and voice channels whose parent is that category. Supported public threads use the parent text channel’s class and category. Other channel types get no class or category and use their own ID for `channels` settings.
- If the channel lookup fails, neither class nor category applies. Community, bot and `channels` settings still apply.

**Make mention rules fail safe.** A failed lookup skips classes and categories. Set the stricter mention rule at bot or community level and relax it in a class or category, as the example does. A category that adds `requireMention: true` below a mention-free community does nothing when the lookup fails. Use `channels` for channels that must always require a mention.

## What behavior settings do not change

- **Access.** Keys under `communities`, `categories` and `channels` never admit a community, channel or sender. `requireMention: false` only removes the human mention requirement after [account access checks](access-control.md). For example, a channel override cannot bypass `access.channelIds`.
- **Routing.** [Bindings](accounts.md#binding-precedence) tell OpenClaw which agent to use. Behavior has no agent setting.
- **Outbound controls.** Text sent with `message`, scheduled text and background text sent through the outbound adapter use the sending bot’s settings for the verified **destination**, not the calling conversation. DMs use the DM hierarchy. If optional channel metadata is unavailable, the plugin skips unknown types and categories but keeps known bot, community and channel settings. A failed authorization check still blocks delivery.
- **Account-wide opt-out.** `accounts.<bot>.outbound.linkPreview: false` disables previews on that outbound path even when a channel opts in. Leave it unset to follow destination rules, with previews off by default. Set it to `true` to enable outbound previews where no destination rule applies and allow poll previews. Ordinary automatic replies use behavior alone. Polls still use only the outbound switch. Media handling is unchanged.

## Example project community

In this open-source community, members usually mention the `project` bot to ask `project-agent` a question. In the triage channel, either of two listed maintainers can ask `triage-agent` without a mention. The same bot handles both conversations.

Set `FLUXER_PROJECT_TOKEN` in the Gateway’s protected environment. Replace `project-agent` and `triage-agent` with two existing OpenClaw agent IDs. Replace the Fluxer IDs and origin, then merge the example into your configuration.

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
- **Access.** `access.communityIds` limits the bot to this community. `access.channelAllowFrom` limits the triage channel and its public threads to two listed maintainers. Any other channel the bot can read is open to every human who can post there, so restrict the bot with Fluxer permissions or add an [`access.channelIds` list](access-control.md).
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
