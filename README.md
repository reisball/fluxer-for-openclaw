# Fluxer for OpenClaw

Connect OpenClaw agents to Fluxer community channels and opt-in one-to-one DMs.

## What's new in 0.3.0

- Run multiple bots on one Gateway and opt into one-to-one DMs per bot.
- Choose which communities, channels and senders can reach each bot.
- Use `/status`, `/stop` and numbered reaction menus for session settings.
- Live status cards are standalone by default; opt into linked cards with `statusCardReply`.
- Send native voice notes and automatic spoken replies from WAV, Ogg/Opus, WebM/Opus, MP3, or M4A/AAC. Formats other than compatible PCM WAV need FFmpeg.
- Set `captionedFinalText: true` to post the final text separately after an automatic voice reply. Off by default; excludes ACP sessions.

## Features

- Send and receive text in community channels, with linked replies and typing indicators.
- Receive and send file attachments. OpenClaw and the selected model determine which files can be read or analyzed. Receive and transcribe native voice messages, or send native voice from common audio formats.
- Optionally show live tool activity in a temporary status card and append a short turn summary.
- Optionally restrict routing by community, channel, or sender, and configure when the bot requires a mention.

## Getting started

Requires Node.js 24.16+ (24.x) or 26.1+ and OpenClaw 2026.11.12 or newer. The package is `@reisball/fluxer-for-openclaw`; the plugin and channel ID is `fluxer-for-openclaw`.

### Tested OpenClaw versions

- **2026.11.12** — minimum supported version; package integration tests.
- **2026.12.1** — package integration tests.
- **2026.12.2** — package integration tests and a live Fluxer DM check.

### Install the plugin

Install the latest published version from [ClawHub](https://clawhub.ai/reisball/plugins/fluxer-for-openclaw):

```sh
openclaw plugins install clawhub:@reisball/fluxer-for-openclaw
```

Alternatively, download the plugin archive from [GitHub Releases](https://github.com/reisball/fluxer-for-openclaw/releases), or build it from source below. To install the 0.3.0 archive:

```sh
openclaw plugins install ./reisball-fluxer-for-openclaw-0.3.0.tgz
```

Follow the [setup guide](https://github.com/reisball/fluxer-for-openclaw/blob/5690fe38e54151e1d6ce3fe54628d376d28b6546/docs/setup.md) to create the bot, bind your agent, and test the connection. For all channel options and defaults, see the [plugin settings reference](https://github.com/reisball/fluxer-for-openclaw/blob/5690fe38e54151e1d6ce3fe54628d376d28b6546/docs/setup.md#plugin-settings-reference).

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
