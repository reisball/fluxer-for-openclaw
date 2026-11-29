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
      "channelId": "123456789012345679",
      "agentId": "example-agent"
    }
  },
  "bindings": [
    {
      "agentId": "example-agent",
      "match": {
        "channel": "fluxer",
        "accountId": "default",
        "peer": { "kind": "channel", "id": "123456789012345679" }
      }
    }
  ]
}
```

Use the full HTTPS discovery origin (no path). On self-hosted instances, discovery must advertise the API and WebSocket on that same host and port; the official Fluxer cloud endpoints are also supported. Use the actual numeric IDs as strings, and the ID of an existing agent in both places. The expected agent is a fail-closed check, not a separate agent configuration. Messages from the selected channel share the native OpenClaw conversation by default; the sender is separate on every turn. Anyone who can post in that channel can address the agent; configure its permissions for that audience. The integration does not mark Fluxer users as OpenClaw operators or authorize OpenClaw chat commands.

After applying the config with your normal Gateway workflow, use `openclaw channels status` and check the Gateway logs. The plugin writes JSON events through the Gateway logger, with UTC timestamp, level, service, account and event. `channels.fluxer.logLevel` accepts `debug`, `info` (default), `warn` and `error`. Example:

```json
{"timestamp":"2026-01-01T12:00:00.000Z","level":"info","service":"openclaw-fluxer","accountId":"default","event":"gateway_ready"}
```

`channel_start_failed`, `agent_binding_missing_or_mismatched` and `reply_delivery_failed` distinguish the main failure stages. Logs do not contain tokens, raw payloads, or usernames.

## Parallel acceptance

Leave the existing integration enabled and connect the test bot to a different channel. Then:

1. Mention the test bot; verify that typing appears and that the reply references this exact message.
2. Reply to the bot without a mention; check that the reply references your new message. Reply to a human without a mention; check that the bot stays silent.
3. Have two human users send different messages close together. Verify the actual author IDs in the native inbound context and that both reply references stay correct.
4. Send text explicitly through the OpenClaw `message` tool; verify the configured channel is the only accepted destination. Do not expect a threaded reply unless an original message ID is supplied.
5. Verify the old bot still works only on its original route. Avoid sharing a token and channel across consumers; it can cause double replies.

These checks establish live behavior separately from local package and routing tests.
