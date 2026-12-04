# Fluxer for OpenClaw

Use Fluxer as a native OpenClaw channel. Route community channels to different agents across multiple Fluxer instances.

[Release notes](https://github.com/reisball/fluxer-for-openclaw/blob/ca3a620cf908f7373e0a65e540a5de132f102948/CHANGELOG.md) · [Setup](https://github.com/reisball/fluxer-for-openclaw/blob/ca3a620cf908f7373e0a65e540a5de132f102948/docs/setup.md) · [Plugin Configuration](https://github.com/reisball/fluxer-for-openclaw/blob/ca3a620cf908f7373e0a65e540a5de132f102948/docs/configuration.md)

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

Alternatively, download the plugin archive from [GitHub Releases](https://github.com/reisball/fluxer-for-openclaw/releases), or build it from source below. Replace VERSION with the downloaded release number:

```sh
openclaw plugins install ./reisball-fluxer-for-openclaw-VERSION.tgz
```

Follow the [setup guide](https://github.com/reisball/fluxer-for-openclaw/blob/ca3a620cf908f7373e0a65e540a5de132f102948/docs/setup.md) to create the bot, bind your agent, and test the connection. For all channel options and defaults, see the [Plugin Configuration](https://github.com/reisball/fluxer-for-openclaw/blob/ca3a620cf908f7373e0a65e540a5de132f102948/docs/configuration.md).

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
