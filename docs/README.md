# Fluxer for OpenClaw documentation

## Published version

**Published version 0.3.11** · [Setup](https://github.com/reisball/fluxer-for-openclaw/blob/v0.3.11/docs/setup.md) · [Configuration](https://github.com/reisball/fluxer-for-openclaw/blob/v0.3.11/docs/configuration.md)

Use those two pages for a 0.3.11 installation from ClawHub or GitHub Releases. The archived introduction shows an older version number, but the configuration examples match the published package. For another version, use the `docs` folder bundled with that version.

The published setup uses `https://fluxer.app`. If Cloud discovery redirects, see the [Cloud origin change](migration.md#fluxer-cloud-origin) before switching builds.

## Development version

These pages describe the source in this checkout. The development build still carries the 0.3.11 package number. If you installed the published archive, keep using its `statusCard*` settings until you upgrade.

Start with [one bot in one channel](setup.md). For an existing installation, read the [migration notes](migration.md) before changing settings.

### Connection and access

- [Accounts and bindings](accounts.md) — Tokens, multiple instances and agent selection.
- [Community access](access-control.md) — Channel filters, sender lists, mentions and bot loops.
- [Direct messages](direct-messages.md) — Pairing, existing conversations and starting a DM.
- [Diagnostics](diagnostics.md) — Status checks, permissions, missing replies and delivery logs.

### Conversations

- [Chat behavior](behavior.md) — Inherited settings, reply links and quoted context with a [complete community example](behavior.md#example-project-community).
- [Streaming and status cards](streaming.md) — Live previews, plans, tool activity and summaries.
- [Commands and menus](commands.md) — Command grants and model selection.
- [Exec approvals](approvals.md) — Request forwarding and replies with `/approve`.

### Messages and media

- [Community messages](messaging.md) — Destination lookup, mentions, stickers, pins and polls.
- [Files and voice notes](media.md) — Transfer limits, transcription and spoken replies.
- [Reactions](reactions.md) — Acknowledgements, progress emoji and explicit reactions.

[Project home](../README.md) · [Configuration reference](configuration.md)
