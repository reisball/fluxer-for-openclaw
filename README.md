# Fluxer for OpenClaw

A plugin that connects OpenClaw to Fluxer.

- Send and receive text in community channels, with linked replies and typing indicators.
- Receive and send file attachments. OpenClaw and the selected model determine which files can be read or analyzed. Receive and transcribe native voice messages, or send native voice using PCM WAV.
- Optionally show live tool activity in a temporary status card and append a short turn summary.
- Choose which community channels the bot responds in, whether it requires a mention, and which other bots can address it.

## Getting started

Requires Node.js 22.16+ and OpenClaw 2026.11.12 or newer. Tested with OpenClaw 2026.11.12; we test newer versions as they become available. The package is `@reisball/fluxer-for-openclaw`; the plugin and channel ID is `fluxer-for-openclaw`.

To install a built archive:

```sh
openclaw plugins install ./reisball-fluxer-for-openclaw-0.1.0.tgz
```

Follow the [setup guide](docs/setup.md) to create the bot, bind your agent, and test the connection. It also covers voice, attachment limits, and optional status cards.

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
