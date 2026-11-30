# Configure the Fluxer channel

1. Create a Fluxer bot in the target instance and add it to the community. Grant only the permissions needed to view the channel, read replies, send messages, and emit typing. For a parallel test, use a different bot and a separate channel from any existing integration.
2. Inject the bot token as `FLUXER_BOT_TOKEN` into the OpenClaw Gateway's protected environment. Do not paste it into OpenClaw JSON, logs, or the repository.
3. Install the built archive with `openclaw plugins install ./reisball-fluxer-0.1.0.tgz`. Enable the plugin and merge these entries into the existing config, respecting any existing plugin allowlist and bindings:

```json
{
  "plugins": { "entries": { "fluxer": { "enabled": true } } },
  "channels": {
    "fluxer": {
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
        "channel": "fluxer",
        "accountId": "default",
        "guildId": "123456789012345678"
      }
    }
  ]
}
```

Use the full HTTPS discovery origin (no path). On self-hosted instances, discovery must advertise the API and WebSocket on that same host and port; the official Fluxer cloud endpoints are also supported. Use actual numeric IDs as strings, and the ID of an existing agent in both places. The expected agent is a fail-closed check, not a separate agent configuration. Messages from each channel share the native OpenClaw conversation by default; the sender is separate on every turn. Anyone who can post in an enabled channel can address the agent; configure its permissions for that audience. The integration does not mark Fluxer users as OpenClaw operators or authorize OpenClaw chat commands.

After applying the config with your normal Gateway workflow, use `openclaw channels status` and check the Gateway logs. The plugin writes JSON events through the Gateway logger, with UTC timestamp, level, service, account and event. `channels.fluxer.logLevel` accepts `debug`, `info` (default), `warn` and `error`. Example:

```json
{"timestamp":"2026-01-01T12:00:00.000Z","level":"info","service":"openclaw-fluxer","accountId":"default","event":"gateway_ready"}
```

`channel_start_failed`, `agent_binding_missing_or_mismatched` and `reply_delivery_failed` distinguish the main failure stages. Logs do not contain tokens, raw payloads, or usernames.

## Community and bot policy

- `requireMention`: defaults to `false` for community-wide configurations. Set `true` to require a mention or reply to the bot from humans.
- `channels`: optional allowlist keyed by Fluxer channel ID. Each entry can override `requireMention` for humans. Omitting the map allows every accessible channel in the configured community; an empty map allows none.
- Legacy `channelId`: retains single-channel behavior and defaults to requiring a mention. Do not combine it with `channels`. To migrate to community-wide defaults, remove it and change the binding from the channel peer to the configured `guildId`.
- `botAllowFrom`: exact Fluxer bot IDs, empty by default. Self messages and webhooks never trigger a response.
- `botRequireMention`: defaults to `true` independently of the human policy. An allowed bot can mention Friday or reply to it. Set `false` to accept its unaddressed messages as well.
- `botLoop`: optional `maxEvents` (12), `windowSeconds` (60) and `cooldownSeconds` (60) per source bot and channel. Over-budget messages are dropped during cooldown.

## Parallel acceptance

Leave the existing integration enabled and connect the test bot to a different channel. Then:

1. Mention the test bot; verify that typing appears and that the reply references this exact message.
2. Reply to the bot without a mention; check that the reply references your new message. With the defaults, send a new human message without a mention and verify a linked reply.
3. Have two human users send different messages close together. Verify the actual author IDs in the native inbound context and that both reply references stay correct.
4. Send text explicitly through the OpenClaw `message` tool; verify destinations outside the configured community or optional channel allowlist are rejected. Do not expect a threaded reply unless an original message ID is supplied.
5. Verify the old bot still works only on its original route. Avoid sharing a token and channel across consumers; it can cause double replies.

These checks establish live behavior separately from local package and routing tests.

## Live status cards (optional)

Set `channels.fluxer.statusCard` to enable status cards for eligible inbound Fluxer turns:

- `"off"` (default): no status card.
- `"plain"`: text labels for statuses and the elapsed-time and observed-call footer.
- `"icons"`: compact tool rows, e.g. `📖 ⏳ Read` (SDK tool icon when available, status icon, SDK display name), with a footer such as `⏱️ 00:42 · 8 calls`.
- `"detailed"`: the same compact card, plus a short live update when OpenClaw supplies text explicitly marked for the channel audience. Tools that do not provide that update show the same row as in `"icons"`.

Set `channels.fluxer.statusCardRecap: true` to add a grouped recap of observed tool outcomes to the same final card. The recap is off by default and has no effect if cards are off.

When OpenClaw supplies eligible progress, the bot posts one silent reply to the triggering message and updates that message in place via Fluxer's message edit API. The normal answer remains separate. On OpenClaw 2026.11.12, this uses the channel reply options for prepared run start, structured plan and item events, and terminal outcome. It respects the SDK's source-delivery and required-reply gates, replaces default tool progress messages on opted-in turns, and does not open a card for turns without displayable progress. Explicit `message` sends do not create cards. Progress for queued/collected followups is not retained by this implementation.

