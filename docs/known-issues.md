# Known issues

## A working card disappears during image generation in a DM

**Observed with Fluxer for OpenClaw 0.5.5 on OpenClaw 2026.12.18.** The initial turn can end while the image is still being generated. The [working card](live-status-cards.md#progress-cards) can disappear before the result arrives. If delivery fails later, the chat may not show a failure notice.

Version 0.5.6 changes [delivery to an existing DM](direct-messages.md#return-to-an-existing-dm), not the lifetime of the card. Check the original DM and the generation status before asking for another image. A missing card alone does not mean the job stopped.

[Track image progress in #400](https://github.com/reisball/fluxer-for-openclaw/issues/400)

## Attachments may arrive without a reply link on OpenClaw 2026.11.34

When OpenClaw routes a queued reply with attachments, the first post may lack the link to the original message in a community channel or one-to-one DM. Check the conversation before resending: a missing reply link alone does not mean the upload failed.

In compatibility tests with Fluxer for OpenClaw 0.5.5, the files were grouped as expected but the implicit link was missing on [OpenClaw 2026.11.34](https://github.com/reisball/fluxer-for-openclaw/actions/runs/51104904569/job/157809599736). The same cases passed on [2026.12.17](https://github.com/reisball/fluxer-for-openclaw/actions/runs/51104904569/job/157809599714). This does not establish a regression from 2026.11.33: the tests already expect no implicit link on that build.

## An expired approval also appears as denied

When an [exec approval](approvals.md#pending-requests-and-cleanup) times out, you may see both “Exec approval expired” and “Exec approval denied” for the same request ID. In some cases, only the denial appears.

A denial message alone does not prove that someone rejected the request. Check the request ID and the execution result before retrying the command.

[Observed on OpenClaw 2026.12.17 with Fluxer for OpenClaw 0.5.3](https://github.com/reisball/fluxer-for-openclaw/issues/335#issuecomment-7910561807). The [resolution of #335](https://github.com/reisball/fluxer-for-openclaw/issues/335#issuecomment-7920989583) covers the prompt and its removal, not the duplicate notifications.

## A progress card still says “Waiting” after background work finishes

**Observed with Fluxer for OpenClaw 0.5.3.** In `progress` mode, OpenClaw can deliver a plugin’s background result without identifying the run that started it. Even in the same conversation, Fluxer cannot safely update the original [working card](live-status-cards.md#progress-cards) without that link.

Check the final reply or task result rather than relying on the card. Fluxer tracks the waiting card for up to 15 minutes from the original pause. Removing the post is best effort. There is no setting that restores a missing run ID.

[Track background progress in #347](https://github.com/reisball/fluxer-for-openclaw/issues/347)

## A background answer has no summary after a wait

The working card can resume and disappear normally, but a separate background run may deliver the answer without a time summary or tool recap. Fluxer needs a confirmed final message ID linked to that run. Changing `summary.placement` does not restore that link.

[Track background summaries in #365](https://github.com/reisball/fluxer-for-openclaw/issues/365)

## An explicit reply closes the card without a summary

When the message tool sends a final answer to the original chat, OpenClaw can confirm delivery without identifying the message. Fluxer can stop the card at that point, but it cannot safely edit or quote a message without a complete receipt for that turn. A missing summary does not mean the answer failed.

[Track explicit reply summaries in #387](https://github.com/reisball/fluxer-for-openclaw/issues/387)
