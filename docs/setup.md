# Connect your first Fluxer bot

Start with the [plugin installed](../README.md#getting-started) and an existing OpenClaw agent.

## 1. Invite the bot

Create a private bot in Fluxer and invite it to your community. Give it permission to view the test channel and send messages there.

## 2. Connect it to an agent

Set `FLUXER_BOT_TOKEN` in the Gateway’s protected environment. Merge the following entries into your OpenClaw configuration, preserving existing bindings. Replace `https://fluxer.example` with your instance’s HTTPS origin and both occurrences of `example-agent` with your agent ID.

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

This example has no community or channel filter. Keep the bot private; before inviting it elsewhere, review [routing and access settings](configuration.md).

## 3. Check the first reply

Apply the configuration and send a short message in the test channel. The bot should reply there. If it does not, check `openclaw channels status`, the bot’s channel permissions and the Gateway logs.

For DMs, more bots, or changes to how replies appear, see the [configuration reference](configuration.md).
