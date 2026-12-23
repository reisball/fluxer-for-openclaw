# Message reactions

[Documentation](README.md)

[Agent questions](#agent-questions) · [Automatic reactions](#automatic-reactions) · [React to a community message](#react-to-a-community-message) · [Command menus](commands.md#reaction-menus) · [Approval reactions](approvals.md#which-requests-support-reactions)

## Agent questions

When an agent uses OpenClaw’s `ask_user` for one single-choice question with up to four options, the bot adds the numbers directly below the question in a community channel or one-to-one DM. For three options, tap 1️⃣, 2️⃣ or 3️⃣. Tapping 2️⃣ sends the second option to the waiting agent. No menu setting is required.

Queued follow-up questions in a community text channel also support numbered reactions when OpenClaw passes along the original requester, session and choices. Without that context, follow the text instructions in the prompt. A numbered list on its own is not an interactive question.

Only the person who started the turn can answer in that conversation. A selection applies once to the open question. Clicks after expiry, cancellation or a session reset are ignored.

After OpenClaw accepts a numbered selection or a reply to the question through this bot, the bot tries to delete its question, including all confirmed parts of a long prompt. Your reply, other messages and the agent’s answer stay in the chat. Expiry, cancellation or an answer outside this interaction does not trigger deletion. If deletion fails, the question can remain visible but the answer is not submitted again.

If a number is missing, use Fluxer’s **Reply** on the question and type the option number. For multiple questions, multiple selections or a custom answer, reply to the prompt following its text instructions. In communities, check **Read Message History** and **Add Reactions** if the bot cannot attach the numbers.

Ordinary numbered lists stay plain text. [Command menus](commands.md#reaction-menus) and [approval requests](approvals.md#respond-to-a-request) have separate permission checks. Numbered reactions cannot approve a request.

For exec, plugin and OpenClaw system change requests, use only the reactions listed on the original prompt. A click submits a decision immediately. Wait for confirmation. System changes allow one-time approval or denial, never permanent approval.

## Automatic reactions

The receiving bot can acknowledge an admitted message with an emoji on the original message before processing starts. This does not send a chat message or require a model call. In communities, check **Read Message History** and **Add Reactions** for new emoji. A failed reaction does not block the reply.

Each [behavior override](behavior.md) falls back independently to the corresponding OpenClaw `messages` setting:

- `reactions.acknowledgement.scope` (`messages.ackReactionScope`): by default, `group-mentions` acknowledges community mentions and recognized replies to the bot, not DMs. Use `group-all` for all admitted community messages, `direct` for one-to-one DMs, `all` for both, or `off` / `none` for neither.
- `reactions.acknowledgement.emoji` (`messages.ackReaction`): defaults to the agent’s identity emoji, then 👀. Set `""` to disable both acknowledgement and status reactions in that scope.
- `reactions.status.enabled`: off by default. With `false`, the static acknowledgement stays on the message. With `true`, OpenClaw controls the emoji and timing for thinking, tools, compaction and completion (✅ or ❌). The bot removes intermediate reactions on completion and attempts to clear them on cancellation.

Customize SDK reaction defaults under `behavior.reactions.status` without changing the tool icons in a card. Omitted values inherit field by field from broader behavior scopes. Only `enabled` falls back to the global `messages.statusReactions` switch.

```json
{
  "behavior": {
    "reactions": { "status": {
      "enabled": true,
      "emojis": { "thinking": "🤔", "coding": "👩‍💻", "done": "🎉" },
      "timing": { "debounceMs": 700, "stallSoftMs": 15000, "stallHardMs": 60000, "doneHoldMs": 3000, "errorHoldMs": 2500 }
    } }
  }
}
```

Set `reactions.status.emojis` for any of `queued`, `thinking`, `tool`, `coding`, `web`, `deploy`, `build`, `concierge`, `done`, `error`, `stallSoft`, `stallHard` and `compacting`. Use emoji supported by the bot.

Set each value in `reactions.status.timing` to a whole number from 0 to 2,147,483,647 milliseconds. The `debounceMs` interval limits rapid changes. The `stallSoftMs` and `stallHardMs` thresholds control inactivity indicators. The `doneHoldMs` and `errorHoldMs` values set how long the final reaction stays visible.

**Full session queues.** When OpenClaw reports that a later message displaced an already queued human request (`drop: "old"`), Fluxer replies once to the displaced message. Resend it after the current response finishes. Fluxer leaves immediate rejections to OpenClaw and does not retry the request. Normal waiting and summarization do not trigger this warning. This concerns the OpenClaw session queue, not the local inbound buffer.

Status updates depend on the events OpenClaw emits. Short steps may not appear. Older SDKs may omit the queued follow-up notification. Without a known terminal outcome or confirmed final delivery, the bot keeps the acknowledgement rather than guessing success. [Live status cards](live-status-cards.md) and [manual reactions](#react-to-a-community-message) work independently.

**Existing OpenClaw settings** — acknowledge all admitted messages and enable lifecycle updates:

```json openclaw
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
        "reactions": { "acknowledgement": { "scope": "group-mentions" } }
      },
      "dm": {
        "behavior": {
          "reactions": {
            "acknowledgement": { "emoji": "💜", "scope": "direct" },
            "status": { "enabled": false }
          }
        }
      },
      "accounts": {
        "lab": {
          "behavior": {
            "reactions": { "acknowledgement": { "emoji": "🌌" } }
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

```json message
{
  "action": "react", "channel": "fluxer-for-openclaw", "accountId": "lab",
  "target": "234567890123456781", "messageId": "456789012345678912", "emoji": "👍"
}
```

Use Unicode (including joined emoji) or a custom emoji as `name:id`, `<:name:id>` or `<a:name:id>`. The normalized value must be 1–64 characters. Set `"remove": true` to remove only this bot’s matching reaction. OpenClaw limits delegated reactions to the current conversation and bot account. The target must also pass the bot’s community and channel filters. Incoming reactions do not reach the agent as messages.

Check **Read Message History** in Fluxer and **Add Reactions** when adding a new emoji to a message. The [same-community fix](https://github.com/fluxerapp/fluxer/pull/3649) allows local custom emoji without `USE_EXTERNAL_EMOJIS`. Cross-community emoji may be unavailable. The plugin reports rate limits without retrying.
