# Accounts and agent bindings

[Development documentation](README.md) · [Published version](README.md#published-version)

A reply needs a bot that can post, a matching agent binding and a sender who passes the access and mention checks.

| Decision | Who controls it | What to check |
| --- | --- | --- |
| Can the bot read and post here? | Fluxer | Invite each bot to the community. Check **View Channel** and **Send Messages** in the destination. Outgoing files and voice need **Attach Files**. [Reactions](reactions.md#react-to-a-community-message) have additional requirements. |
| Which agent handles the message? | Top-level OpenClaw `bindings` | Match the plugin, bot account and optional community or peer. A missing binding or mismatched agent blocks the turn. |
| May this message trigger that agent? | [Per-bot access rules](access-control.md) | Check the community, channel and sender filters, then the mention rule. [Commands](commands.md) also require OpenClaw authorization. |
| How does the bot respond? | [Behavior settings](behavior.md) | Mention rule, reply links, link previews, quoted context, status cards and voice transcripts. Set them once and override them per community, channel type, category or channel. |

The mention rule is the only behavior setting that affects admission. It can hold back a message that passed every access filter until the bot is mentioned. It never admits a message that Fluxer, a binding or an access filter blocks.

## Common settings

Use [account diagnostics](diagnostics.md) to check a bot’s configuration and posting permissions.

Enable the plugin at `plugins.entries.fluxer-for-openclaw.enabled`. Put the default bot under `channels.fluxer-for-openclaw` and named bots under `channels.fluxer-for-openclaw.accounts.<id>`. Put `bindings`, `commands` and `diagnostics` alongside `channels` at the top level.

Named bots own their credentials, filters, communities and flat settings. Two blocks at the channel root supply shared defaults.

- [`behavior`](behavior.md#behavior-precedence) applies to all conversations unless a more specific setting overrides it.
- [`dm.behavior`](behavior.md#customize-one-to-one-dms) overrides ordinary behavior in one-to-one DMs. A named bot can override individual DM fields again.

| Setting | Default or requirement | Use |
| --- | --- | --- |
| `enabled` | Off unless explicitly `true` | Enable each bot separately. Root `false` disables **all** bots. For named bots only, omit both root `enabled` and root `origin` to avoid listing `default`. |
| `origin` | Required when enabled | Use `https://fluxer.com` for Fluxer Cloud. For self-hosting, use an HTTPS origin without credentials, path, query or fragment. The public API and secure WebSocket must share its host and port. |
| `agentId` | Required for `default`, optional for named bots | Reject a binding that selects a different agent. Omit on a named bot to let different bindings select different agents. |
| `accounts` | Optional, root only | Map account IDs to complete bot configurations. Account and agent IDs use 1–64 lowercase letters, digits, underscores or hyphens, starting with a letter or digit. The account names `default`, `constructor` and `prototype` are reserved. |
| `token` | Required for enabled named bots only | Prefer a SecretRef with `source` (`env`, `file`, `exec` or `store`), `provider` and `id`. A nonblank string is also accepted. Use distinct tokens on the same origin. The default bot reads `FLUXER_BOT_TOKEN` from the Gateway environment instead. |
| `logLevel` | `info` | Choose `debug`, `info`, `warn` or `error`. [Delivery tracing](diagnostics.md#trace-a-missing-reply) is separately opt-in. |
| `behavior` | Unset | Chat behavior for every conversation of this bot. At the root, it is also the shared default for named bots. See [Inherit chat behavior](behavior.md). |
| `communities` | Unset | Behavior overrides keyed by community ID, with optional channel-class, category and channel levels. Grants no access. |

For the [setup example](setup.md), you can allow more channels. Replace `channelId` with a [`channels` map](access-control.md) and add `"behavior": { "requireMention": true }` to keep the same mention rule. DMs remain [disabled by default](direct-messages.md#incoming-dms).

## Binding precedence

Use `"channel": "fluxer-for-openclaw"` and the bot’s `accountId` in each `match`. Use raw numeric Fluxer IDs as strings. Among these bindings, OpenClaw selects the most specific match.

| Priority | Additional fields in `match` | Scope |
| --- | --- | --- |
| 1 | `"peer": {"kind":"channel","id":"234567890123456781"}` | One community channel |
| 1 | `"peer": {"kind":"direct","id":"345678901234567891"}` | DMs from this user ID |
| 2 | `"guildId": "123456789012345678"` | One community, excluding DMs |
| 3 | None | Account-wide fallback, including admitted DMs |

Setting the bot’s `agentId` alone creates no binding. If it disagrees with the winning binding, the plugin ignores the message without trying a broader match. Expanding `guildIds` also requires a binding that covers the additional communities. Behavior settings never select an agent.

For example, set `FLUXER_LAB_TOKEN` in the protected Gateway environment and merge this named account and its bindings into your configuration. Replace the sample IDs and origin. OpenClaw routes the first channel to `qa-agent` and the second to `lab-agent`. Both require a mention or direct reply.

```json
{
  "channels": {
    "fluxer-for-openclaw": {
      "accounts": {
        "lab": {
          "enabled": true,
          "origin": "https://fluxer.example",
          "token": { "source": "env", "provider": "default", "id": "FLUXER_LAB_TOKEN" },
          "guildId": "123456789012345678",
          "channels": { "234567890123456781": {}, "234567890123456782": {} },
          "behavior": { "requireMention": true }
        }
      }
    }
  },
  "bindings": [
    { "agentId": "lab-agent", "match": { "channel": "fluxer-for-openclaw", "accountId": "lab" } },
    { "agentId": "qa-agent", "match": {
      "channel": "fluxer-for-openclaw", "accountId": "lab",
      "peer": { "kind": "channel", "id": "234567890123456781" }
    } }
  ]
}
```

For Gateway operations, specify the account ID when several named bots are configured. OpenClaw selects a sole named bot automatically if there is no default bot.

**Session history.** Named bots keep community histories separate by account and channel even with the same agent or `session.groupScope: "main"`. For the default bot, scheduled sends and `openclaw agent --deliver` use the matching binding’s scope when identifiable. If the community is unknown, an inbound community binding can select a different history.
