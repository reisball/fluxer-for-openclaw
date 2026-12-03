# Set up Fluxer for OpenClaw

1. Install the plugin following the [README](../README.md#getting-started).
2. **Bot installation in Fluxer:** Create a Fluxer bot and add it separately to each community you want it to serve. Keep the bot private unless you intend to let others add it. Without a community filter, every community where the bot can read messages and has a matching binding can reach the same configured agent and its available tools. If you make the bot public, set `guildIds` to the communities you trust.
3. **Channel permissions in Fluxer:** Let the bot view the channels it should use and send messages there. To send attachments or voice messages, also grant **Attach Files**.
4. Set `FLUXER_BOT_TOKEN` in the OpenClaw Gateway's protected environment.
5. Merge this example into your OpenClaw configuration. Replace the origin with your Fluxer HTTPS URL (no path) and `example-agent` with an existing agent ID. The OpenClaw binding selects the agent for the channel account; it does not grant Fluxer permissions. If an existing binding has `match.guildId`, remove that field to route all communities allowed by the plugin to this agent, or keep one binding per intended community. Adding IDs to `guildIds` does not broaden a guild-scoped binding.

```json
{
  "plugins": { "entries": { "fluxer-for-openclaw": { "enabled": true } } },
  "channels": {
    "fluxer-for-openclaw": {
      "enabled": true,
      "origin": "https://fluxer.example",
      "agentId": "example-agent"
    }
  },
  "bindings": [
    {
      "agentId": "example-agent",
      "match": {
        "channel": "fluxer-for-openclaw",
        "accountId": "default"
      }
    }
  ]
}
```

Apply the config and send a text message in Fluxer. The bot should answer with a linked reply. If it does not, check `openclaw channels status` and the Gateway logs. Set `logLevel` to `"debug"` in the channel config for more detail.

## Optional plugin routing filters

By default, the plugin does not filter community messages by community, channel, or sender. These settings go under `channels.fluxer-for-openclaw`. They narrow plugin routing; they do not install the bot, grant permissions, or change who can post in Fluxer.

```json
{
  "guildIds": ["123456789012345678", "123456789012345679"],
  "channels": {
    "234567890123456781": { "requireMention": true },
    "234567890123456782": {}
  },
  "channelAllowFrom": {
    "234567890123456781": ["345678901234567891", "345678901234567892"]
  }
}
```

- **Communities:** `guildIds` matches any listed community ID. `guildId` still limits routing to one community. If both are set, the community must match both.
- **Channels:** `channels` matches any listed channel ID (the object keys). `channelId` still limits routing to one channel and cannot be used with `channels`.
- **Senders (incoming only):** `channelAllowFrom` matches any sender ID listed for that community channel. Omit a channel from this map to leave its senders unrestricted by this setting. Setting this map does not add a channel filter and does not limit where the bot can send. It matches the message's exact channel ID, not a parent channel: threads or forum posts with their own ID do not inherit the parent's sender list. If the bot should only respond in explicitly approved channels, pair the sender map with `channels` (or `channelId`) so other IDs are excluded.

IDs are exact strings, not names or wildcards. Every applicable filter must match. An empty `guildIds` list or `channels` map matches nothing; an empty sender list blocks all inbound messages in that channel. Community and channel filters also apply to explicit outbound sends. The plugin verifies that the destination is an accessible community channel in Fluxer even without configured allowlists.

## When the bot responds

With the basic setup (no optional filters or mention settings), the bot can respond to human messages without a mention. Existing mention rules still apply: `channelId` makes human mentions required by default; set `requireMention` explicitly to override that default. A `channels` entry can override the account-wide rule for its channel. When mentions are required, a mention or a reply to the bot counts. Other bots still need `botAllowFrom` and, by default, must mention or reply to the bot. OpenClaw command authorization is unchanged.

## Optional configuration for 0.2.0

The basic setup above does not require these settings. To try the new options, merge the keys you want into your existing `channels.fluxer-for-openclaw` entry; keep your bot, agent, and binding settings.

```json
{
  "channels": {
    "fluxer-for-openclaw": {
      "replyToMode": "first",
      "includeReplyContext": true,
      "showVoiceTranscript": true,
      "voiceTranscriptReply": false,
      "inboundAttachments": { "maxCount": 4, "maxFileBytes": 8388608 },
      "outboundAttachments": { "maxCount": 4, "maxFileBytes": 8388608 }
    }
  }
}
```

This example links the first automatic reply, lets the agent see eligible quoted text, posts visible voice transcripts separately, and limits incoming and outgoing attachments to four files of up to 8 MiB each. Set `voiceTranscriptReply` to `true` to link a transcript to the original recording without changing how the agent replies. Enable `showVoiceTranscript` only if transcripts should be visible to everyone who can read the conversation.

See [reply references](#reply-references-and-context), [attachment limits](#attachment-limits), and [outbound deadlines](#outbound-attachment-deadlines) for defaults and other values.

## Features and options

Settings below go under `channels.fluxer-for-openclaw`.

- **Text:** To send text with OpenClaw's `message` tool, use `channel: "fluxer-for-openclaw"` and `target: "fluxer-for-openclaw:<channel-id>"`.
- **Receiving attachments:** Images and other files share the [inbound attachment limits](#attachment-limits). Downloads use original attachment links on the configured Fluxer origin, or the pinned media host for official Fluxer Cloud. If an attachment can’t be read, the bot posts one short explanation in Fluxer and still processes any caption and usable attachments. If there is nothing usable, only the notice is sent. Standard channel and mention rules still apply. The adapter streams each accepted file directly into OpenClaw’s media store; format recognition, extraction, and model limits are separate from transport.
- **Sending attachments:** Use automatic replies or the `message` tool with `media`. Optional text is a caption. The `message` tool can also send files in separate posts. Generic files use the safe filename supplied by OpenClaw's media loader (automatically staged filenames may be sanitized). OpenClaw's media access policy and the Fluxer instance's upload rules still apply.
- **Voice:** Incoming native Fluxer recordings (WAV or M4A) use OpenClaw's configured audio transcription. To send a native voice note, use `message` with `media` and `asVoice: true` and provide a 16-bit PCM WAV file. Automatic spoken replies require an OpenClaw TTS provider that outputs PCM WAV.
- **Visible voice transcripts:** Set `showVoiceTranscript: true` to show the same machine-generated transcript the agent receives, as a regular post prefixed with 📝 by default. Set `voiceTranscriptReply: true` to link each transcript post to the original voice message instead. This does not consume an automatic reply slot. It is off by default. Only voice messages that pass the channel's normal access and mention rules and produce a non-empty transcript are displayed. The transcript is visible to everyone who can read that conversation and does not ping anyone. If posting fails while the channel is active, the agent still receives the transcript.
- **Status cards:** Off by default. Set `statusCard` to `"plain"`, `"icons"`, or `"detailed"` to show elapsed time and tool activity in a temporary message. Detailed mode adds progress when OpenClaw supplies it for the channel. Set `statusCardMaxToolRows` to 1–12 (default 5). The short summary is on when cards are enabled and appends to the last text reply when possible. Set `statusCardSummary: false` to turn it off or `statusCardSummaryPlacement: "reply"` for a separate reply. The detailed recap is off unless `statusCardRecap` is enabled.

### Reply references and context

Set these independent options under `channels.fluxer-for-openclaw`:

| Option | Behavior |
| --- | --- |
| `replyToMode: "off"` | Post automatic replies without a Fluxer reply reference. |
| `replyToMode: "first"` | Link only the first successfully sent automatic post in each turn to the triggering message. |
| `replyToMode: "all"` | Link every automatic post in the turn, including text chunks and media caption continuations, to the triggering message. |
| `includeReplyContext: true` | Give the agent the text of a validated same-channel reply target as untrusted context, only when Fluxer already supplies it. Off by default. |

Omitting `replyToMode` keeps the previous behavior: text chunks and the initial attachment or voice post link to the triggering message, but media caption continuations are ordinary posts. Status cards, their summaries, adapter-generated error notices, and explicit `message` tool references are unchanged; they do not consume the first automatic reply slot.

When the agent sends a voice note explicitly through the `message` tool, `replyToMode` does not apply; pass the original message ID as `replyTo` to link the note. In normal use, a voice response may be sent without that link even with `replyToMode: "first"`. See [issue #67](https://github.com/reisball/fluxer-for-openclaw/issues/67).

Quoted context never fetches the original or includes its attachments. Text from bots outside `botAllowFrom` is omitted, except for the connected bot itself. The sender filter applies to the message that triggers a turn, not to the author of quoted text. Missing or ineligible text does not change the reply ID, mention checks, or bot-reply detection.

### Attachment limits

Set these optional integers under `channels.fluxer-for-openclaw.inboundAttachments` or `channels.fluxer-for-openclaw.outboundAttachments`. Both directions have the same defaults and can be configured independently.

| Setting | Default | Range |
| --- | ---: | ---: |
| `maxCount` | 50 | 1–50 |
| `maxFileBytes` | 50,000,000 (50 MB) | 1–500,000,000 |
| `maxTotalBytes` | 200,000,000 (200 MB) | 1–500,000,000 |

For example, to accept up to four files and allow a single file as large as 8 MiB:

```json
"inboundAttachments": { "maxCount": 4, "maxFileBytes": 8388608 }
```

The limits are inclusive. `maxFileBytes` must not exceed `maxTotalBytes`, including when one value is left at its default. If you set a total below 50 MB, also set the per-file limit to that total or less. If an incoming message exceeds a limit, the plugin replies in Fluxer with the limits and does not forward the message to the agent. Valid attachments are processed in message order; bytes read from rejected responses still count toward the shared budget. If a response exceeds its declared size, the adapter cancels it without retaining the excess chunk.

These are local limits on metadata, transfer, and disk usage, not Fluxer upload allowances. The adapter examines at most the first 50 attachment entries and uses one ten-second deadline per message for downloading and saving them. Files stream to disk one at a time; the OpenClaw SDK publishes only completed files and removes temporary files after a failed transfer. [Fluxer Cloud](https://fluxer.com/plutonium) caps uploads at 25 MB per file for free accounts and 500 MB for Plutonium accounts, so a 29 MB attachment cannot be uploaded through a free Cloud account. Self-hosted instances enforce their own upload rules. OpenClaw’s extraction, media-understanding, and model limits still apply after receipt. Neither limit changes native voice messages.

### Outbound attachment deadlines

Automatic replies and the `message` tool both use these optional integer settings under `channels.fluxer-for-openclaw.outboundAttachments`:

| Setting | Default | Range |
| --- | ---: | ---: |
| `preparationTimeoutSeconds` | 300 | 1–2,147,483 |
| `uploadBaseTimeoutSeconds` | 30 | 1–2,147,483 |
| `assumedUploadBitsPerSecond` | 2,000,000 (2 Mbit/s) | 1–9,007,199,254,740,991 |

Preparation has one deadline for the entire batch, not one per file. The adapter stages validated files in a private temporary directory and then makes a single upload attempt. The upload deadline is the base time plus the total attachment bytes × 8 ÷ assumed bits per second (rounded up to a millisecond and capped at Node's timer ceiling, about 24.9 days). With defaults, 200 MB (200,000,000 bytes) gets 830 seconds for upload. The assumed rate is a timeout calculation, not a measured speed or a bandwidth throttle. Lower it if uploads need more time on a slower connection.

Fluxer still enforces its own upload rules and can reject a batch that fits the local limits. If an automatic attachment reply fails while the channel is active, the adapter attempts to post a short notice rather than sending the original caption by itself. It does not send a notice on shutdown. The explicit `message` tool returns an error instead. If Fluxer does not confirm delivery, including when a send is cancelled after upload has started, check the destination before trying again; the adapter does not retry the attachment POST. These settings do not affect inbound attachments, text-only messages, or native voice messages.
