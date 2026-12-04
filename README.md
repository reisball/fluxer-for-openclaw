# Fluxer for OpenClaw

Connect OpenClaw agents to Fluxer community channels and opt-in one-to-one DMs.

## What's new in 0.3.0

### Added

- **Multiple bots on one Gateway.** Connect bots to different Fluxer instances and route each community or channel to the OpenClaw agent you choose.
- **Direct messages per bot.** Enable one-to-one DMs with pairing, an allowlist, or open access. DMs are off by default.
- **Session commands in Fluxer.** Use `/status` to inspect the session, `/stop` to interrupt a running turn, and `/new` to start with a fresh conversation context. In community channels, `/model`, `/think`, `/reasoning`, and `/verbose` offer numbered reaction menus.
- **Text after voice replies.** Set `captionedFinalText: true` to post the final answer as a separate text message after an automatic voice reply. Off by default; excludes ACP sessions.

### Changed

- **Live status cards** remain off by default. When enabled, they now appear as standalone messages. Set `statusCardReply: true` to link each card to the message that triggered it.
- **Native voice notes** now accept Ogg/Opus, WebM/Opus, MP3, and M4A/AAC in addition to WAV. Compatible PCM WAV needs no conversion; other supported formats require FFmpeg.
- **Community filters** are now optional. Restrict a bot to selected communities, channels, or senders when needed; Fluxer permissions still apply.

### Fixed

- **Routing after configuration changes.** New and queued community messages follow the updated agent binding instead of reaching the previous agent.
- **Voice transcription across bots.** A slow transcription on one bot no longer blocks voice messages from being transcribed on another.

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

Follow the [setup guide](https://github.com/reisball/fluxer-for-openclaw/blob/92fb9257cb8200111027572ba7a9a03ccf4a881d/docs/setup.md) to create the bot, bind your agent, and test the connection. For all channel options and defaults, see the [plugin settings reference](https://github.com/reisball/fluxer-for-openclaw/blob/92fb9257cb8200111027572ba7a9a03ccf4a881d/docs/configuration.md).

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
