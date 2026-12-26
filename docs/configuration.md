<a name="plugin-reference"></a>

# Configuration reference

OpenClaw uses `bindings` to select an agent. The plugin reads its account and behavior settings from `channels.fluxer-for-openclaw`. For examples of what to ask your agent in Fluxer, start with the [documentation index](README.md).

## Accounts and agent bindings

- <a name="connect-accounts-and-route-them-to-agents"></a>[Connect accounts and route them to agents](accounts.md)
- <a name="common-settings"></a>[Common settings](accounts.md#common-settings)
- [Choosing an account for delivery](accounts.md#choosing-an-account)
- <a name="binding-precedence"></a>[Binding precedence](accounts.md#binding-precedence)

## Community access and mentions

- <a name="limit-community-access-and-mentions"></a>[Limit community access and mentions](access-control.md)
- <a name="check-who-can-reach-the-bot"></a>[Check who can reach the bot](access-control.md#check-who-can-reach-the-bot)
- <a name="when-a-mention-is-required"></a>[When a mention is required](access-control.md#when-a-mention-is-required)
- <a name="bot-loop-limits"></a>[Bot loop limits](access-control.md#bot-loop-limits)

## Chat behavior and replies

- <a name="inherit-chat-behavior"></a>[Inherit chat behavior](behavior.md)
- <a name="behavior-precedence"></a>[Behavior precedence](behavior.md#behavior-precedence)
- [Community join greetings](behavior.md#community-join-greetings)
- <a name="customize-one-to-one-dms"></a>[Customize one-to-one DMs](behavior.md#customize-one-to-one-dms)
- <a name="choose-reply-links-quoted-text-and-status-cards"></a>[Choose reply links, quoted text and status cards](behavior.md#reply-links-and-quoted-text)
- <a name="how-channels-are-classified"></a>[How channels are classified](behavior.md#how-channels-are-classified)
- <a name="what-behavior-settings-do-not-change"></a>[What behavior settings do not change](behavior.md#what-behavior-settings-do-not-change)
- <a name="example-a-project-community"></a>[Example: a project community](behavior.md#example-project-community)

<a name="streaming-and-live-status-cards"></a>

## Live status cards

- [Live status cards](live-status-cards.md)
- <a name="partial-answers"></a>[Partial answers](live-status-cards.md#partial-answers)
- <a name="block-previews"></a>[Block previews](live-status-cards.md#block-previews)
- <a name="progress-cards"></a>[Progress cards](live-status-cards.md#progress-cards)
- <a name="fluxer-options"></a>[Fluxer options](live-status-cards.md#fluxer-options)
- <a name="rolling-status-list"></a>[Rolling status list](live-status-cards.md#rolling-status-list)

## Commands and reaction menus

- <a name="grant-commands-and-use-reaction-menus"></a>[Grant command access to trusted users](commands.md)
- [Reaction menus in channels and DMs](commands.md#reaction-menus)
- [What happens when you send `/stop`](commands.md#stopping-a-request)
- [Command reply links](commands.md#command-reply-links)

<a name="exec-approvals"></a>

## Approval requests

- <a name="decide-an-exec-request-in-fluxer"></a>[Decide an approval request in Fluxer](approvals.md)
- [Decision notices in DMs](approvals.md#decision-notices-in-dms)

## Direct messages

- <a name="admit-one-to-one-dms"></a>[Choose who can message your bot](direct-messages.md#incoming-dms)
- <a name="return-to-an-existing-dm"></a>[Let your agent return to an existing DM](direct-messages.md#return-to-an-existing-dm)
- <a name="start-a-dm-by-user-id"></a>[Choose whom your agent can contact by user ID](direct-messages.md#start-a-dm-by-user-id)

## Community messages and actions

- <a name="send-to-a-community-channel"></a>[How your agent sends to a community channel](messaging.md#send-to-a-community-channel)
- <a name="explicit-outbound-user-mentions"></a>[Explicit outbound user mentions](messaging.md#explicit-outbound-user-mentions)
- <a name="find-a-destination-by-name"></a>[Find a destination by name](messaging.md#find-a-destination-by-name)
- <a name="send-and-receive-community-stickers"></a>[Send and receive community stickers](messaging.md#send-and-receive-community-stickers)
- <a name="pinned-messages"></a>[Pinned messages](messaging.md#pinned-messages)
- <a name="native-polls"></a>[Native polls](messaging.md#native-polls)

## Files and voice notes

- <a name="send-and-receive-files"></a>[Send and receive files](media.md#send-and-receive-files)
- <a name="use-voice-notes-and-transcripts"></a>[Voice notes and OpenClaw transcription](media.md#use-voice-notes-and-transcripts)

- **Experimental:** [Voice calls and sharing an OpenClaw browser tab](media.md#share-a-new-browser-tab-in-a-voice-channel), [microphone permissions](media.md#experimental-live-microphone-input-one-speaker) and [spoken replies](media.md#replies-to-live-speech)

## Message reactions

- <a name="automatic-message-reactions"></a>[Automatic message reactions](reactions.md#automatic-reactions)
- <a name="react-to-a-community-message"></a>[React to a community message](reactions.md#react-to-a-community-message)

## Diagnostics and troubleshooting

- [Account status and permissions](diagnostics.md#account-status-and-permissions)
- [Access checks](diagnostics.md#access-checks)
- <a name="trace-a-missing-reply"></a>[Trace a missing reply](diagnostics.md#trace-a-missing-reply)

## Migrating an existing configuration

- <a name="compatibility-with-earlier-settings"></a>[Manual migration from versions before v0.5.0](migration.md)
- [Fluxer Cloud origin](migration.md#fluxer-cloud-origin)
- [Preserve account access](migration.md#preserve-account-access)
- [Move reaction menus](migration.md#reaction-menus)
- <a name="migrate-status-cards-from-03x"></a>[Migrate status cards](migration.md#migrate-status-cards)
- <a name="flat-behavior-settings"></a>[Flat behavior settings](migration.md#flat-behavior-settings)
- <a name="per-channel-mention-settings"></a>[Per-channel mention settings](migration.md#per-channel-mention-settings)
- <a name="private-text-mode"></a>[Private text mode](migration.md#private-text-mode)
- <a name="move-to-behavior-blocks"></a>[Move to behavior blocks](migration.md#move-to-behavior-blocks)
