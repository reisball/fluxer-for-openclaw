# Connect your first Fluxer bot

Start with the [plugin installed](../README.md#getting-started) and an existing OpenClaw agent.

## 1. Create and invite the bot

1. Open [Applications in Fluxer](https://web.fluxer.app/settings/user?tab=applications), or open **Applications** in user settings on your own instance.
2. Select **Create application**, enter an application name, and select **Create**. Fluxer creates the bot account along with the application.
3. Under **Secrets & tokens**, copy the **Bot token** to a password manager for the connection step below. The application ID and client secret are not bot tokens. Never share the token or commit it to source control.
4. Turn off **Public bot** and save the change before inviting the bot to your community. Give it permission to view the test channel and send messages there.

## 2. Connect it to an agent

Set `FLUXER_BOT_TOKEN` to the saved bot token in the Gateway’s protected environment. Merge the following entries into your OpenClaw configuration, preserving existing bindings. For Fluxer Cloud, use `https://fluxer.app` as shown below. For self-hosted Fluxer, use your instance’s HTTPS origin; the public API and WebSocket endpoints must share its host and port. Replace both occurrences of `example-agent` with your agent ID.

```json
{
  "plugins": { "entries": { "fluxer-for-openclaw": { "enabled": true } } },
  "channels": {
    "fluxer-for-openclaw": {
      "enabled": true,
      "origin": "https://fluxer.app",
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
