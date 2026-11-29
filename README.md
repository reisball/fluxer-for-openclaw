# OpenClaw Fluxer

A native, text-only OpenClaw channel for Fluxer communities. It connects through the Fluxer gateway, routes to an existing OpenClaw agent with a standard binding, and sends linked replies without a separate bridge process.

- One explicitly configured community and channel, on hosted or self-hosted Fluxer.
- Human bot mentions and replies to the bot trigger a turn. Other messages and DMs do not.
- Stable Fluxer author IDs and native message references reach OpenClaw independently of the display name.
- Automatic replies reference the triggering message, with typing signals while the turn is running. The OpenClaw `message` tool can send text to the configured channel.

## Getting started

Requires Node.js 22.16+ and an OpenClaw SDK compatible with 2026.11.12. Build and test with Node.js 24:

```sh
npm ci --legacy-peer-deps
npm test
npm run build
npm pack
```

See the [setup and parallel test guide](docs/setup.md) for configuration, target binding, logging, and live acceptance. This is an initial candidate; live interoperability and future OpenClaw releases are not guaranteed. Attachments, DMs, message edits, and reactions are not supported.
