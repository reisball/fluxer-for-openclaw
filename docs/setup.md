# Configure Fluxer for OpenClaw

1. Create a Fluxer bot in the target instance and add it to the community. Grant only the permissions needed to view the channel, read replies, send messages, and emit typing. For a parallel test, use a different bot and a separate channel from any existing integration.
2. Inject the bot token as `FLUXER_BOT_TOKEN` into the OpenClaw Gateway's protected environment. Do not paste it into OpenClaw JSON, logs, or the repository.
3. Install the built archive with `openclaw plugins install ./reisball-fluxer-for-openclaw-0.1.0.tgz`. Enable the plugin and merge these entries into the existing config, respecting any existing plugin allowlist and bindings:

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

Use the full HTTPS discovery origin (no path). On self-hosted instances, discovery must advertise the API and WebSocket on that same host and port; the official Fluxer cloud endpoints are also supported. Use actual numeric IDs as strings, and the ID of an existing agent in both places. The expected agent is a fail-closed check, not a separate agent configuration. Messages from each channel share the native OpenClaw conversation by default; the sender is separate on every turn. Anyone who can post in an enabled channel can address the agent; configure its permissions for that audience. The integration does not mark Fluxer users as OpenClaw operators or authorize OpenClaw chat commands.

After applying the config with your normal Gateway workflow, use `openclaw channels status` and check the Gateway logs. The plugin writes JSON events through the Gateway logger, with UTC timestamp, level, service, account and event. `channels.fluxer-for-openclaw.logLevel` accepts `debug`, `info` (default), `warn` and `error`. Example:

```json
{"timestamp":"2026-01-01T12:00:00.000Z","level":"info","service":"fluxer-for-openclaw","accountId":"default","event":"gateway_ready"}
```

`channel_start_failed`, `agent_binding_missing_or_mismatched` and `reply_delivery_failed` distinguish the main failure stages. Logs do not contain tokens, raw payloads, or usernames.

## Migrating from the old ID

This is a breaking identity change from the earlier private candidate (`@reisball/fluxer`, plugin and channel ID `fluxer`). There is no alias or automatic migration. Fresh installs can skip this section.

1. Back up your OpenClaw configuration and session state. Keep the old package available for rollback. Use your normal maintenance workflow to keep the old integration inactive during the cutover; do not connect both versions with the same bot token.
2. Remove the old plugin using the plugin-management workflow that installed it (or update its managed source), and install the new archive shown above. Replace the old ID in `plugins.entries` and any `plugins.allow` / `plugins.deny` entries that apply to it. Let the installer manage the new install record rather than copying the old one.
3. Move `channels.fluxer` to `channels.fluxer-for-openclaw`. Change the relevant `bindings[].match.channel` values to `fluxer-for-openclaw`; keep the same account (`default`), agent, and guild/peer IDs and preserve the existing scope and policies. Leave `FLUXER_BOT_TOKEN` and the Fluxer bot, origin, community, and channel IDs unchanged.
4. Update any saved delivery channel names and explicit targets in automations, scripts or tools: `fluxer:<channel-id>` becomes `fluxer-for-openclaw:<channel-id>`. A bare numeric target still works when the send already selects the new channel. Review any channel-scoped rules (for example `tools.media.audio.scope`), and update log filters for the new `service` value (`fluxer-for-openclaw`).
5. After applying the new config, verify the connection, one inbound turn routed to the intended agent, and one explicit send to the expected channel. If rolling back, restore the old package and its matching config, bindings and target references together, with the new integration inactive.

The same Fluxer channel now routes to a **different OpenClaw session key**. For example, the default group route changes from `agent:example-agent:fluxer:channel:123456789012345678` to `agent:example-agent:fluxer-for-openclaw:channel:123456789012345678`. Prior OpenClaw transcripts are not copied or resumed by the new route; this does not delete past transcripts or change message history on Fluxer. Plan how to bring needed context into the new conversation, and check saved references to the old sessions before switching. Do not rewrite session stores as part of the plugin upgrade.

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
4. Send text explicitly through the OpenClaw `message` tool with `channel: "fluxer-for-openclaw"` and `target: "fluxer-for-openclaw:<channel-id>"`; verify destinations outside the configured community or optional channel allowlist are rejected. Do not expect a threaded reply unless an original message ID is supplied.
5. Verify the old bot still works only on its original route. Avoid sharing a token and channel across consumers; it can cause double replies.

