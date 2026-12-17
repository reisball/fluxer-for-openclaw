# Fluxer for OpenClaw

Chat with OpenClaw agents in Fluxer community channels and one-to-one DMs. One OpenClaw Gateway can run several bots across different Fluxer instances.

> A personal open-source project that connects Fluxer to OpenClaw. It is maintained independently of both projects.

## Getting started

Install from [ClawHub](https://clawhub.ai/reisball/plugins/fluxer-for-openclaw) on a Gateway with an existing agent.

```sh
openclaw plugins install clawhub:@reisball/fluxer-for-openclaw
```

[Connect your first bot](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/setup.md) to test a reply in one channel. The guide covers the Fluxer invitation, token, OpenClaw binding and first mention.

### Compatibility

- Use a stable **OpenClaw** release from `2026.11.12` onward. See [package metadata](package.json) for supported prereleases and the [CI matrix](.github/workflows/verify.yml) for tested versions.
- **Node.js** must be `24.16.0` or later in the 24.x series, or `26.1.0` or later.

### Install from an archive

Download the `.tgz` file from [GitHub Releases](https://github.com/reisball/fluxer-for-openclaw/releases) and install it by path.

```sh
openclaw plugins install ./path/to/downloaded-plugin.tgz
```

## Features

| I want to… | Guide |
| --- | --- |
| Choose which bot and agent answer | [Accounts and bindings](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/configuration.md#connect-accounts-and-route-them-to-agents) |
| Restrict communities, channels and senders | [Access and mentions](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/configuration.md#limit-community-access-and-mentions) |
| Allow DMs or contact someone first | [Incoming DMs](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/configuration.md#admit-one-to-one-dms) · [Start a DM](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/configuration.md#start-a-dm-by-user-id) |
| Vary reply links or status cards for DMs, communities, channel types, categories or channels | [Inherit chat behavior](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/configuration.md#inherit-chat-behavior) |
| Use `/new`, `/status`, `/stop` or select a model | [Commands and reaction menus](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/configuration.md#grant-commands-and-use-reaction-menus) |
| Link replies, stream answers continuously or in blocks or show OpenClaw progress cards with plans, tools and assistant notes | [Reply settings](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/configuration.md#choose-reply-links-quoted-text-and-status-cards) · [Live status cards](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/configuration.md#live-status-cards) |
| Share files or transcribe and send voice notes | [Attachments](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/configuration.md#send-and-receive-files) · [Voice](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/configuration.md#use-voice-notes-and-transcripts) |
| Acknowledge incoming messages or show progress with emoji | [Automatic message reactions](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/configuration.md#automatic-message-reactions) |
| Send a ping, reaction or community sticker | [User mentions](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/configuration.md#explicit-outbound-user-mentions) · [Reactions](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/configuration.md#react-to-a-community-message) · [Stickers](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/configuration.md#send-and-receive-community-stickers) |
| List, pin or unpin community messages | [Pinned messages](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/configuration.md#pinned-messages) |
| Troubleshoot a silent bot | [Trace a missing reply](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/configuration.md#trace-a-missing-reply) |

See the [plugin reference](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/configuration.md) for defaults and examples. If you’re reading the package listing, [browse the guides on GitHub](https://github.com/reisball/fluxer-for-openclaw/tree/main/docs). Check [release notes](https://github.com/reisball/fluxer-for-openclaw/blob/main/CHANGELOG.md) for your version.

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
