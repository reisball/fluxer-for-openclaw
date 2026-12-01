# Fluxer for OpenClaw

A plugin that connects OpenClaw to Fluxer.

- Send and receive text in community channels, with linked replies and typing indicators.
- Receive and send file attachments. OpenClaw and the selected model determine which files can be read or analyzed. Receive and transcribe native voice messages, or send native voice using PCM WAV.
- Optionally show live tool activity in a temporary status card and append a short turn summary.
- Choose which community channels the bot responds in, whether it requires a mention, and which other bots can address it.

## Getting started

Requires Node.js 22.16+ and OpenClaw 2026.11.12 or newer. The package is `@reisball/fluxer-for-openclaw`; the plugin and channel ID is `fluxer-for-openclaw`.

**OpenClaw versions tested in CI** (packaged adapter smoke tests with mocked Fluxer I/O):

- `2026.11.12` (stable)
- `2026.12.1-beta.3` (prerelease)

Voice playback was also tested live with `2026.12.1-beta.4` on an earlier plugin build (see [#62](https://github.com/reisball/fluxer-for-openclaw/issues/62) for the duration display issue).

Download the plugin archive from [GitHub Releases](https://github.com/reisball/fluxer-for-openclaw/releases), or build it from source below. To install the 0.2.0 archive:

```sh
openclaw plugins install ./reisball-fluxer-for-openclaw-0.2.0.tgz
```

Follow the [setup guide](docs/setup.md) to create the bot, bind your agent, and test the connection. It also covers reply settings, voice transcripts, attachment limits, and optional status cards.

## Build from source

```sh
npm ci --legacy-peer-deps
npm test
npm run build
npm run verify:package
npm pack
```

## Contributing

See the [contribution guidelines](CONTRIBUTING.md).

## License

[Apache License 2.0](LICENSE).