These checks establish live behavior separately from local package and routing tests.

## Live status cards (optional)

Set `channels.fluxer-for-openclaw.statusCard` to enable status cards for eligible inbound Fluxer turns:

- `"off"` (default): no card or recap.
- `"plain"`: tool names and text statuses.
- `"icons"`: compact rows with the SDK tool icon, status icon and SDK display name (e.g. `📖 ⏳ Read`).
- `"detailed"`: the same compact rows, plus short live updates when the SDK explicitly marks tool progress for the channel audience. Tools without public progress render as in `"icons"`.

When OpenClaw supplies displayable tools, the bot posts one silent reply to the triggering message, edits it in place, then deletes only that message after dispatch and delivery settle. The temporary card starts with a `Working · 00:00` elapsed-time header (`⏳ Working · 00:00` in `"icons"` and `"detailed"`), above the tool list. Tool updates refresh the header as they arrive; if there are no visible changes, it refreshes about every 10 seconds until the run ends. The clock never creates a card by itself. OpenClaw 2026.11.12 supplies prepared-run and structured item callbacks; the plugin respects the SDK's source-delivery and required-reply gates and replaces default tool progress messages on opted-in turns. Explicit `message` sends do not create cards. Progress for queued/collected followups is not retained.

With cards enabled, two independent settings control what appears after the answer, and a third controls placement:

| Setting | Default | Includes |
| --- | --- | --- |
| `channels.fluxer-for-openclaw.statusCardSummary` | `true` | Elapsed time and observed tool-call count (including zero). |
| `channels.fluxer-for-openclaw.statusCardSummaryPlacement` | `"append"` | `"reply"` posts the compact summary as a separate silent reply; `"append"` adds it below a blank line in the last confirmed normal text chunk. |
| `channels.fluxer-for-openclaw.statusCardRecap` | `false` | Observed tool names grouped by outcome and count, when any are available. |

In `"reply"` mode, enabled sections share one silent reply. In `"append"` mode, only the compact summary is appended. Voice replies (including any caption) and chunks that would exceed Fluxer's 2,000-character limit use a separate silent summary reply instead. If enabled and nonempty, the grouped tool recap is a separate silent reply in `"append"` mode. If both sections are off, nothing follows the answer. Separate messages reply to the last chunk of the last confirmed normal final reply, not to the triggering message. Queued, transport-pending, partial or failed delivery, and turns without a confirmed normal final reply do not produce a recap. Elapsed time is measured locally from SDK dispatch to the SDK's run terminal callback, or to dispatch settlement if the callback is unavailable. It can include time before the agent starts and is not exact agent runtime.

The live list shows up to five rows by default, running calls first and the most recent finished calls next. Set `channels.fluxer-for-openclaw.statusCardMaxToolRows` to an integer from 1–12 without changing the observed count. The recap counts distinct SDK calls with a usable identity and display name, not every call made by the agent. An unfinished observed call is grouped as unknown, not as a success. Only the live detailed view uses SDK channel-public `progressText` on running tool updates; neither the card nor the recap falls back to tool arguments, result text, output, plans, or reasoning. SDK hide/suppression flags remove a row from the next write and exclude it from the recap. If the last displayed tool is withdrawn, only the header remains until another tool appears or the turn settles.

Card failures do not interrupt the normal reply. An ambiguous card creation is not replayed or deleted by guessing its ID. A failed edit still allows cleanup of the confirmed card. If the transport has stopped or Fluxer does not confirm deletion, a leftover card may remain. Card, deletion, recap, and summary edit failures are logged separately and are not retried. An unconfirmed summary edit is not followed by a duplicate summary reply.

On the designated test instance, verify that cards off leave delivery unchanged. With cards enabled, try a slow tool turn: one linked card should show the Working header and tool rows, keep updating even when the tools are quiet, and disappear after settlement without deleting the answer. Verify detailed mode with both public progress and a tool without public progress. Check the default short summary, both recap sections together in reply mode, and both disabled. In append mode, verify that only the last text chunk is edited and that voice (including captions) and oversized chunks use a separate summary. Confirm the separate recap quotes the last chunk of the normal final reply, and that a turn without displayable tools stays card-free. Also check the normal reply survives a card edit or deletion failure. Local tests do not establish live Fluxer rendering.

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
