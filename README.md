# Fluxer for OpenClaw

Connect a Fluxer bot to an OpenClaw agent in community channels and one-to-one DMs. A single Gateway can run several bots across Fluxer Cloud and self-hosted instances.

> A personal open-source project that connects Fluxer to OpenClaw. It is maintained independently of both projects.

[Installation](#installation) · [Quick start](#quick-start) · [Documentation](docs/README.md) · [Releases](https://github.com/reisball/fluxer-for-openclaw/releases)

## Features

- **Accounts and routing** — Assign agents by bot, community or channel. Keep conversations separate across accounts.
- **Access control** — Limit communities, channels and senders. Require mentions, enable DM pairing or allow specific users.
- **Replies and progress** — Link replies, include quoted messages and show live progress while an agent works.
- **Commands** — Start a new session, stop a turn, check status or switch models. [Optional reaction menus](docs/commands.md#reaction-menus) work in community channels and one-to-one DMs.
- **Files and voice** — Exchange attachments, transcribe voice notes and send spoken replies.
- **Community tools** — Mention users, react, send stickers, manage pins and create or read polls.

## Requirements

- An OpenClaw Gateway with at least one configured agent.
- Node.js and OpenClaw releases that satisfy the [package requirements](package.json).
- A Fluxer bot token and permission to view and send messages in a test channel.

## Installation

Install the published plugin from [ClawHub](https://clawhub.ai/reisball/plugins/fluxer-for-openclaw).

```sh
openclaw plugins install clawhub:@reisball/fluxer-for-openclaw
```

If OpenClaw asks for capability consent, review the requested capabilities. If you agree, repeat the same command with `--accept-capabilities`.

### Install from an archive

Download the plugin `.tgz` from [GitHub Releases](https://github.com/reisball/fluxer-for-openclaw/releases) or [build it locally](#build-from-source). Replace the path below with the archive you trust.

```sh
openclaw plugins install ./path/to/plugin.tgz
```

In a non-interactive shell, OpenClaw may ask you to repeat the command with `--force` to confirm the local source and `--accept-capabilities` to approve the plugin’s capabilities. Review both before proceeding. `--force` can also overwrite an existing installation.

<a name="getting-started"></a>

## Quick start

1. [Create and invite the bot](docs/setup.md#1-create-and-invite-the-bot). Give it **View Channel** and **Send Messages** in one trusted channel.
2. Set `FLUXER_BOT_TOKEN` in the Gateway environment. [Bind the channel to your agent](docs/setup.md#2-connect-it-to-an-agent).
3. Run `openclaw config validate`, then start or restart the Gateway and check `openclaw channels status`. Once connected, mention the bot in the test channel. With the example settings it answers a mention or direct reply and ignores a new message without a mention. DMs stay off.

## Documentation

[Documentation index](docs/README.md) · [Setup](docs/setup.md) · [Migration](docs/migration.md)

For an installed plugin, use the guides in its `docs/` directory. You can also [browse the latest guides on GitHub](https://github.com/reisball/fluxer-for-openclaw/tree/main/docs).

See [streaming and status cards](docs/streaming.md), [exec approvals](docs/approvals.md), [destination lookup](docs/messaging.md#find-a-destination-by-name) and [diagnostics](docs/diagnostics.md).

## Compatibility

CI tests the minimum and stable SDKs on pull requests, with additional [compatibility checks](https://github.com/reisball/fluxer-for-openclaw/blob/main/CONTRIBUTING.md#ci-and-sdk-updates) on `main` and daily builds.

## Build from source

```sh
npm ci --legacy-peer-deps
npm run lint
npm test
npm run build
npm run verify:package
npm pack
```

[Install the generated archive](#install-from-an-archive) and follow the [setup instructions](docs/setup.md).

## Contributing

See [Contributing](https://github.com/reisball/fluxer-for-openclaw/blob/main/CONTRIBUTING.md) for SDK tests and [the changelog](https://github.com/reisball/fluxer-for-openclaw/blob/main/CHANGELOG.md) for release history.

## License

[Apache License 2.0](LICENSE)
