# Fluxer for OpenClaw documentation

Start with [one bot in one channel](setup.md). Upgrading from any version before v0.5.0? [Migrate manually](migration.md) before switching. Every bot now needs a named account.

**Using the bot in Fluxer?** Start with [commands and menus](commands.md#session-commands), [ask your agent to find a message](messaging.md#search-messages) or [follow its progress](live-status-cards.md#progress-cards).

**Setting up the bot?** The *bot* is the account you see in Fluxer. The *plugin* connects that account to OpenClaw. Use a binding on the Gateway to choose which *agent* handles your requests. Tool examples show what the agent does behind the scenes, not what to paste into chat.

## Connection and access

- [Accounts and bindings](accounts.md) — Tokens, multiple instances, agent selection and [public threads](accounts.md#public-threads).
- [Community access](access-control.md) — Channel filters, sender lists, mentions and bot loops.
- [Direct messages](direct-messages.md) — Learn how pairing works, when your agent can reply in an existing DM and [who it can contact by user ID](direct-messages.md#start-a-dm-by-user-id).
- [Diagnostics](diagnostics.md) — Status checks, permissions, missing replies and delivery logs.
- [Known issues](known-issues.md) — Affected versions, what to check and supporting evidence.

## Conversations

- [Chat behavior](behavior.md) — Inherited settings, reply links and quoted context with a [complete community example](behavior.md#example-project-community).
- [Community join greetings](behavior.md#community-join-greetings) — Choose how your bot welcomes new members in a channel, by DM or both.
- [Live status cards](live-status-cards.md) — Answer previews, plans, tool activity, [how to count history entries](live-status-cards.md#counting-history-entries) and summaries.
- [Commands and menus](commands.md) — Command grants, session commands, [stopping a request](commands.md#stopping-a-request) and reaction menus in channels and DMs.
- [Approval requests](approvals.md) — Choose where OpenClaw sends exec and plugin requests. As an authorized reviewer, respond on the original prompt with a listed reaction or `/approve`.

## Messages and media

- [Message history](messaging.md#read-messages) — Ask your agent to read recent messages or find a specific post in the current text channel or one-to-one DM.
- [Community messages](messaging.md) — Ask your agent to find a channel, mention someone, send a sticker, pin a message or create a poll.
- [Files and voice notes](media.md) — Set transfer limits for the plugin and use OpenClaw’s transcription and speech synthesis for voice notes.
- **Experimental:** [Let your agent share a browser tab](media.md#share-a-new-browser-tab-in-a-voice-channel), [talk to your agent](media.md#experimental-live-microphone-input-one-speaker) or [hear its replies in a voice channel](media.md#replies-to-live-speech).
- [Reactions](reactions.md) — Clickable answers to agent questions, acknowledgements, progress emoji and explicit reactions.

[Project home](../README.md) · [Configuration reference](configuration.md)
