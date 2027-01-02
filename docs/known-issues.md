# Known issues

## An automatic conversation may not resume after a meeting

In 0.6.0, if an operator starts a meeting after an owner uses `/leave` and that meeting spans an empty room and a new visit, the bot may remain in meeting-only mode. After the meeting ends, a new empty-to-occupied transition may be needed. For an immediate conversation, ask the owner to bring the bot into the call and use `@Bot /listen`. See [hands-free voice rooms](media.md#hands-free-voice-room) and [#449](https://github.com/reisball/fluxer-for-openclaw/pull/449).

## Background work may continue after `/stop`

The plugin sends a stop signal only to the request active in the current conversation when you sent `/stop`. A [stop acknowledgement](commands.md#stopping-a-request) does not confirm that all work has ended. Separate background jobs can still finish and trigger another reply. Check the job with the tool that started it before trying again.

[Track background cancellation in #421](https://github.com/reisball/fluxer-for-openclaw/issues/421)

## A follow-up message gets no immediate acknowledgement

In 0.6.2, [handoff feedback](messaging.md#incoming-message-order) is available in community channels with progress cards enabled. The bot can confirm that a message joined the current task or was queued for later. It does not open a second card or send a separate confirmation if you already have visible feedback. This confirmation is not a completion notice.

In DMs, other display modes and older versions, you may get no immediate confirmation. Check the original task before repeating a request that could run twice. See [#431](https://github.com/reisball/fluxer-for-openclaw/issues/431) and [OpenClaw #236413](https://github.com/openclaw/openclaw/issues/236413).

## A question never appears after a subagent finishes

An [agent question](reactions.md#agent-questions) can work at the start of a task but fail after the agent pauses with `sessions_yield` and resumes when a subagent finishes. OpenClaw can reject the new question before Fluxer receives it. If you see no question, ask the agent to repeat it in the same channel.

In an isolated test with OpenClaw 2026.12.21 and the Fluxer for OpenClaw 0.5.9 candidate, both questions worked when the agent used `collect: true` with `sessions_spawn` and waited with `agents_wait` in the original run instead of yielding.

[Track the Fluxer retest in #438](https://github.com/reisball/fluxer-for-openclaw/issues/438) · [OpenClaw #235750](https://github.com/openclaw/openclaw/issues/235750)

## A typed answer starts another request

In 0.6.1 and earlier, a separate message can reach the agent as a new request instead of answering its question. In 0.6.2, the original requester can [answer directly](reactions.md#agent-questions) when exactly one matching question accepts free text. If several questions are open, use **Reply** on the intended question. To choose a numbered option, use a reaction or **Reply** rather than sending the number on its own.

Use one answer method at a time. If someone reacts while you use **Reply**, the bot may miss your reply. Check whether the question is still open before trying again.

[Free-text answers in #379](https://github.com/reisball/fluxer-for-openclaw/issues/379) · [Scope of the change in #463](https://github.com/reisball/fluxer-for-openclaw/pull/463)

## An existing chat may not recognize updated tools

After a plugin update, an existing OpenClaw session can still offer the previous version of the message tool. For example, the agent may be unable to list channels (`channel-list`) or select the [poll read mode](messaging.md#native-polls) even when the bot has permission. A failed lookup alone does not mean the channel is missing.

With plugin 0.6.2 and OpenClaw 2026.12.27, the same [channel and member lookup](messaging.md#find-someone-to-mention) worked after [`/new`](commands.md). This starts a **fresh conversation** in the same channel. Save any context you need first, then repeat the lookup. No permission change is needed to refresh the tool definitions.

## Native Codex may omit Fluxer tool guidance

If your agent uses native Codex, it may have access to the message and question tools without receiving the Fluxer plugin’s instructions for using them.

On OpenClaw 2026.12.18 with Codex app-server 0.179.0, isolated channel and DM checks found the instructions missing in native Codex but present in the embedded runtime. This occurred with plugin 0.5.6 and again after the [search guidance](messaging.md#search-messages) update. The [OpenClaw report](https://github.com/openclaw/openclaw/issues/233717) concerns the instructions sent to the model, not whether the tools themselves work.

[Track native Codex guidance in #409](https://github.com/reisball/fluxer-for-openclaw/issues/409)

## A private channel admits a message but the agent stays silent

With `requireMention: false`, the plugin lets eligible messages reach your agent without a mention. It does not turn a private community channel into a DM or guarantee a reply. With 0.5.6 on OpenClaw 2026.12.18, unmentioned greetings reached the agent without a visible reply. Addressing the agent by name worked in the same channel. The reason for the silent turns is unconfirmed.

Try addressing the agent by name or using an explicit @mention. Support for treating these channels as direct conversations is deferred pending a better way to control group participation (see [OpenClaw #227668](https://github.com/openclaw/openclaw/issues/227668)).

[Track private topic channels in #410](https://github.com/reisball/fluxer-for-openclaw/issues/410)

## Progress messages appear outside the working card

The plugin uses the [rolling status list](live-status-cards.md#rolling-status-list) to order progress updates from OpenClaw within the card. The list does not change how separate messages are delivered. A separate chat update can appear before the card is created or below it later. Not every non-final message is a progress note: it may be a reply to a question.

[Track progress message routing in #380](https://github.com/reisball/fluxer-for-openclaw/issues/380)

## A channel owner cannot run a Gateway operation

A linked user can have [command access](commands.md) without the operator permissions needed for a Gateway action. This was observed in a community channel on OpenClaw 2026.12.16 with 0.5.3 installed as a third-party plugin from an archive. Check the Gateway’s operator requirements separately from the channel allowlist.

[Track operator identity in #369](https://github.com/reisball/fluxer-for-openclaw/issues/369)

## A working card disappears during image generation in a DM

**Observed with Fluxer for OpenClaw 0.5.5 on OpenClaw 2026.12.18.** OpenClaw’s initial turn can end while the image is still being generated. The plugin can then remove the [working card](live-status-cards.md#progress-cards) before the result arrives. If delivery fails later, the chat may not show a failure notice.

Version 0.5.6 changes [delivery to an existing DM](direct-messages.md#return-to-an-existing-dm), not the lifetime of the card. Check the original DM and the generation status before asking for another image. A missing card alone does not tell you whether the job succeeded, failed or is still running.

OpenClaw addressed [image job continuation](https://github.com/openclaw/openclaw/pull/230848) and [delivery](https://github.com/openclaw/openclaw/pull/230861). [#400](https://github.com/reisball/fluxer-for-openclaw/issues/400) was closed without retesting the card lifetime. If the card still disappears on a build containing both fixes, please report the OpenClaw version and steps to reproduce.

## Attachments may arrive without a reply link on OpenClaw 2026.11.33–2026.11.36

When OpenClaw routes a queued reply with attachments, the first post may lack the link to the original message in a community channel or one-to-one DM. Check the conversation before resending: a missing reply link alone does not mean the upload failed.

In compatibility tests with Fluxer for OpenClaw 0.5.5, the files were grouped as expected but the implicit link was missing on [OpenClaw 2026.11.34](https://github.com/reisball/fluxer-for-openclaw/actions/runs/51104904569/job/157809599736). The same link was missing on 2026.11.34 with [0.5.6](https://github.com/reisball/fluxer-for-openclaw/actions/runs/51173912122/job/158050625823) and the [0.5.7 release candidate](https://github.com/reisball/fluxer-for-openclaw/actions/runs/51384734481/job/158763437257). All eight attachment reply-link cases also failed on [2026.11.35](https://github.com/reisball/fluxer-for-openclaw/actions/runs/51946676235/job/160609115873) after 0.5.7 and on [2026.11.36](https://github.com/reisball/fluxer-for-openclaw/actions/runs/53005907022/job/164123423292) with 0.6.1. The same cases passed with 0.5.5 on [2026.12.17](https://github.com/reisball/fluxer-for-openclaw/actions/runs/51104904569/job/157809599714). The [SDK checks](https://github.com/reisball/fluxer-for-openclaw/pull/433) also account for the missing implicit link on 2026.11.33. Passing those checks does not mean the link has been restored.

## An expired approval also appears as denied

When an OpenClaw [exec approval](approvals.md#pending-requests-and-cleanup) times out, you may see both “Exec approval expired” and “Exec approval denied” for the same request ID. In some cases, only the denial appears.

A denial message alone does not prove that someone rejected the request. Check the request ID and the execution result before retrying the command.

[Observed on OpenClaw 2026.12.17 with Fluxer for OpenClaw 0.5.3](https://github.com/reisball/fluxer-for-openclaw/issues/335#issuecomment-7910561807). The [resolution of #335](https://github.com/reisball/fluxer-for-openclaw/issues/335#issuecomment-7920989583) covers the bot’s approval prompt and its removal, not the duplicate notifications.

## A progress card still says “Waiting” after background work finishes

A [working card](live-status-cards.md#progress-cards) can still say **Waiting for background work…** after the answer arrives. In a [live DM test of the 0.5.9 candidate](https://github.com/reisball/fluxer-for-openclaw/issues/347#issuecomment-8199364574) on OpenClaw 2026.12.23, this happened after a silent wait for a subagent, but not after a silent wait for a background process.

In `progress` mode, OpenClaw can deliver a result without linking it to the original card. This also affected plugin background work in 0.5.3. A matching conversation alone is not enough to identify which card to remove.

Check the final reply or task result rather than relying on the card. The plugin tracks the waiting card for up to 15 minutes from the original pause. Removing the post is best effort. There is no setting that restores a missing run ID.

[Track background progress in #347](https://github.com/reisball/fluxer-for-openclaw/issues/347) · [Related OpenClaw report on silent waits: #235832](https://github.com/openclaw/openclaw/issues/235832)

## A background answer has no summary after a wait

The working card can resume and disappear normally, but a separate background run may deliver the answer without a time summary or tool recap. The plugin needs a confirmed final message ID linked to that run. Changing `summary.placement` does not restore that link.

[Track background summaries in #365](https://github.com/reisball/fluxer-for-openclaw/issues/365)

## An explicit reply closes the card without a summary

When your agent uses the `message` tool to send a final answer to the original chat, OpenClaw can confirm delivery without identifying the message. The plugin can stop updating the card at that point, but it cannot safely edit or quote a message without a complete receipt for that turn. A missing summary does not mean the answer failed.

[Track explicit reply summaries in #387](https://github.com/reisball/fluxer-for-openclaw/issues/387)
