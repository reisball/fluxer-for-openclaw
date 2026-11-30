# Fluxer for OpenClaw

A native OpenClaw channel for Fluxer communities. It connects through the Fluxer gateway, routes to an existing OpenClaw agent with a standard binding, and sends linked replies without a separate bridge process.

- One configured community, all accessible channels by default, on hosted or self-hosted Fluxer.
- Human text starts a turn without a mention by default. Channel restrictions and mention requirements are configurable. Other bots must be explicitly allowed; DMs are not supported.
- Stable Fluxer author IDs and native message references reach OpenClaw independently of the display name.
- Automatic replies reference the triggering message, with typing signals while the turn is running. The OpenClaw `message` tool can send text to the configured channel.

## Getting started

Package: `@reisball/fluxer-for-openclaw`. OpenClaw plugin and channel ID: `fluxer-for-openclaw`.

Requires Node.js 22.16+ and an OpenClaw SDK compatible with 2026.11.12. Build and test with Node.js 24:

```sh
npm ci --legacy-peer-deps
npm test
npm run build
npm pack
```

See the [setup and parallel test guide](docs/setup.md) for configuration, target binding, logging, and live acceptance. If you already use a pre-release build, see [Migrating from the old ID](docs/setup.md#migrating-from-the-old-id). This is an initial candidate; live interoperability and future OpenClaw releases are not guaranteed. Incoming images and native voice messages are supported. Outbound native voice has a PCM WAV candidate path; verify native playback on your Fluxer instance before rollout. Opt-in live status cards show elapsed time and tool rows in one temporary message, then delete it at turn settlement. The compact summary appends to eligible text by default or can reply separately to the last confirmed final message; grouped recaps stay in a separate message from the answer. Ordinary outbound attachments (including audio files), DMs, general-purpose message edits, and reactions are not supported.
