# Fluxer for OpenClaw

An unofficial community plugin that connects an OpenClaw agent to a hosted or self-hosted Fluxer community. It runs in the OpenClaw Gateway; no separate bridge is required.

- Send and receive text in community channels, with linked replies and typing indicators.
- Receive PNG, JPEG, and WebP images. Receive and transcribe native voice messages, or send native voice using PCM WAV.
- Optionally show live tool activity in a temporary status card and append a short turn summary.
- Limit access to selected channels, require mentions, or allow specific bots. Direct messages and ordinary outbound attachments are not supported.

## Getting started

Requires Node.js 22.16+ and OpenClaw 2026.11.12 or a compatible newer version. The package is `@reisball/fluxer-for-openclaw`; the plugin and channel ID is `fluxer-for-openclaw`.

To install a built archive:

```sh
openclaw plugins install ./reisball-fluxer-for-openclaw-0.1.0.tgz
```

Follow the [setup guide](docs/setup.md) to create the bot, bind your agent, and test the connection. It also covers voice, image limits, and optional status cards.

## Build from source

```sh
npm ci --legacy-peer-deps
npm test
npm run build
npm run verify:package
npm pack
```

## License

[Apache License 2.0](LICENSE).
