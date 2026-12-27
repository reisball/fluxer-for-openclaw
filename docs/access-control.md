# Community access and mentions

[Documentation](README.md)

[Check who can reach the bot](#check-who-can-reach-the-bot) · [When a mention is required](#when-a-mention-is-required) · [Bot loop limits](#bot-loop-limits)

**Without sender filters, any human who can post in an allowed channel can trigger the agent if they meet its mention rule.** Limit public bots to trusted communities and senders. [Behavior settings](behavior.md#what-behavior-settings-do-not-change) can change when a message triggers the bot. Commands and tools have their own authorization checks.

Set `access` on each account. The plugin applies these filters in addition to Fluxer’s permissions. All applicable filters must pass. Use exact IDs as strings of 1–20 digits with no leading zero. Names and wildcards are invalid here.

| Under `access` | When omitted | When set |
| --- | --- | --- |
| `communityIds` | Any community | Allow only these communities. An empty list blocks all communities. |
| `channelIds` | Any channel in an allowed community | Allow only these channels (up to 256). An empty list blocks all community channels. For [public threads](accounts.md#public-threads), allow the parent channel. |
| `channelAllowFrom` | Any otherwise eligible sender | Map channel IDs to allowed inbound human or bot IDs. An empty list blocks everyone in that channel. For public threads, the sender must pass both the parent and thread lists when set. An unlisted ID adds no restriction of its own. |
| `bots.allowFrom` | `[]` | Admit only the listed other bots (up to 256 distinct IDs), subject to all other checks. The plugin always ignores the bot’s own messages and webhooks. |

In this example, only the listed sender can reach the bot in the first channel, with a mention or direct reply. Any human can reach it in the second without a mention. Merge into the [setup example](setup.md), replacing the sample IDs. The second channel must pass both filters: the behavior override under `communities` alone would grant no access.

```json
{
  "accounts": {
    "lab": {
      "access": {
        "communityIds": ["123456789012345678"],
        "channelIds": ["234567890123456781", "234567890123456782"],
        "channelAllowFrom": { "234567890123456781": ["345678901234567891"] }
      },
      "behavior": { "requireMention": true },
      "communities": {
        "123456789012345678": {
          "channels": { "234567890123456782": { "behavior": { "requireMention": false } } }
        }
      }
    }
  }
}
```

## Check who can reach the bot

Run `openclaw doctor` to review the effective settings for each enabled, configured bot.
OpenClaw Doctor shows the plugin’s warnings about when a human message can trigger
a reply without a mention, including inherited behavior and room overrides. Channel
type, category and private visibility rules can depend on channel data that is
unavailable during this offline check.

Run `openclaw security audit` to check for unrestricted community access, gaps in
`channelAllowFrom`, and allowed bots that can trigger replies without a mention.
Limit `access.communityIds` or `access.channelIds` first. For each permitted channel, an omitted sender
list leaves human senders unrestricted and an empty list blocks everyone.
Use `access.bots.requireMention` separately for bots.

The plugin’s configuration schema rejects `"*"` outside the `open` [DM policy](direct-messages.md#incoming-dms).
These checks need no Fluxer requests. Review any repairs OpenClaw Doctor suggests
before applying them. Actual membership, posting permissions, agent bindings and
command grants still determine what a sender can do.

## When a mention is required

Mention the connected bot or reply directly to one of its messages. The plugin counts a reply only if Fluxer identifies the bot as the original author. Include text or supported content beyond the mention. A typed name alone does not count.

**Exception for human users:** If you have command access, a standalone [`/stop`](commands.md#stopping-a-request) can interrupt the current request without a mention. Community, channel and sender filters still apply.

| Sender and context | Rule |
| --- | --- |
| Admitted one-to-one DM | No mention required. [DM policy](direct-messages.md#incoming-dms) applies. |
| Listed bot in a community | `access.bots.requireMention` defaults to `true` and is independent of every human setting, including behavior blocks. |
| Human in a community | The `requireMention` value [resolved for that channel](behavior.md#behavior-precedence). If no scope sets it, the default is **`true`**. |

If you turn off the mention requirement, your agent can receive a message without being addressed. It may still [choose not to reply](known-issues.md#a-private-channel-admits-a-message-but-the-agent-stays-silent). Try mentioning the bot directly if you need an answer.

To drop the mention only in private text channels, set `channelTypes.privateText.behavior.requireMention` to `false` for the community, as in the [complete example](behavior.md#example-project-community). For all communities use the same path directly on the account.

## Bot loop limits

For each receiving account, the plugin tracks each sending bot separately per channel, including DMs. Configure these integers under `access.bots.loopProtection`. Exceeding the rolling limit drops that event and starts the cooldown. Further blocked messages do not extend it.

| Setting | Default | Range |
| --- | ---: | ---: |
| `maxEvents` | 12 | 1–120 |
| `windowSeconds` | 60 | 1–600 |
| `cooldownSeconds` | 60 | 1–3,600 |
