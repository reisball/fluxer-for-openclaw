<h1 align="center">Fluxer for OpenClaw</h1>


<p align="center">
  Connect a Fluxer bot to an OpenClaw agent in community channels and one-to-one DMs.<br>
  A single Gateway can run several bots across Fluxer Cloud and self-hosted instances.
</p>


<div align="center">

[![Verify on main](https://github.com/reisball/fluxer-for-openclaw/actions/workflows/verify.yml/badge.svg?branch=main)](https://github.com/reisball/fluxer-for-openclaw/actions/workflows/verify.yml)
[![Apache License 2.0](https://img.shields.io/badge/license-Apache%202.0-0969da)](LICENSE)
[![GitHub Releases](https://img.shields.io/badge/GitHub-Releases-4641d9)](https://github.com/reisball/fluxer-for-openclaw/releases)

<blockquote>
  <p align="center">A personal open-source project that connects Fluxer to OpenClaw. It is maintained independently of both projects.</p>
</blockquote>

[Installation](#installation) · [Quick start](#quick-start) · [Documentation](docs/README.md) · [Releases](https://github.com/reisball/fluxer-for-openclaw/releases)

</div>

<a name="features"></a>

## ✨ Features

🔀 **[Accounts and routing](docs/accounts.md)** — Route agents by bot, community or channel.<br>
🛡️ **[Access control](docs/access-control.md)** — Manage permissions, mentions and DM pairing.<br>
👋 **[Join greetings](docs/behavior.md#community-join-greetings)** — Welcome new members publicly or privately.<br>
💬 **[Replies and progress](docs/behavior.md)** — Quote messages and show live agent progress.<br>
⚡ **[Commands](docs/commands.md)** — Control sessions and models with [reaction menus](docs/commands.md#reaction-menus).<br>
🎙️ **[Files and voice](docs/media.md)** — Exchange files and transcribe or send voice notes.<br>
🧩 **[Community tools](docs/messaging.md)** — Mentions, reactions, stickers, pins and polls.

*These three experimental features are off by default.*

🖥️ **[Screen sharing](docs/media.md#share-a-new-browser-tab-in-a-voice-channel) (Experimental)** — Share a browser tab in a voice channel.<br>
🎤 **[Live microphone input](docs/media.md#experimental-live-microphone-input-one-speaker) (Experimental)** — Talk directly to your agent.<br>
🔊 **[Spoken replies](docs/media.md#replies-to-live-speech) (Experimental)** — Hear your agent respond in real time.

<a name="requirements"></a>

## 📋 Requirements

- An OpenClaw Gateway with at least one configured agent.
- Node.js and OpenClaw releases that satisfy the [package requirements](package.json).
- A Fluxer bot token and permission to view and send messages in a test channel.

<a name="installation"></a>

## 📦 Installation

Install the published plugin from [ClawHub](https://clawhub.ai/reisball/plugins/fluxer-for-openclaw).

```sh
openclaw plugins install clawhub:@reisball/fluxer-for-openclaw
```

If OpenClaw asks for capability consent, review the requested capabilities. If you agree, repeat the same command with `--accept-capabilities`.

<a name="getting-started"></a>

<a name="quick-start"></a>

## 🚀 Quick start

**Upgrading from v0.4.0?** [Migrate manually](docs/migration.md) before enabling this version. All bots now need a named account, an explicit token setting and a matching binding. Use the guides for your installed version.

1. [Create and invite the bot](docs/setup.md#1-create-and-invite-the-bot). Give it **View Channel** and **Send Messages** in one trusted channel.
2. Set `FLUXER_BOT_TOKEN` in the Gateway environment. [Reference the token and bind the named account to your agent](docs/setup.md#2-connect-it-to-an-agent).
3. Run `openclaw config validate`, then start or restart the Gateway and check `openclaw channels status`. Once connected, mention the bot in the test channel. With the example settings it answers a mention or direct reply and ignores a new message without a mention. DMs stay off.

<a name="documentation"></a>

## 📚 Documentation

[Documentation index](docs/README.md) · [Setup](docs/setup.md) · [Migration](docs/migration.md)

For an installed plugin, use the guides in its `docs/` directory. You can also [browse the latest guides on GitHub](https://github.com/reisball/fluxer-for-openclaw/tree/main/docs).

See [Live status cards](docs/live-status-cards.md), [exec approvals](docs/approvals.md), [destination lookup](docs/messaging.md#find-a-destination-by-name) and [diagnostics](docs/diagnostics.md).

<a name="build-from-source"></a>

## 🛠️ Build from source

```sh
npm ci --legacy-peer-deps
npm run lint
npm test
npm run build
npm run verify:package
npm pack
```

Continue with the [setup instructions](docs/setup.md).

<a name="contributing"></a>

## 🤝 Contributing

See [Contributing](https://github.com/reisball/fluxer-for-openclaw/blob/main/CONTRIBUTING.md) for SDK tests and [the changelog](https://github.com/reisball/fluxer-for-openclaw/blob/main/CHANGELOG.md) for release history.

<a name="license"></a>

## ⚖️ License

[Apache License 2.0](LICENSE)
