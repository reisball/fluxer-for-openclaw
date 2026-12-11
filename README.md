# Fluxer for OpenClaw

Use Fluxer as a native OpenClaw channel. Route community channels to different agents across multiple Fluxer instances.

> **Unofficial plugin.** I maintain this plugin as a personal project. I’m not affiliated with either Fluxer or OpenClaw. An official integration may come along someday, but in the meantime, you’re welcome to use mine.

[Release notes](https://github.com/reisball/fluxer-for-openclaw/blob/main/CHANGELOG.md) · [Setup](https://github.com/reisball/fluxer-for-openclaw/blob/bee6c1fcd63c312cbae17c1f0e8314cc067ef4f7/docs/setup.md) · [Plugin Configuration](https://github.com/reisball/fluxer-for-openclaw/blob/bee6c1fcd63c312cbae17c1f0e8314cc067ef4f7/docs/configuration.md)

## Features

- **Multiple bots and agents.** Run several Fluxer bots on one OpenClaw Gateway. Assign an agent to a whole community or an individual channel, and enable one-to-one DMs per bot.
- **Voice messages and attachments.** Transcribe incoming voice notes, send spoken replies, and share images, documents, and other files in either direction.
- **Per-bot access controls.** Choose which communities, channels, and senders each bot responds to. Require a mention in busy channels, and use pairing or an allowlist for DMs.
- **Community stickers.** Send up to three existing stickers in one message and receive sticker metadata without downloading images. See [community stickers](https://github.com/reisball/fluxer-for-openclaw/blob/bee6c1fcd63c312cbae17c1f0e8314cc067ef4f7/docs/configuration.md#send-and-receive-community-stickers).
- **Native OpenClaw commands.** Start fresh with `/new`, check the session with `/status`, or interrupt a running turn with `/stop`. In community channels, use numbered reaction menus to choose a model or change session settings.
- **Linked replies and live status.** Follow conversations with reply links and typing indicators. Optionally show tool activity on a temporary live card and include a short summary with the final reply.

## Getting started

Install the plugin from [ClawHub](https://clawhub.ai/reisball/plugins/fluxer-for-openclaw):

```sh
openclaw plugins install clawhub:@reisball/fluxer-for-openclaw
```

Then follow [Setup](https://github.com/reisball/fluxer-for-openclaw/blob/bee6c1fcd63c312cbae17c1f0e8314cc067ef4f7/docs/setup.md) to connect your first Fluxer bot and get a reply. To add more bots or change who they respond to, see [Plugin Configuration](https://github.com/reisball/fluxer-for-openclaw/blob/bee6c1fcd63c312cbae17c1f0e8314cc067ef4f7/docs/configuration.md).

### Compatibility

- **OpenClaw:** stable releases from `2026.11.12`. Three prerelease series are also admitted: `2026.12.6` from `beta.1`, `2026.12.9` from `beta.2`, and `2026.12.12` from `beta.1`, including later betas and release candidates on those lines only.
- **Tested OpenClaw versions:** `2026.11.12`, `2026.12.1`, `2026.12.2`, `2026.12.3`, `2026.12.4`, `2026.12.6-beta.1`, `2026.12.6`, `2026.12.7`, `2026.12.9-beta.2`, and `2026.12.12-beta.1` in the CI matrix.
- **Node.js:** `24.16.0` or later in the 24.x series, or `26.1.0` and later.

### Install from an archive

Download the `.tgz` file from [GitHub Releases](https://github.com/reisball/fluxer-for-openclaw/releases) and install it by path:

```sh
openclaw plugins install ./path/to/downloaded-plugin.tgz
```

## Build from source

```sh
npm ci --legacy-peer-deps
npm test
npm run build
npm run verify:package
npm pack
```

## Contributing

See the [contribution guidelines](https://github.com/reisball/fluxer-for-openclaw/blob/main/CONTRIBUTING.md).

## License

[Apache License 2.0](https://github.com/reisball/fluxer-for-openclaw/blob/main/LICENSE).
