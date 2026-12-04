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

By default, the plugin does not filter community messages by community, channel, or sender. Put these settings under `channels.fluxer-for-openclaw` for the default account, or under its `accounts.<id>` entry for a named bot. They narrow plugin routing; they do not install the bot, grant permissions, or change who can post in Fluxer.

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

IDs are exact strings, not names or wildcards. Every applicable filter must match. An empty `guildIds` list or `channels` map matches nothing; an empty sender list blocks all inbound messages in that channel. Community and channel filters also apply to explicit community sends. The plugin verifies that the destination is an accessible community channel in Fluxer even without configured allowlists.

## When the bot responds

With the basic setup (no optional filters or mention settings), the bot can respond to human messages without a mention. Existing mention rules still apply: `channelId` makes human mentions required by default; set `requireMention` explicitly to override that default. A `channels` entry can override the account-wide rule for its channel. When mentions are required, a mention or a reply to the bot counts. Other bots still need `botAllowFrom` and, by default, must mention or reply to the bot. OpenClaw command authorization is unchanged.

## Multiple bots on one Gateway

Use a named account for each bot. Each entry has its own full set of Fluxer
options, including origin, community and channel settings, reply behavior,
attachments and logging. Entries do not inherit settings or credentials from the
flat legacy account or from each other.

In this example, `FLUXER_SUPPORT_TOKEN` and `FLUXER_LAB_TOKEN` are set in the
Gateway's protected environment and referenced through OpenClaw's native
SecretRefs. Create and invite both bots in Fluxer first. The accounts can use the
same instance or different instances.

```json
{
  "plugins": { "entries": { "fluxer-for-openclaw": { "enabled": true } } },
  "channels": {
    "fluxer-for-openclaw": {
      "accounts": {
        "support": {
          "enabled": true,
          "origin": "https://fluxer.example",
          "guildId": "123456789012345678",
          "requireMention": true,
          "replyToMode": "first",
          "token": { "source": "env", "provider": "default", "id": "FLUXER_SUPPORT_TOKEN" }
        },
        "lab": {
          "enabled": true,
          "origin": "https://fluxer-lab.example",
          "guildId": "987654321098765432",
          "requireMention": false,
          "replyToMode": "off",
          "token": { "source": "env", "provider": "default", "id": "FLUXER_LAB_TOKEN" }
        }
      }
    }
  },
  "bindings": [
    {
      "agentId": "support-agent",
      "match": {
        "channel": "fluxer-for-openclaw",
        "accountId": "support",
        "guildId": "123456789012345678"
      }
    },
    {
      "agentId": "lab-agent",
      "match": { "channel": "fluxer-for-openclaw", "accountId": "lab" }
    },
    {
      "agentId": "qa-agent",
      "match": {
        "channel": "fluxer-for-openclaw",
        "accountId": "lab",
        "peer": { "kind": "channel", "id": "987654321098765433" }
      }
    }
  ]
}
```

OpenClaw chooses the agent using its native binding precedence: a matching
channel binding takes precedence over a community or account binding. Messages
without a matching binding are ignored. Put the actual Fluxer channel ID in the
binding, not an account-prefixed ID. Named accounts keep separate channel
sessions even if they route to the same agent or the channel IDs match. This
also means named accounts do not use `session.groupScope: "main"` to share
community conversation history. For the flat account, scheduled sends and
`openclaw agent --deliver` use the matching binding's session scope where the
destination identifies that binding. Without a single known community, the
planner uses the known account and channel; a community-specific binding may
therefore select a different history for inbound messages.

Automatic replies use the bot that received the message. For an explicit
`message` send, specify `channel: "fluxer-for-openclaw"`, the intended
`accountId` (for example `"lab"`), and the destination Fluxer channel ID.
An unavailable or disallowed account or destination is rejected; the adapter
does not try another bot. The plugin checks that the destination is an
accessible community channel using the selected bot's credentials, and
applies that bot's configured community and channel filters.

