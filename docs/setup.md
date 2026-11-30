# Set up Fluxer for OpenClaw

1. Install the plugin following the [README](../README.md#getting-started).
2. Create a Fluxer bot and add it to your community. Allow it to view the channels it should use and send messages. To send images or voice messages, also grant **Attach Files**.
3. Set `FLUXER_BOT_TOKEN` in the OpenClaw Gateway's protected environment.
4. Merge this example into your OpenClaw configuration. Replace the origin with your Fluxer HTTPS URL (no path), the guild ID with your community ID, and `example-agent` with an existing agent ID.

```json
{
  "plugins": { "entries": { "fluxer-for-openclaw": { "enabled": true } } },
  "channels": {
    "fluxer-for-openclaw": {
      "enabled": true,
      "origin": "https://fluxer.example",
      "guildId": "123456789012345678",
      "agentId": "example-agent"
    }
  },
  "bindings": [
    {
      "agentId": "example-agent",
      "match": {
        "channel": "fluxer-for-openclaw",
        "accountId": "default",
        "guildId": "123456789012345678"
      }
    }
  ]
}
```

Apply the config and send a message in Fluxer. The bot should reply to that message. If it does not, check `openclaw channels status` and the Gateway logs. Set `logLevel` to `"debug"` in the channel config for more detail.

## Features and options

Settings below go under `channels.fluxer-for-openclaw`.

- **Text:** The bot responds in accessible community channels without a mention by default. Use `channels` to allow specific channel IDs, `requireMention: true` to require a mention or reply to the bot, and `botAllowFrom` to accept specific other bots. To send text with OpenClaw's `message` tool, use `channel: "fluxer-for-openclaw"` and `target: "fluxer-for-openclaw:<channel-id>"`.
- **Images:** Receive PNG, JPEG, and WebP images with a compatible OpenClaw model (3 images, 5 MiB each, 10 MiB total). Send these formats in automatic replies or with `message` using `media`; optional text appears as a caption. Automatic replies can attach up to 10 files in one post, with a combined limit of 10 MiB or the instance limit, whichever is lower. The `message` tool can send multiple files as separate posts.
- **Voice:** Incoming native Fluxer recordings (WAV or M4A) use OpenClaw's configured audio transcription. To send a native voice note, use `message` with `media` and `asVoice: true` and provide a 16-bit PCM WAV file. Automatic spoken replies require an OpenClaw TTS provider that outputs PCM WAV.
- **Status cards:** Off by default. Set `statusCard` to `"plain"`, `"icons"`, or `"detailed"` to show elapsed time and tool activity in a temporary message. Detailed mode adds progress when OpenClaw supplies it for the channel. Set `statusCardMaxToolRows` to 1–12 (default 5). The short summary is on when cards are enabled and appends to the last text reply when possible. Set `statusCardSummary: false` to turn it off or `statusCardSummaryPlacement: "reply"` for a separate reply. The detailed recap is off unless `statusCardRecap` is enabled.
