# Live status cards

[Documentation](README.md)

[Partial answers](#partial-answers) · [Block previews](#block-previews) · [Progress cards](#progress-cards) · [Fluxer options](#fluxer-options) · [Rolling status list](#rolling-status-list)

When you ask your agent a question, the bot shows no card or preview by default. With live updates enabled, the bot can edit a single message in chat to show progress or preview the answer.

Upgrading from an earlier release? [Check the steps for your version](migration.md#which-version-are-you-coming-from) before moving card settings.

**Bot configuration.** Set `behavior.streaming.mode` on the bot or at a [more specific scope](behavior.md#behavior-precedence). Put layout options in `behavior.statusCard`. Layout settings alone do not activate streaming.

| Mode | What appears in chat |
| --- | --- |
| `off` (default) | The final reply without previews, cards, summaries or recaps |
| `partial` | One editable preview that grows with the answer |
| `block` | One editable preview updated at text boundaries |
| `progress` | A temporary activity card followed by the answer |

All fields are optional and [inherit independently](behavior.md#behavior-precedence), including nested fields. For example, a room can set `statusCard.summary.placement` to `reply` without changing the inherited `statusCard.summary.enabled`. Use the root `behavior` block for shared defaults across named bots.

**When answer text can appear.** In `partial` and `block` modes, the plugin waits for OpenClaw’s final delivery decision if any `reply_payload_sending` or `message_sending` hook is registered. A filter can change or cancel the answer. Only approved text can replace the activity display or become a new post. With no such hooks, eligible replies still stream as described below.

When fully registered, the Fluxer plugin adds its own routing hook for direct messages and link preview settings. OpenClaw reports these hooks globally, even when they only add routing information. **In a normal full installation, expect activity followed by the approved answer, not growing answer text.** With `streaming.preview.toolProgress: false`, expect no preview in that case. Other channels that check for the same hooks can also withhold previews. This does not change `progress` cards or link embeds.

## Partial answers

When you ask a question, a bot using `partial` mode can show activity and then update the same message with the answer. If OpenClaw supplies partial text and no sending hooks are registered, you can watch the answer grow before the final text appears. Otherwise, only activity can appear before the final delivery decision. The initial preview is silent, and edits do not send new notifications.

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

The preview uses the normal reply reference, not `statusCard.replyToMessage`, because Fluxer cannot change it later. The clock, model and activity rows disappear when text takes over. Long replies reuse the preview for the first chunk and post the remaining chunks normally. Media, errors and replies without a usable preview use normal delivery. If another part of the reply has already been posted, the older preview is retired and the next part is posted in order.

**If a preview gets stuck.** A preview is not a delivery receipt. A missing preview receipt or failed cleanup can leave a stale fragment visible. If the fragment differs from the final chunk, the plugin still sends the complete answer normally. This also applies when Fluxer explicitly rejects the final edit (for example, HTTP 403 or 429). If the same final text may already have landed and removal cannot be confirmed, the plugin reports a delivery failure rather than posting a duplicate. Summary and recap settings still apply after confirmed delivery.

## Block previews

If you ask for a longer answer, `block` mode lets the bot update one preview at text boundaries, such as the end of a paragraph. The same restrictions on streaming answer text apply as in `partial` mode.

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
    "statusCard": { "showSubagentCount": true }
  }
}
```

Use `streaming.preview.chunk` to tune block updates. The default targets for `minChars` and `maxChars` are 200 and 800 characters. Set `breakPreference` to `paragraph`, `newline` or `sentence`. The plugin can combine updates using OpenClaw’s text boundaries. A short answer may arrive without a text preview. The preview covers the first message and the final reply uses normal message limits. These settings have no effect in `partial` mode.

## Progress cards

For [agent questions](reactions.md#agent-questions), an existing progress card can show **Waiting for an answer** and then **Answer received**. The second label confirms an answer, not the end of the task. A new tool start on that run can restore the activity heading. A question does not create another card or replace a partial answer.

If you ask your agent to work through several steps, the bot can show your agent’s plan, tool activity and notes in one temporary message. The plugin updates this card as OpenClaw reports progress. The answer arrives separately.

To enable these cards, set `behavior.streaming.mode` to `progress` on your Fluxer bot:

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
        "maxLineChars": 120
      }
    },
    "statusCard": {
      "showClock": true,
      "showModel": true,
      "summary": { "placement": "reply" }
    }
  }
}
```

For example, set `"streaming": { "progress": { "commandText": "raw" } }` in `dm.behavior` to show command text on progress cards in DMs only. Everyone who can read the conversation can see raw command text. Set `"streaming": { "mode": "off" }` in a room's behavior to disable its card and summary.

In DMs and community channels, you can see a progress card when OpenClaw requires a reply, even if your agent must send it with the `message` tool. The card does not replace that send or enable automatic delivery of the final answer. Optional turns, ambient room events and turns blocked by send policy stay card-free.

The plugin applies your card settings to OpenClaw’s standard progress format. Depending on the events OpenClaw reports, the card can show plan steps, pending approvals, subagent activity, successful file change statistics and context compaction. When OpenClaw requests approval in chat, the bot posts the prompt separately so you can respond directly. The plugin normally removes the card at the end of the turn. Short turns may finish before a card appears.

If OpenClaw confirms that the original run failed and no reply was delivered, the plugin tries to replace the existing progress card with **❌ Run failed.** It never posts a separate failure message or includes error details in the card. Answer previews, stopped runs, queued follow-ups and uncertain deliveries are excluded.

Set `behavior.statusCard.showToolStatusIcons` to `true` to add a status icon to each matching tool row. With `streaming.progress.toolProgress: true`, the card can show rows like these.

```text
📖 ✅ Read ×2
🛠️ ⏳ Exec
🧩 ⏳ Mcp Example Example Get Item
```

The second icon means running ⏳, completed ✅, failed ❌, blocked ⏸️, skipped ⏭️, cancelled ⏹️ or unknown ❔. A missing outcome is not success. The SDK may omit outcomes in the quiet current-operation view. For a history of calls and their results, enable rolling tool rows.

OpenClaw groups and limits the tool rows. The plugin adds icons only when it can match a visible row to a tool call. All tool names keep OpenClaw’s wording, including repeated MCP prefixes and custom titles. This option leaves command visibility, recaps, answer text and tool routing unchanged. Set it to `false` in a DM or room to restore the native format.

Set `behavior.statusCard.showPatchSummary` to `true` with `streaming.progress.toolProgress: true` to show file counts directly on each successful **Apply Patch** row. The plugin counts each patch’s changes separately, even when patches touch the same files. The counts omit empty or missing categories and never include paths or contents. This setting does not change OpenClaw’s cumulative statistics or hide details in other tool rows. Failed patches and tools without a matching structured summary get no counts. Set `showPatchSummary: false` in a DM or room override to turn it off there.

During a planned restart, OpenClaw can tell the plugin that it saved the interrupted run. The plugin then tries once to replace the existing progress card with **💾 Continuation saved for restart.** The clock stops and the note stays in the chat even if the run never resumes. A new card appears only when a new run reports activity. The plugin leaves answer previews alone and never posts a separate restart message. If OpenClaw omits `onRestartResumeSaved`, normal cleanup applies.

To keep tool activity visible and hide the checklist and its explanation, use this bot configuration. The DM override restores the plan for direct messages.

```json
{
  "behavior": {
    "streaming": { "mode": "progress", "progress": { "toolProgress": true } },
    "statusCard": { "showPlan": false }
  },
  "dm": { "behavior": { "statusCard": { "showPlan": true } } }
}
```

The card shows a checklist only when OpenClaw supplies structured steps through `onPlanUpdate`. A Markdown-only `progress_card` update can supply an explanation without steps. The setting affects the card in both layouts and leaves standalone tool messages unchanged.

Both layouts use static markers for completed (✅), in-progress (🔄) and pending (⬜) steps. The automatic `progress_card` count belongs to the checklist, not the headline or status list. For example:

```text
📋 Plan · 1/3
✅ Inspect
🔄 Verify
⬜ Report
```

The plugin moves the count to the checklist title only when OpenClaw’s unformatted plan explanation exactly matches the completed and total step counts. The title updates with the steps and disappears when the plan clears. If OpenClaw already condensed the checklist, the title replaces its count instead of showing it twice. With a very small shared limit an approval can leave room for the title but no steps. Notes such as “2/4 files checked”, plain-text explanations and plans from other or unknown sources keep their usual placement.

| Setting under `streaming.progress` | Default | Behavior |
| --- | --- | --- |
| `toolProgress` | unset | Omit for current activity, which can include a tool name. Set to `true` for a rolling list of tool calls. With explicit `false`, OpenClaw 2026.12.16 hides tool and task names in the activity rows; older SDKs such as 2026.12.14 can still show the current operation. |
| `commandText` | `status` | Show command activity or choose `raw` to include command text supplied by OpenClaw. |
| `commentary` | `false` | A complete assistant preamble can become the current headline. Set to `true` to interleave notes with progress rows. |
| `narration` | `false` | Request generated progress updates for visible cards. OpenClaw can make additional model calls and incur usage costs. |
| `label`, `labels` | SDK defaults | Set a fixed label, use `false` to hide the label or supply a list of alternative labels. |
| `maxLines` | unset | In `progress` mode, allow up to five activity rows and five checklist rows separately. Set a positive integer to use a shared limit instead. |
| `maxLineChars` | `120` | Set the SDK's per-line character limit with a positive integer. |

With `toolProgress: true` and no `maxLines`, a three-step plan leaves room for five activity rows in either layout. In the [rolling status list](#rolling-status-list), earlier notes share these rows with tools. Repeated calls such as **Exec ×3** use one row. Pending approvals take priority within the activity rows. For longer plans, OpenClaw uses one checklist row for the completion count and keeps the current step visible.

An explicit or inherited `streaming.progress.maxLines` keeps its previous meaning. For example, `5` allows two activity rows alongside three plan steps. Omit the setting at all applicable scopes for independent limits. Answer preview modes still use a shared limit.

The entire card must fit in one 3,900-character message. Older status-list notes give way first. If a card with independent sections is still too long, the plugin shortens individual lines so the bottom of the checklist is not cut off. The final summary still counts calls beyond the visible rows.

In the default `headline` layout, `narration: true` does not always mean “only when the assistant is silent”:

- With `commentary: false`, a fresh assistant note takes priority in the headline. The SDK decides when narration can take over.
- With `commentary: true`, the SDK can show narration in the headline and assistant notes in the activity rows at the same time. Turn off narration if you only want assistant notes.
- In the [rolling list](#rolling-status-list), both sources can appear as separate notes. Withdrawing narration does not remove the assistant note.

With the example above, the heading reads `02:14 · 🌌 Checking` after two minutes and fourteen seconds. Set `streaming.progress.label` to replace `Working`, including any emoji you want. Without a custom label the clock adds an hourglass, for example `⏳ 00:04 · Working`. With `label: false`, only the time remains above the activity. Tool icons are independent of this heading. A handoff keeps the elapsed time; a new queued turn starts its own clock. The final summary is independent of the live clock.

If OpenClaw hands a waiting turn to a subagent, the plugin can keep updating the confirmed card until OpenClaw retires it. If the handoff is unavailable or declined, the bot posts the waiting message normally. An admitted follow-up gets a fresh card without the original message link. If OpenClaw offers a handoff while that card is still open, only the new card can be handed over, never the original request’s card.

In `progress` mode, when OpenClaw confirms a paused wait without a final post, an existing activity card can show **⏳ Waiting for background work…** even without a waiting reply. A matching execution continuation changes the same post to **▶️ Continuing background work…**. Both states replace the normal heading, including a custom title. With `showClock` enabled, the elapsed time updates at each transition, for example `⏳ 03:24 · Waiting for background work…` and `▶️ 03:37 · Continuing background work…`. Without the clock, only the icon and status appear in the heading. If it pauses again, the card returns to waiting. Completion or cancellation retires the card. A lifecycle event alone is not proof of answer delivery and does not trigger a recap.

**Explicit replies in the same chat:** If your agent sends an answer directly to the chat where you asked, the plugin stops updating the current foreground `progress` card and removes it when OpenClaw confirms delivery of that reply. In message-tool-only mode this can happen before the run ends. In automatic mode the notification can arrive later or not at all; ordinary turn cleanup still applies. An intermediate `message` send (`final: false`) stays visible and does not by itself end the card.

**Missing summary on an explicit reply:** OpenClaw’s delivery notification does not identify a message to edit or quote. The plugin still needs a final reply with a settled, complete delivery receipt for this turn and destination. It will not pick the latest post, edit a media caption or send the answer again. Choosing `summary.placement: "reply"` also requires a confirmed target. [Track the receipt requirement in #387](https://github.com/reisball/fluxer-for-openclaw/issues/387).

**Missing summary after a wait:** If OpenClaw routes the answer from a separate background run, the card can resume and disappear normally without a time summary or tool recap. The plugin needs a confirmed final message ID linked to that run. It cannot safely edit or reply to the latest message in the chat. Changing `summary.placement` does not restore that link. A final answer confirmed in the original dispatch still gets the configured summary. [Track this limitation in #365](https://github.com/reisball/fluxer-for-openclaw/issues/365).

Waiting without a final post requires OpenClaw 2026.12.12 (starting with beta.1) or newer, its lifecycle helper and in-process events. The session alone is not enough: only a trusted execution source run ID can resume the card. Other background callbacks without that reference cannot claim it. The plugin tracks the card in memory for up to 15 minutes from the original pause, including any continuations. Cleanup is best effort; after a disconnect or restart the bot may no longer be able to remove the post. Older hosts without the required signals keep their normal cleanup. No extra card is posted.

## Fluxer options

To change what people see on the card or after the final reply, set these options under `behavior.statusCard`.

| Setting under `behavior.statusCard` | Default | Behavior |
| --- | --- | --- |
| `minimal` | `false` | Show the latest completed assistant note without a heading, model, clock, tool log, plan, narration or delegation count. Approval requests can still appear. No activity card is needed if neither arrives. |
| `showToolStatusIcons` | `false` | Add status icons to live tool rows while preserving tool names. |
| `showPatchSummary` | `false` | Show counts inline, e.g. `🩹 Apply Patch: 2 modified, 1 added`, when tool rows are enabled. Minimal mode hides it. |
| `showPlan` | `true` | Show plan steps and their explanation when available. Set `false` to hide both. Minimal mode always hides plans. |
| `showSubagentCount` | `false` | Count distinct visible subtasks started, not currently running, when OpenClaw reports them. The counter shows no task labels, links or session keys. Follow-ups start fresh. |
| `status.mode` | `headline` | Keep native status placement or choose [a separate list](#rolling-status-list) within the same card. |
| `showClock` | `false` | Show elapsed time on the visible card. During quiet periods the same message refreshes every ten seconds. |
| `showModel` | `false` | Show the selected model on the card unless the response prefix already contains `{model}` or `{modelFull}`. Set this in a behavior scope. |
| `replyToMessage` | `false` | Link the temporary `progress` card to the triggering message without pinging the author. |
| `summary.enabled` | `true` | After a confirmed final reply, show the elapsed time since dispatch and the optional fields below. Turn it off to omit the entire summary. |
| `summary.showTools` | `true` | Include the number of distinct observed tool calls, including calls beyond the row limit. |
| `summary.showCompaction` | `true` | Include the number and total elapsed time of completed compactions in this turn, if any. |
| `summary.placement` | `append` | Edit the last confirmed plain-text chunk if the summary fits. Otherwise send a separate reply, as for voice or files. Choose `reply` to always use a separate reply. A failed edit is never retried as a separate post. |
| `showRecap` | `false` | Include a separate breakdown of calls grouped by tool and outcome. This works even if the summary is off. |

During context compaction the activity row changes from **🧹 ⏳ Compacting context…** to **🧹 ✅ Compaction complete (00:18)**. It stays in the activity history subject to the row limit and never counts as a tool. For ordinary replies to incoming messages, the plugin suppresses separate routine compaction notices, even with OpenClaw’s `agents.defaults.compaction.notifyUser: true`. With cards off there is no routine compaction indicator. Warnings and incomplete outcomes still pass through. The plugin uses OpenClaw’s progress events for the card independently of the summary. Only matched start and successful end events contribute to the measured time.

With both optional fields enabled, a summary might read **⏱️ 06:20 · 42 calls · 🧹 2 compactions (00:18)**. For elapsed time alone, use `"statusCard": { "summary": { "enabled": true, "showTools": false, "showCompaction": false } }` under `behavior`.

For a quiet setup use `"behavior": { "streaming": { "mode": "progress" }, "statusCard": { "minimal": true, "summary": { "enabled": false } } }`. Minimal mode takes precedence over other activity details. In either answer preview mode, `preview.toolProgress: false` disables all activity, including minimal notes and the delegation count.

The plugin adds summaries and recaps only after a confirmed final reply in `progress`, `block` or `partial` mode. `behavior.streaming.toolProgressMessages` controls routine standalone tool lines independently of card and preview rows. Omit it for automatic suppression while a card is active. Set `false` to suppress them even without a card or `true` to allow normal OpenClaw delivery alongside it.

## Rolling status list

As your agent works, the plugin’s rolling list keeps the latest note below the card title and shows earlier notes alongside tool activity. A check on a note means a newer note replaced it, not that a tool succeeded.

To use this layout, set `behavior.statusCard.status.mode` to `list`. Leave it unset or choose `headline` for the default SDK layout, including interleaved comments when enabled.

In `list` mode, the title stays in place. The current note never takes a history slot. Earlier notes and tool groups share five slots by default, newest first. When a note is replaced, it joins the history in its original position. The oldest entry drops out first, whether it is a note or a tool group. Text wrapping does not use extra slots. The checklist keeps its original order.

```json
{
  "behavior": {
    "streaming": { "mode": "progress", "progress": { "toolProgress": true, "commentary": true, "maxLineChars": 120 } },
    "statusCard": {
      "showClock": true,
      "status": {
        "mode": "list", "maxLines": 3, "icon": "💬", "timestamp": "elapsed",
        "currentMaxChars": 300, "historyMaxChars": 120
      }
    }
  }
}
```

```text
⏳ 00:42 · Working

💬 00:38 · Running the tests.

🛠️ Exec: running
💬 ✅ 00:04 · Checking the configuration.
📖 Read
```

### Counting history entries

In list mode, count **entries**, not wrapped lines on your phone. Here is a full card with the default history limit, no plan and no pending approval:

```text
⏳ 00:42 · Working

💬 Comparing the results.

📊 ✅ Session Status ×3
💬 ✅ Checking the file list.
📖 Read
💬 ✅ Found the project folder.
🔍 Search
```

The title and current note sit above the five entries. The three grouped status calls take one slot. The next **new** tool row pushes Search out of view. If the card shows a new note instead, “Comparing the results.” moves into the history with a check mark and Search drops out. Without a current note, all five history slots are still available.

**Which limit should I change?** Under `behavior`, set `streaming.progress.maxLines` to change the size of the history. Use `statusCard.status.maxLines` only to limit how many of the entries can be notes:

- **Five history slots, any mix:** leave both limits unset.
- **Five history slots, at most two older notes:** set `streaming.progress.maxLines` to `5` and `statusCard.status.maxLines` to `3`. One of those three notes is the current note. Tool groups can use all five slots if there are no older notes.
- **Current note and tools only:** set `statusCard.status.maxLines` to `1`. Increasing this setting does not increase the history size.

### Layout and priority

- `streaming.progress.label` and `labels` still select the native title. With `label: false`, an enabled clock stays on its own line. List timestamps work even without the clock.
- `streaming.progress.maxLines` sets the shared limit. With no plan, `1` allows one history entry below the optional current note and `7` allows seven. The checklist rules still apply: an explicit limit also includes plan steps, while the default in progress mode keeps the plan separate. Pending approvals keep priority.
- `behavior.statusCard.status.maxLines` optionally limits how many notes to retain, including the current note (1–10). In the example, at most two earlier notes can occupy the five history slots. Set it to `1` to show only the current note alongside tool history. Omit it to let notes fill the entire history. It never adds slots.
- `status.currentMaxChars` and `status.historyMaxChars` limit the text of the current and earlier notes respectively (positive integers). With no lengths set, the current note gets 300 characters, earlier notes 120 and tools 120. An explicit `streaming.progress.maxLineChars` still applies to all three unless overridden for notes. To change only the tool limit, set both note limits as in the example.
- `status.icon` accepts an emoji (default 💬) or `false`. Set `status.timestamp` to `off` (default), `elapsed` since the draft started or `time` for the gateway's local 24-hour time.
- Completed assistant notes go to the list instead of the headline or tool rows. Plan explanations and enabled narration update their own entries. This option does not enable narration. The list survives a successful card handoff, not a new queued turn. Minimal mode and disabled activity previews take precedence; answer text replaces the list in partial and block modes.
