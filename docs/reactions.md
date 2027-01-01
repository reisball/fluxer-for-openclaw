# Message reactions

[Documentation](README.md)

[Agent questions](#agent-questions) · [Automatic reactions](#automatic-reactions) · [React to a community message](#react-to-a-community-message) · [Command menus](commands.md#reaction-menus) · [Approval reactions](approvals.md#which-requests-support-reactions)

## Agent questions

Tap a number below your agent’s question to choose an answer. For example, if the bot asks “Which day works best: Monday, Tuesday or Wednesday?” and shows 1️⃣, 2️⃣ and 3️⃣, tap 2️⃣ to send “Tuesday” to the waiting agent.

The bot adds numbered reactions in a community channel or one-to-one DM when your agent uses OpenClaw’s `ask_user` to ask a single question with up to four options and one choice allowed. No menu setting is required. An ordinary numbered list is not interactive.

**Answering without Reply.** When the prompt says “type your answer here”, the original sender can send a separate text message in that DM or channel. Mention the bot if the channel requires it. With one matching open question, the bot submits your text to that question, even if you ask for clarification or change the subject. The bot does not interpret your words as consent. If the question no longer matches your session or OpenClaw denies the answer, your message goes through the normal chat checks. A confirmed answer never starts a second turn. If delivery is uncertain, the bot does not resend the text as a new request. If more than one question matches, use **Reply** on the one you mean. Commands, media, mentions of other users and replies to unrelated messages do not use this shortcut.

**Replying with a number.** You can also use Fluxer’s **Reply** on the question and type the option number, such as `2`. Use a reaction or **Reply** to select by number; a standalone number can be sent as text. If the bot cannot add numbers in a community, its operator should check **Read Message History** and **Add Reactions**.

**Who can choose?** In a community text channel, the plugin checks your access and sends your identity with the selection. [OpenClaw decides who can answer](https://docs.openclaw.ai/tools/ask-user#who-can-answer) (from 2026.12.6-beta.3). If OpenClaw denies your choice, the question stays open. This also applies if you sent a voice note in the text channel. In DMs, public threads, live voice conversations and on older versions, the plugin still accepts answers only from the person who started the turn.

**Background tasks.** A follow-up question can show numbered choices even when OpenClaw supplies no original sender. In that case, another participant with access to the channel may be able to answer. Do not rely on a restriction to the original sender for these questions. Use a numbered reaction or **Reply** with the number in the same channel.

**Other answers.** For multiple questions or multiple selections, only the original sender can use **Reply** to submit text through the plugin. This requires OpenClaw to identify that sender. The plugin ignores selections after expiry, cancellation or a session reset.

**Do I need to answer?** Follow the instructions on the open question. If the question belongs to an active progress card, its heading says **Waiting for an answer**. Other updates on that card do not settle the question. A queued message or typing indicator is not an answer receipt.

**After you answer.** **Answer received** means OpenClaw accepted an answer through this bot, not that it interpreted it as consent, resumed work or completed the task. Look for the receipt on the card or, without a matching visible card, briefly on the question itself. The bot then tries to remove all parts of the accepted prompt. Your reply and the agent's answer stay in the chat. A failed edit or deletion never resubmits an answer.

**Closed questions.** A cancelled or expired question no longer takes answers. This does not mean the whole task stopped. **Question answered** can also mean someone answered elsewhere. **Question closed here** means the interaction ended without a more specific result. The bot tries to replace the instructions on the last part of the prompt with that status, without quoting the answer. It does not delete the prompt based on a closure notice alone.

**Approvals are separate.** Numbered reactions cannot approve a request. [Command menus](commands.md#reaction-menus) and [approval requests](approvals.md#respond-to-a-request) have their own permission checks.

For exec, plugin and OpenClaw system change requests, use only the reactions listed on the original prompt. **A click submits your decision immediately.** Wait for confirmation. System changes allow one-time approval or denial, never permanent approval.

## Automatic reactions

When you mention the bot in a community, it can add an emoji such as 👀 to your message before your agent starts work. This acknowledges an accepted message without sending a chat message or calling the model. If the reaction fails, the bot can still reply. In communities, the bot needs **Read Message History** and, for new emoji, **Add Reactions**.

**For operators:** Each [behavior override](behavior.md) below falls back independently to the corresponding OpenClaw `messages` setting:

- `reactions.acknowledgement.scope` (`messages.ackReactionScope`): by default, `group-mentions` acknowledges community mentions and recognized replies to the bot, not DMs. Use `group-all` for all admitted community messages, `direct` for one-to-one DMs, `all` for both, or `off` / `none` for neither.
- `reactions.acknowledgement.emoji` (`messages.ackReaction`): defaults to the agent’s identity emoji, then 👀. Set `""` to disable both acknowledgement and status reactions in that scope.
- `reactions.status.enabled`: off by default. With `false`, the static acknowledgement stays on the message. With `true`, OpenClaw controls the emoji and timing for thinking, tools, compaction and completion (✅ or ❌). The plugin updates the bot’s reactions in Fluxer, removes intermediate reactions on completion and attempts to clear them on cancellation.

To change the default status emoji and timing from the OpenClaw SDK without changing tool icons in a card, set `behavior.reactions.status`. Omitted values inherit field by field from broader behavior scopes. Only `enabled` falls back to the global `messages.statusReactions` switch.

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

**Full session queues.** If OpenClaw reports that a later message displaced a queued request from a human (`drop: "old"`), the bot replies once to the displaced message. Resend the request after the current response finishes. The plugin leaves immediate rejections to OpenClaw and does not retry the request. Normal waiting and summarization do not trigger this warning. This concerns the OpenClaw session queue, not the local inbound buffer.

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

**Fluxer plugin overrides** — merge this fragment into an existing setup:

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

Ask your agent, “Add a 👍 to this message.” The bot adds its own reaction in the current community channel. You can also ask it to remove its 👍. It cannot remove someone else’s reaction. Reactions you add in Fluxer do not reach the agent as chat messages.

**Tool reference.** The agent uses the OpenClaw `message` tool with `action: "react"`. A string `messageId` selects a specific message. If omitted, the Fluxer plugin uses the trusted current message ID supplied by OpenClaw.

```json message
{
  "action": "react", "channel": "fluxer-for-openclaw", "accountId": "lab",
  "target": "234567890123456781", "messageId": "456789012345678912", "emoji": "👍"
}
```

The `emoji` field accepts Unicode (including joined emoji) or a custom emoji as `name:id`, `<:name:id>` or `<a:name:id>`. The normalized value must be 1–64 characters. Setting `"remove": true` removes only this bot’s matching reaction. OpenClaw limits delegated reactions to the current conversation and bot account. The plugin also checks the target against the bot’s community and channel filters.

**For operators:** Check **Read Message History** in Fluxer and **Add Reactions** when adding a new emoji to a message. The [same-community fix](https://github.com/fluxerapp/fluxer/pull/3649) allows local custom emoji without `USE_EXTERNAL_EMOJIS`. Cross-community emoji may be unavailable. The plugin reports rate limits without retrying.