The card shows up to five SDK plan steps in order and up to five tool rows by default (running calls first, then the most recent finished calls). Set the integer `channels.fluxer.statusCardMaxToolRows` to 1–12 to change the row limit in any enabled mode without changing the observed count. The visible tool count and recap count distinct calls with a usable SDK identity and a displayable tool name, not every call made by the agent. Unknown outcomes are not counted as successes; an unfinished visible call becomes `Unknown` at settlement. In OpenClaw 2026.11.12, the SDK can supply `progressText` on tool item updates when a tool opts in with channel/public progress. It is not a general tool result or summary field; most rows can have no additional detail. The card does not use tool arguments, tool result text, command output, plan explanations, or reasoning as fallback. Live detail is not repeated after the tool settles or in the recap. SDK hide and suppression signals remove the associated row from the next write, including when the first card write has not yet started. Plan steps themselves are user-facing SDK text, so enable cards only in channels whose audience should see the agent's plan. The channel callback contract does not supply authoritative turn start/end timestamps, total tool-call counts, or separate run cancellation outcomes. The footer shows elapsed time measured locally with a monotonic clock from Fluxer’s dispatch to the SDK, alongside the observed tool count. This can include time before the agent starts; it is not exact agent runtime. Once the card is posted, the timer refreshes the same message about every 10 seconds without progress updates and freezes at terminal outcome or when the plugin stops observing the turn. Unobserved tool calls are not estimated. The card's run outcome describes agent execution, not confirmed delivery of the final answer.

If creating or editing a card fails, the plugin stops writing that card and reports `status_card_delivery_failed`; it does not recreate the card or interrupt the normal reply. A stale card can remain if Fluxer no longer accepts edits.

On the designated test instance, first verify unchanged behavior with cards off. Then test plain and icon modes using a turn with slow tool work and an explicit plan: the Fluxer client should render a single linked card, keep the card's message ID across live and terminal edits (including an idle period of at least 10 seconds), and show the normal answer separately. For detailed mode, verify an explicitly channel-public tool update appears and an ordinary tool without one has no detail. Verify a turn without progress stays card-free and an explicit send does not create a card. During a failed card edit, confirm the normal reply still arrives. Local mocked REST tests do not establish live Fluxer client rendering.

## Incoming images

Admitted messages can contain PNG, JPEG, or WebP images, with or without a caption. Image understanding depends on the configured OpenClaw model and media settings. The plugin accepts up to three images, 5 MiB per image and 10 MiB total, with a 10-second download budget per message. It only downloads verified same-origin HTTPS attachment paths, without credentials or redirects. Cross-origin and authenticated API-proxied media are not supported. Captions still reach the agent when an image cannot be loaded; a message without text only starts a turn if an image was saved.

## Incoming native voice messages

Fluxer recordings are supported in configured community channels. OpenClaw uses its stock audio transcription runtime and your existing `tools.media.audio` policy (including size and scope rules) and audio models configured under `tools.media.models`. The plugin sends the verified recording to the configured transcription backend, which may be remote. It passes one labeled transcript to the bound agent's conversation as untrusted user input; the recording is not attached to the turn or echoed back. Ordinary inbound audio uploads, calls, and DMs are not supported.

Voice uses the same channel, sender, mention/reply, bot-loop, and agent binding checks as text. A recording in a mention-gated channel is ignored unless Fluxer's message metadata addresses the bot (for example, a supported native reply). Speaking the bot's name does not count as a mention. An admitted recording that cannot be loaded or transcribed gets one short reply instead of starting an empty turn. See `inbound_voice_unavailable` at debug level; the plugin does not include URLs, transcripts, or provider error details in that log.

The plugin accepts one native WAV or M4A attachment up to 10 MiB. It allows a 10-second transfer and a 60-second transcription deadline; private scratch audio is removed once the plugin stops waiting. If the transcription provider ignores cancellation, subsequent recordings receive the linked failure reply until that operation settles, while text and images continue normally. A terminal Fluxer disconnect cancels pending transcription and discards its result. The plugin also passes cancellation to OpenClaw so a turn still waiting for session admission is not recorded or started, and in-progress reply execution receives the abort signal. A reconnectable disconnect does not cancel the turn. It downloads only the original attachment from the configured HTTPS origin or Fluxer's fixed official CDN (for the official instance), or from the verified instance API. CDN requests never carry the bot credential. The API-proxied path uses the bot credential only on the verified API attachment route. Redirects, session attachment tokens and arbitrary media/proxy URLs are not supported.

For live acceptance in the designated test channel, send a short recording from the Fluxer recorder and verify the linked response comes from the intended agent. Send another recording in the same channel with transcription disabled or otherwise unavailable, and verify one linked error and no agent turn. In a mention-gated test channel, verify that an unaddressed recording stays silent. Confirm ordinary audio uploads, text, and images still follow their existing behavior.


## Sending native voice messages

Native voice is a separate send mode, not a generic audio attachment. The OpenClaw `message` tool can use `action: "send"`, `media` and `asVoice: true`. Use a single PCM WAV file (16-bit, mono or stereo, 8–192 kHz) readable under OpenClaw's outbound media policy. An optional message is sent separately, once, after the voice note; it is not a caption. Voice replies use the same Fluxer channel/guild scope and unpinged reply reference as text. The bot needs **Send Messages** and **Attach Files**.

Automatic TTS uses the normal OpenClaw speech settings and needs a provider that returns PCM WAV for the audio-file synthesis target. The plugin does not transcode compressed formats, alter provider settings, promote ordinary audio to voice, or retry an unconfirmed upload. It handles one recording up to 10 MiB and 1,200 seconds, reduced by lower advertised Fluxer discovery limits. Because discovery rules may be conditional, the plugin uses their conservative lower bound. Fluxer still enforces its effective limits and can reject a send.

Before rollout, test automatic TTS and explicit voice separately on the designated instance. Verify the stored voice flag (8192), one audio attachment with duration and waveform, and playback in Fluxer's native voice player; a successful upload alone is not sufficient. Also verify a plain message and confirm that supplying ordinary unflagged audio doesn't send a voice note.
