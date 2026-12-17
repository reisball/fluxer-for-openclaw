# Community access and mentions

[Development documentation](README.md) · [Published version](README.md#published-version)

[Check who can reach the bot](#check-who-can-reach-the-bot) · [When a mention is required](#when-a-mention-is-required) · [Bot loop limits](#bot-loop-limits)

**Without sender filters, any human who can post in an allowed channel can trigger the agent if they meet its mention rule.** Limit public bots to trusted communities and senders. [Behavior settings](behavior.md#what-behavior-settings-do-not-change) can change when a message triggers the bot. Commands and tools have their own authorization checks.

Use exact IDs as strings of 1–20 digits with no leading zero. All applicable filters must pass. Names and wildcards are invalid here.

| Bot setting | When omitted | When set |
| --- | --- | --- |
| `guildId`, `guildIds` | Any community | Allow one ID or a list. If both are set, the ID must match both. An empty list blocks all communities. |
| `channelId` | No single-channel limit | Allow one channel. Mutually exclusive with `channels`. |
| `channels` | No channel map restriction | Allow only the listed channel IDs (up to 256). Use `{}` per channel. A `requireMention` value inside an entry is a [legacy per-channel mention setting](migration.md#per-channel-mention-settings). An empty map blocks all community channels. |
| `channelAllowFrom` | Any otherwise eligible sender | Map channel IDs to allowed inbound human or bot IDs. An empty list blocks everyone in that channel. Unlisted channels stay unrestricted by this map. Threads and forum posts do not inherit a parent’s list. |
| `botAllowFrom` | `[]` | Admit only the listed other bots (up to 256 distinct IDs), subject to all other checks. The bot always ignores itself and webhooks. |

For example, replace the setup guide’s `channelId` with these bot settings. Both channels are allowed. In the first, only the listed sender can trigger a turn. In the second, any human can. The `behavior` line keeps the setup guide’s mention rule in both.

```json
{
  "channels": { "234567890123456781": {}, "234567890123456782": {} },
  "channelAllowFrom": { "234567890123456781": ["345678901234567891"] },
  "behavior": { "requireMention": true }
}
```

To let humans in the second channel start a turn without a mention, override the rule for that channel in its community. Add the community ID and the channel under [`rooms`](behavior.md). The channel must still be in the `channels` map.

```json
{
  "communities": {
    "123456789012345678": {
      "rooms": { "234567890123456782": { "behavior": { "requireMention": false } } }
    }
  }
}
```

## Check who can reach the bot

Run `openclaw doctor` to review the effective settings for each enabled, configured bot.
It explains when a human message can trigger a reply without mentioning the bot,
including inherited behavior and room overrides. Class, category and private visibility
rules can depend on channel data that is unavailable during this offline check.

Run `openclaw security audit` to check for unrestricted community access, gaps in
`channelAllowFrom`, and allowed bots that can trigger replies without a mention.
Limit `guildIds` or `channels` first. For each permitted channel, an omitted sender
list leaves human senders unrestricted and an empty list blocks everyone.
Use `botRequireMention` separately for bots.

Both commands flag a leftover `"*"` in [DM settings](direct-messages.md#incoming-dms) under
`pairing` or `allowlist`. Remove it to restrict senders. These checks leave the
configuration unchanged and make no Fluxer requests. Actual membership, posting
permissions, agent bindings and command grants still determine what a sender can do.

## When a mention is required

Mention the connected bot or reply directly to one of its messages. For a reply to count, Fluxer must identify the bot as the original author. Include text or supported content beyond the mention. A typed name alone does not count.

| Sender and context | Rule |
| --- | --- |
| Admitted one-to-one DM | No mention required. [DM policy](direct-messages.md#incoming-dms) applies. |
| Listed bot in a community | `botRequireMention` defaults to `true` and is independent of every human setting, including behavior blocks. |
| Human in a community | The `requireMention` value [resolved for that channel](behavior.md#behavior-precedence). If no scope sets it, the default is **`true` with `channelId`** and **`false` otherwise**, even for a one-entry `channels` map. |

To drop the mention only in private text channels, set `channelClasses.privateText.requireMention` to `false` for the community, as in the [complete example](behavior.md#example-project-community). The older [private text mode](migration.md#private-text-mode) still works.

## Bot loop limits

Each receiving account tracks each sending bot separately per channel, including DMs. Configure these integers under `botLoop`. Exceeding the rolling limit drops that event and starts the cooldown. Further blocked messages do not extend it.

| Setting | Default | Range |
| --- | ---: | ---: |
| `maxEvents` | 12 | 1–120 |
| `windowSeconds` | 60 | 1–600 |
| `cooldownSeconds` | 60 | 1–3,600 |
