# Known issues

## Attachments may arrive without a reply link on OpenClaw 2026.11.34

**Observed in compatibility tests with Fluxer for OpenClaw 0.5.5.** When OpenClaw routes a queued reply with attachments, the first post may lack the link to the original message in a community channel or one-to-one DM. The files were grouped as expected. Check the destination before resending: a missing reply link alone does not mean the upload failed.

The [routed attachment checks](https://github.com/reisball/fluxer-for-openclaw/actions/runs/51104904569/job/157809599736) passed on OpenClaw 2026.12.17. This does not establish a regression from 2026.11.33: the tests already expect no implicit link on that build.

## An expired approval also appears as denied

**OpenClaw 2026.12.17 · Fluxer for OpenClaw 0.5.3.** When an [exec approval](approvals.md#pending-requests-and-cleanup) times out, you may see both “Exec approval expired” and “Exec approval denied” for the same request ID. In some cases, only the denial appears.

A denial message alone does not prove that someone rejected the request. Check the request ID and the execution result before retrying the command.

[Track approval notifications in #335](https://github.com/reisball/fluxer-for-openclaw/issues/335)

## A progress card still says “Waiting” after background work finishes

**Affects Fluxer for OpenClaw 0.5.3 in `progress` mode.** OpenClaw can deliver a plugin’s background result without identifying the run that started it. Even in the same conversation, Fluxer cannot safely update the original [working card](live-status-cards.md) without that link.

Check the final reply or task result rather than relying on the card. Fluxer tracks the waiting card for up to 15 minutes from the original pause. Removing the post is best effort. There is no setting that restores a missing run ID.

[Track background progress in #347](https://github.com/reisball/fluxer-for-openclaw/issues/347)

## Missing DM replies after a plugin reload

**Observed with Fluxer for OpenClaw 0.5.2 and OpenClaw 2026.12.16.** After a settings change reloaded the plugin, a bot reconnected but stopped answering direct messages. Another account still answered in a community channel. Version 0.5.3 [fixes a reproduced cause](https://github.com/reisball/fluxer-for-openclaw/issues/359): a reused connection could deliver events in the context of a previous plugin instance or another bot. This could also affect community messages. The original incident remains under investigation.

Check the [Gateway log](diagnostics.md#trace-a-missing-reply) for `inbound_dispatch_failed` or `dispatch_failed`. A connected status alone does not confirm that messages reach the agent. Check whether the original action ran before repeating it. To test recovery, send a new, harmless message and confirm a reply. Do not rely on automatic replay.

[Track the reload investigation in #355](https://github.com/reisball/fluxer-for-openclaw/issues/355)
