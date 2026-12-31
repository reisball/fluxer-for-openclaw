<h1 align="center">Fluxer for OpenClaw</h1>


<p align="center">
  Chat with your OpenClaw agent in Fluxer channels and DMs, or talk to it in a voice room.<br>
  The plugin connects your OpenClaw Gateway to one or more bots on Fluxer Cloud or self-hosted instances.
</p>


<div align="center">

[![Verify on main](https://github.com/reisball/fluxer-for-openclaw/actions/workflows/verify.yml/badge.svg?branch=main)](https://github.com/reisball/fluxer-for-openclaw/actions/workflows/verify.yml)
[![Apache License 2.0](https://img.shields.io/badge/license-Apache%202.0-0969da)](https://github.com/reisball/fluxer-for-openclaw/blob/main/LICENSE)
[![GitHub Releases](https://img.shields.io/badge/GitHub-Releases-4641d9)](https://github.com/reisball/fluxer-for-openclaw/releases)

<blockquote>
  <p align="center">A personal open-source project that connects Fluxer to OpenClaw. It is maintained independently of both projects.</p>
</blockquote>

[Installation](#installation) · [Quick start](#quick-start) · [Documentation](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/README.md) · [Releases](https://github.com/reisball/fluxer-for-openclaw/releases)

</div>

## 🎙️ New in 0.6.0: Realtime Voice (experimental)

Talk to your agent in a Fluxer voice room. With **[Realtime Voice](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/media.md#realtime-voice-experimental)**, your microphone streams audio to an [OpenClaw Talk](https://docs.openclaw.ai/nodes/talk) provider as you speak, instead of waiting for a complete speech clip.

**The default voice mode stays the same.** Realtime Voice is an opt-in alternative, not a replacement. The default `stt-tts` mode still transcribes each speech clip, sends the text to your agent and can [read the reply aloud](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/media.md#replies-to-live-speech). Voice notes are unchanged.

To try Realtime Voice, configure a compatible provider and choose `agent-proxy` for agent-led replies or `bidi` for direct conversation with the provider. With GPT-Live, the provider decides when to consult the agent in either mode. [Provider behavior and costs vary](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/media.md#realtime-voice-experimental). Check the current mode with `@Bot /voice status`.

### More ways to use a voice room

These features also work without Realtime Voice:

- **[Multiple speakers](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/media.md#multiple-speakers-experimental)** — Each approved speaker can use [`@Bot /listen` and `@Bot /unlisten`](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/media.md#experimental-live-microphone-input-one-speaker) to control their own microphone. Everyone in the room can hear spoken replies. In the default mode, playback pauses when someone speaks.
- **[Hands-free calls](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/media.md#hands-free-voice-room)** — Have the bot join when someone enters. Automatic listening requires separate prior consent from each speaker. No meeting transcript is needed.
- **[Meeting transcripts](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/media.md#experimental-meeting-transcripts)** — Capture who said what without turning speech into agent instructions. Optionally show live text to everyone who can read the room chat.
- **[Screen sharing](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/media.md#share-a-new-browser-tab-in-a-voice-channel)** — Show a public page in a new OpenClaw browser tab at up to 1080p. Viewers see only that tab, not your desktop. The stream has no tab audio.
- **[Call duration](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/media.md#share-a-new-browser-tab-in-a-voice-channel)** — Stay in the conversation beyond 30 minutes or set a limit per bot.

<a name="features"></a>

## ✨ Features

- **[Accounts and routing](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/accounts.md)** — Use OpenClaw bindings to choose which agent answers for each bot, community or channel. Keep conversations separate across accounts and [public threads](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/accounts.md#public-threads).
- **[Access control](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/access-control.md)** — Set the plugin’s access rules for communities, channels and senders. Require mentions, enable OpenClaw DM pairing or allow specific users.
- **[Join greetings](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/behavior.md#community-join-greetings)** — Have your bot welcome new members in a channel, by DM or both. Use a fixed message or let your agent’s model write the greeting.
- **[Replies and progress](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/behavior.md)** — Follow your agent’s progress in a live card built from OpenClaw updates. Choose when the bot links replies to the original message and whether your agent sees quoted text.
- **[Commands](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/commands.md)** — Start a new OpenClaw session, check its status or switch models. Use `/stop` to request an interruption in the current chat. [Reaction menus](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/commands.md#reaction-menus) are on by default in community channels and one-to-one DMs, but unavailable in threads.
- **[Files and voice](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/media.md)** — Exchange files and voice notes with your agent. OpenClaw can transcribe incoming voice notes and turn your agent’s replies into speech.
- **[Message history](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/messaging.md#read-messages)** — Ask your agent to read recent messages, look up a message by ID or search Fluxer’s index in the current community text channel or one-to-one DM.
- **[Community tools](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/messaging.md)** — Ask your agent to mention people, react to messages, send stickers, manage pins or create and read polls. It can also look up channels, members, roles and bot permissions, or change the bot’s public status.

**Experimental features** (off by default)


<a name="requirements"></a>

## 📋 Requirements

- An OpenClaw Gateway with at least one configured agent.
- Node.js and OpenClaw releases that satisfy the [package requirements](https://github.com/reisball/fluxer-for-openclaw/blob/main/package.json).
- A Fluxer bot token and permission to view and send messages in a test channel.

<a name="installation"></a>

## 📦 Installation

Install the published plugin from [ClawHub](https://clawhub.ai/reisball/plugins/fluxer-for-openclaw).

```sh
openclaw plugins install clawhub:@reisball/fluxer-for-openclaw
```

If OpenClaw asks for capability consent, review the requested capabilities. If you agree, repeat the same command with `--accept-capabilities`.

<a name="getting-started"></a>

<a name="quick-start"></a>

## 🚀 Quick start

**Upgrading from any version before v0.5.0?** [Migrate manually](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/migration.md) before enabling this version. All bots now need a named account, an explicit token setting and a matching binding. Use the guides for your installed version.

1. [Create and invite the bot](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/setup.md#1-create-and-invite-the-bot). Give it **View Channel** and **Send Messages** in one trusted channel.
2. In an interactive terminal, run `openclaw channels add --channel fluxer-for-openclaw`. Choose **Quick setup**, connect the bot and select your agent and test channel. For multiple channels, direct messages or working cards, choose **Advanced setup**. See [the wizard and manual alternative](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/setup.md#2-connect-it-to-an-agent).
3. Run `openclaw config validate`, then start or restart the Gateway and check `openclaw channels status`.
4. In the test channel, select the bot from the mention picker and send **@Bot Hello!** With the example settings, your agent receives mentions and direct replies to the bot. A new message without a mention is ignored. DMs stay off.

<a name="documentation"></a>

## 📚 Documentation

[Documentation index](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/README.md) · [Setup](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/setup.md) · [Migration](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/migration.md) · [Known issues](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/known-issues.md)

For an installed plugin, use the guides in its `docs/` directory. You can also [browse the latest guides on GitHub](https://github.com/reisball/fluxer-for-openclaw/tree/main/docs).

See [Live status cards](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/live-status-cards.md), [approval requests](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/approvals.md), [destination lookup](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/messaging.md#find-a-destination-by-name) and [diagnostics](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/diagnostics.md).

<a name="build-from-source"></a>

## 🛠️ Build from source

```sh
npm ci --legacy-peer-deps
npm run lint
npm test
npm run build
npm run verify:package
npm pack
```

Continue with the [setup instructions](https://github.com/reisball/fluxer-for-openclaw/blob/main/docs/setup.md).

<a name="contributing"></a>

## 🤝 Contributing

See [Contributing](https://github.com/reisball/fluxer-for-openclaw/blob/main/CONTRIBUTING.md) for SDK tests and [the changelog](https://github.com/reisball/fluxer-for-openclaw/blob/main/CHANGELOG.md) for release history.

<a name="license"></a>

## ⚖️ License

[Apache License 2.0](https://github.com/reisball/fluxer-for-openclaw/blob/main/LICENSE)
