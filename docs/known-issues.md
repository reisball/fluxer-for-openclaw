# Known issues

## An expired approval also appears as denied

**OpenClaw 2026.12.17 · Fluxer for OpenClaw 0.5.3.** When an [exec approval](approvals.md#pending-requests-and-cleanup) times out, you may see both “Exec approval expired” and “Exec approval denied” for the same request ID. In some cases, only the denial appears.

A denial message alone does not prove that someone rejected the request. Check the request ID and the execution result before retrying the command.

[Track approval notifications in #335](https://github.com/reisball/fluxer-for-openclaw/issues/335)

## A progress card still says “Waiting” after background work finishes

**Affects Fluxer for OpenClaw 0.5.3 in `progress` mode.** OpenClaw can deliver a plugin’s background result without identifying the run that started it. Even in the same conversation, Fluxer cannot safely update the original [working card](live-status-cards.md) without that link.

Check the final reply or task result rather than relying on the card. Fluxer tracks the waiting card for up to 15 minutes from the original pause. Removing the post is best effort. There is no setting that restores a missing run ID.

[Track background progress in #347](https://github.com/reisball/fluxer-for-openclaw/issues/347)