The name `default` is reserved for the flat single-bot configuration shown
above. Only that account uses `FLUXER_BOT_TOKEN`. Use `enabled` inside each
named account to enable or disable that bot. Leave root-level `enabled` unset
to run only named bots. Setting it to `false` disables **every** Fluxer bot.
Each bot on the same Fluxer origin needs a distinct token. If there is only one
named bot and no flat bot, OpenClaw uses that bot for gateway lifecycle
operations without an account ID. With several named bots, specify the ID.

## Optional configuration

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

### Plugin settings reference

Configure the flat bot at `channels.fluxer-for-openclaw`. For a named bot, put its settings under `accounts.<id>` instead: named bots do not inherit the flat bot’s options. These are **channel settings**, not keys for `plugins.entries`.

| Setting | Default or allowed values | What it controls |
| --- | --- | --- |
| `enabled` | Set to `true` for each active bot | At the root, `false` disables all accounts. |
| `origin`, `agentId` | Required for an active account | Fluxer HTTPS origin and configured OpenClaw agent. See [bindings and account examples](#multiple-bots-on-one-gateway). |
| `accounts`, `token` | Named bots only | Map an account ID to its bot configuration. Each named bot needs its own token; the flat bot uses `FLUXER_BOT_TOKEN`. |
| `guildId`, `guildIds` | Unset | Allow one community or a list of communities. Use one form, not both. |
| `channelId`, `channels`, `channelAllowFrom` | Unset | Restrict channels, override mentions per channel with `channels.<id>.requireMention`, or restrict human senders by channel. [Filter examples](#optional-plugin-routing-filters). |
| `requireMention` | True when `channelId` is set; otherwise false | Require a mention or reply to the bot from human senders in community channels. |
| `botAllowFrom`, `botRequireMention` | Empty list; true | Allow only listed bots to address this bot. By default they must also mention or reply to it. |
| `botLoop` | `maxEvents: 12`, `windowSeconds: 60`, `cooldownSeconds: 60` | Bound repeated bot-to-bot messages and set the cooldown. |
| `dmPolicy`, `allowFrom` | `disabled`; empty list | Choose `disabled`, `pairing`, `allowlist` or `open`. Follow the [DM setup](#direct-messages) for the corresponding sender rules. |
| `replyToMode`, `includeReplyContext` | Mode unset; context false | Choose `off`, `first` or `all` for automatic reply links. Unset is **not** the same as off. Quoted text is a separate option; see [reply behavior](#reply-references-and-context). |
| `statusCard`, `statusCardReply` | `off`; false | Choose `plain`, `icons` or `detailed` to show a temporary tool card. Enable the reply link to attach it to the triggering message. |
| `statusCardSummary`, `statusCardSummaryPlacement` | true; `append` | With cards enabled, append the short summary to the last text reply when possible, or choose `reply` for a separate reply. |
| `statusCardRecap`, `statusCardMaxToolRows` | false; 5 (1–12) | Enable a detailed recap or change the maximum number of tool rows. |
| `showVoiceTranscript`, `voiceTranscriptReply` | Both false | Publish the incoming voice transcript; optionally link that post to the recording. |
| `captionedFinalText`, `voiceMediaLoadTimeoutSeconds` | false; 15 seconds | Post final text separately after an automatic spoken reply (excludes ACP); set the deadline for loading outbound voice media. |
| `inboundAttachments`, `outboundAttachments` | 50 files, 50 MB each, 200 MB total per direction | Set `maxCount`, `maxFileBytes` and `maxTotalBytes` independently. See [limits](#attachment-limits) and the outbound-only [deadline settings](#outbound-attachment-deadlines). |
| `logLevel` | `info` | Choose `debug`, `info`, `warn` or `error` for plugin logging. |

## Features and options

Settings below go under `channels.fluxer-for-openclaw` for the default bot, or under `channels.fluxer-for-openclaw.accounts.<id>` for a named bot.

- **Text:** To send text with OpenClaw's `message` tool, use `channel: "fluxer-for-openclaw"` and `target: "fluxer-for-openclaw:<channel-id>"`.
- **Receiving attachments:** Images and other files share the [inbound attachment limits](#attachment-limits). Downloads use original attachment links on the configured Fluxer origin, or the pinned media host for official Fluxer Cloud. If an attachment can’t be read, the bot posts one short explanation in Fluxer and still processes any caption and usable attachments. If there is nothing usable, only the notice is sent. Standard channel and mention rules still apply. The adapter streams each accepted file directly into OpenClaw’s media store; format recognition, extraction, and model limits are separate from transport.
- **Sending attachments:** Use automatic replies or the `message` tool with `media`. Optional text is a caption. The `message` tool can also send files in separate posts. Generic files use the safe filename supplied by OpenClaw's media loader (automatically staged filenames may be sanitized). OpenClaw's media access policy and the Fluxer instance's upload rules still apply.
- **Voice:** Incoming native Fluxer recordings (WAV or M4A) use OpenClaw's configured audio transcription. To send a native voice note, use `message` with `media` and `asVoice: true` and provide an audio file. Native voice and automatic spoken replies accept WAV, Ogg/Opus, WebM/Opus, MP3, and AAC (in M4A or as an AAC file). Compatible 16-bit PCM WAV is sent as-is. Other accepted formats require system FFmpeg (`ffmpeg` and `ffprobe`) and are converted to WAV on the Gateway. Raw PCM and video aren't accepted as voice notes. The original source and the converted WAV must fit Fluxer's byte limit, and the final WAV must also fit its duration limit. If preparation fails, no native voice note is uploaded. Ordinary file attachments aren't converted.
- **Final spoken reply text:** Set `captionedFinalText: true` on a bot to post the final text as a standalone message after an automatic final voice reply. Off by default. Fluxer does not support putting text inside a native voice message. For eligible turns, visible text is held until the final reply; the text is sent on its own if no voice is produced or Fluxer cannot prepare the audio for upload. Explicit voice sends and incoming transcripts are unaffected. ACP sessions are excluded: this option does not change ACP streaming or guarantee voice-before-text ordering there.
- **Native voice media load timeout:** Set `voiceMediaLoadTimeoutSeconds` for the default bot or under `accounts.<id>` for a named bot. It defaults to 15 seconds and accepts whole seconds from 1 to 2,147,483. This limits how long the adapter waits to read or download the source audio for explicit native voice sends and automatic spoken replies. A load timeout prevents the voice upload. It does not change TTS synthesis, audio conversion, upload, or ordinary attachment timeouts. Named bots do not inherit the default bot’s setting.
- **Visible voice transcripts:** Set `showVoiceTranscript: true` to show the same machine-generated transcript the agent receives, as a regular post prefixed with 📝 by default. Set `voiceTranscriptReply: true` to link each transcript post to the original voice message instead. This does not consume an automatic reply slot. It is off by default. Only voice messages that pass the channel's normal access and mention rules and produce a non-empty transcript are displayed. The transcript is visible to everyone who can read that conversation and does not ping anyone. If posting fails while the channel is active, the agent still receives the transcript.
- **Status cards:** Off by default. Set `statusCard` to `"plain"`, `"icons"`, or `"detailed"` to show elapsed time and tool activity in a temporary standalone message. Set `statusCardReply: true` to restore the previous behavior of replying to the original message without pinging its author; this does not change final replies or summaries. Detailed mode adds progress when OpenClaw supplies it for the channel. Set `statusCardMaxToolRows` to 1–12 (default 5). The short summary is on when cards are enabled and appends to the last text reply when possible. Set `statusCardSummary: false` to turn it off or `statusCardSummaryPlacement: "reply"` for a separate reply. The detailed recap is off unless `statusCardRecap` is enabled.

### Reply references and context

Set these independent options in the chosen account:

| Option | Behavior |
| --- | --- |
| `replyToMode: "off"` | Post automatic replies without a Fluxer reply reference. |
| `replyToMode: "first"` | Link only the first successfully sent automatic post in each turn to the triggering message. |
| `replyToMode: "all"` | Link every automatic post in the turn, including text chunks and media caption continuations, to the triggering message. |
| `includeReplyContext: true` | Give the agent the text of a validated same-channel reply target as untrusted context, only when Fluxer already supplies it. Off by default. |

Omitting `replyToMode` keeps the previous behavior: text chunks and the initial attachment or voice post link to the triggering message, but media caption continuations are ordinary posts. Status cards, their summaries, adapter-generated error notices, and explicit `message` tool references are unchanged; they do not consume the first automatic reply slot.

When the agent sends a voice note explicitly through the `message` tool, `replyToMode` does not apply; pass the original message ID as `replyTo` to link the note. In normal use, a voice response may be sent without that link even with `replyToMode: "first"`. See [issue #67](https://github.com/reisball/fluxer-for-openclaw/issues/67). Separately, Fluxer can show `0:00` on an outbound native voice note until playback starts; the audio still plays ([issue #62](https://github.com/reisball/fluxer-for-openclaw/issues/62)).

Quoted context never fetches the original or includes its attachments. Text from bots outside `botAllowFrom` is omitted, except for the connected bot itself. The sender filter applies to the message that triggers a turn, not to the author of quoted text. Missing or ineligible text does not change the reply ID, mention checks, or bot-reply detection.

### Direct messages

One-to-one DMs are **off by default**. Fluxer still controls whether someone can
open and send a DM to the bot. To enable them in OpenClaw, set `dmPolicy` under
the chosen bot's settings and add a direct binding to the intended agent.
Keep the existing community settings and bindings.

For example, to allow one Fluxer user, add these settings to the existing channel
configuration:

```json
{
  "dmPolicy": "allowlist",
  "allowFrom": ["234567890123456789"]
}
```

Append this entry to the existing top-level `bindings` array, replacing the
example user ID and agent ID. Replace `"default"` with the account ID for a named bot:

```json
{
  "agentId": "fluxer-agent",
  "match": {
    "channel": "fluxer-for-openclaw",
    "accountId": "default",
    "peer": { "kind": "direct", "id": "234567890123456789" }
  }
}
```

Use a direct-peer binding for each known sender, or omit `peer` for an
account-wide binding when enabling pairing or open access for unknown senders.
A binding with only a community ID does not match DMs. Account-wide bindings
also affect routing for community messages that have no more specific binding.

- `"disabled"`: Ignore all DMs.
- `"pairing"`: A new sender receives an OpenClaw pairing code in the same DM.
  Approve it on the Gateway with
  `openclaw pairing approve fluxer-for-openclaw <code>` (add
  `--account <id>` for a named bot; approvals are account-specific). The sender can then
  send a new DM. If no command owner is configured, the CLI also makes the
  first approved sender a command owner. Set `commands.ownerAllowFrom` to
  your intended owner before approving a sender who should get DM access only.
- `"allowlist"`: Only the configured user IDs may reach the agent.
- `"open"`: Accept any sender Fluxer permits to DM the bot; set
  `"allowFrom": ["*"]` explicitly.

When switching from `"open"` to `"pairing"`, remove `"*"` from `allowFrom`.
For a restricted `"allowlist"`, replace it with specific Fluxer user IDs.
Changing only `dmPolicy` does not restrict DMs while the wildcard remains.

DMs do not require a bot mention. Community membership and command permissions
do not grant DM access. Named bots always use per-account, per-peer DM sessions,
so the same sender talking to two bots does not share conversation history.
The flat default bot keeps the effective DM scope selected by OpenClaw, except
for `"main"` (including when the scope is unset or a binding selects `"main"`).
Those Fluxer DMs use the account-and-peer session that OpenClaw uses for native
DM tools, honoring configured identity links. They no longer continue the agent's
shared main transcript. That transcript remains in place; no history is copied.
This does not change other channels or community sessions. Automatic replies
stay in the inbound DM.
The `message` tool can also send text or attachments to the current admitted
1:1 DM through the same bot. If supplying `replyTo`, use the triggering message
ID. Fluxer verifies the conversation and recipient; no community allowlist is
required. The reply authority is local to the running bot account. Sends that
require restart-safe queue persistence, group DMs, and unsolicited outbound
DMs are not supported. A deferred completion after the original inbound turn
has ended cannot use the original turn’s reply authority. If Fluxer identifies
the target as a 1:1 DM but the send has no reply authority, the plugin rejects
it before dispatch rather than retrying it. See [deferred DM delivery (#82)](https://github.com/reisball/fluxer-for-openclaw/issues/82).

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

### Session status and settings

Authorized users can type `/status` to show the current session status without opening a menu.
Use `/stop` in the same Fluxer conversation to interrupt its currently running
turn without waiting for it to finish. The same native OpenClaw command grants
and configured mention rules apply; a DM must also be admitted by its DM policy.
Only the current Fluxer dispatch is cancelled, not other work in a shared
session. OpenClaw-recognized stop phrases (such as `stop` or `/stop.`) follow the
same rules. A stop sent while that conversation is idle does not affect a later turn.

#### Reaction menus

Enable OpenClaw text commands and grant command access to the intended Fluxer
users by ID. Access to chat alone does not grant command access. This is a
native command grant, not a menu-only permission.

```json
{
  "commands": {
    "text": true,
    "allowFrom": {
      "fluxer-for-openclaw": ["YOUR_FLUXER_USER_ID"]
    }
  }
}
```

Bare user IDs work when all configured Fluxer accounts use the same origin.
If they span multiple origins, including disabled accounts, use
`ACCOUNT_ID:USER_ID` in
`commands.allowFrom["fluxer-for-openclaw"]`, for example
`["work-bot:234567890123456789", "default:345678901234567890"]`.
Use `default` for the top-level bot and the account key for a named bot.
The same rule applies to the global fallback `commands.allowFrom["*"]`:
a bare Fluxer user ID does not grant command access in a multi-origin setup.
For explicit Fluxer owners in `commands.ownerAllowFrom`, include the channel
prefix: `fluxer-for-openclaw:ACCOUNT_ID:USER_ID`, for example
`"fluxer-for-openclaw:work-bot:234567890123456789"`. This global list uses the
first prefix as the channel identifier, so do not use an account-only prefix
there. Owner checks also apply to ordinary messages.
An explicit `"*"` **entry** still grants commands to any otherwise admitted
sender in its scope. These settings do not change the raw IDs used by the DM
`allowFrom` list or by pairing. If OpenClaw reloads its configuration while
a request is being prepared, the request may be dropped rather than sent with
stale permissions. Send the command again or reopen the menu.

In an allowed channel, use `/model` to choose a provider and then a model.
Pay attention to OpenClaw's route, billing, and sign-in information before
selecting a model. Use `/think`, `/reasoning`, or `/verbose` to choose a
setting. Menus show the current setting when known. React to the bot's
current menu message with the numbered emoji shown next to your choice.
The original requester can use each menu message once, within two minutes.
Use 9️⃣ and 🔟 to change pages when shown. An uninitialized session, an
unavailable model catalog, or a model route whose thinking levels cannot
be resolved ahead of time can fall back to OpenClaw's text command
response. If the catalog changes while you're choosing, reopen the menu.

Reopen a menu after resetting or replacing the session. Fluxer checks the
session again before applying a choice. For `/think`, `/reasoning` and
`/verbose`, a reset that happens between the last check and OpenClaw applying
the command can still make the setting land in the new session.
