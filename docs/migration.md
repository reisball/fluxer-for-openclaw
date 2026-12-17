# Migrating an existing configuration

[Documentation](README.md)

[Fluxer Cloud origin](#fluxer-cloud-origin) · [Reaction menus](#reaction-menus) · [Migrate status cards](#migrate-status-cards) · [Flat behavior settings](#flat-behavior-settings) · [Per-channel mention settings](#per-channel-mention-settings) · [Private text mode](#private-text-mode) · [Move to behavior blocks](#move-to-behavior-blocks)

## Fluxer Cloud origin

Use `https://fluxer.com` for Fluxer Cloud. If the previous `https://fluxer.app` origin redirects during discovery, update the configured origin explicitly. A change of host creates a separate [record of established DM contacts](direct-messages.md#return-to-an-existing-dm). Self-hosted origins can stay as they are.

## Reaction menus

Reaction menus now default to off. To restore them in community channels only, set `behavior.fluxer.reactionMenus.enabled` to `true` on the account and `dm.behavior.fluxer.reactionMenus.enabled` to `false`. Omit the DM override to include authorized one-to-one DMs. See [reaction menus](commands.md#reaction-menus) for individual commands and timeouts.

<a name="migrate-status-cards-from-03x"></a>

## Migrate status cards

Update the plugin and its configuration together. The plugin rejects all `statusCard*` keys and `behavior.toolProgressMessages`. There are no aliases or automatic rewrites. Skip this step if you use none of those settings.

Use the paths below **inside the same behavior scope**, including DM overrides. Channel classes still take the fields directly. Move flat card settings into the same bot’s `behavior` block, keeping any more specific values already there. The root `behavior` block also supplies defaults to named bots, so check their overrides.

| Previous setting | Replacement inside `behavior` |
| --- | --- |
| `statusCard: "off"` | `streaming.mode: "off"` |
| `statusCard: "plain"`, `"icons"` or `"detailed"` | `streaming.mode: "progress"`. All cards use native tool icons. The plain and detailed styles have no separate equivalents. |
| `statusCardMaxToolRows` | `streaming.progress.maxLines` limits all progress rows, not just tool calls. |
| `statusCardCommentary` | `streaming.progress.commentary` controls interleaving. A completed note can still appear as the headline when false. |
| `statusCardReply` | `fluxer.reply` |
| `statusCardSummary` | `fluxer.summary.enabled` |
| `statusCardSummaryPlacement` | `fluxer.summary.placement` |
| `statusCardRecap` | `fluxer.recap` |
| `toolProgressMessages` | `fluxer.toolProgressMessages` |

**Visibility:** Native activity rows can include tool details such as search terms and paths. `commandText: "status"` hides command text, not all tool metadata. Use `partial` with `preview.toolProgress: false` for answer-only previews or `off` to avoid previews entirely.

To keep the elapsed clock and rolling tool list, enable both explicitly. This example keeps the previous five-row limit.

```json
{
  "behavior": {
    "streaming": {
      "mode": "progress",
      "progress": { "toolProgress": true, "maxLines": 5 }
    },
    "fluxer": { "clock": true }
  }
}
```

## Flat behavior settings

`requireMention`, `replyToMode`, `linkPreview`, `includeReplyContext`, `showVoiceTranscript`, `voiceTranscriptReply` and `captionedFinalText` remain valid as flat settings on a bot ([precedence row 8](behavior.md#behavior-precedence)). Admitted DMs always ignore `requireMention`. The other fields apply to both DMs and community channels. A `behavior` block on the same bot outranks them field by field. Fields that the block omits fall through to the flat setting. For named bots, flat settings outrank the shared root `behavior`. The flat `linkPreview` setting also controls [explicit sends](behavior.md#what-behavior-settings-do-not-change).

## Per-channel mention settings

`channels.<channel-id>.requireMention` inside the channel allowlist still sets the human mention rule for that channel ([precedence row 2](behavior.md#behavior-precedence)). It outranks categories, channel classes, the community and the bot’s `behavior`. `communities.<community>.rooms.<channel>.behavior.requireMention` outranks it. Neither changes which channels the `channels` map allows.

## Private text mode

Set `mentionFreePrivateChannels` to `true` to let humans omit the mention in confirmed private text channels. This option defaults to `false`. When active, it requires a mention or direct reply in other community channels within its scope unless a higher-priority rule overrides it. The check is the same as for the [`privateText` class](behavior.md#how-channels-are-classified). Public channels, other channel types and failed or inconclusive visibility checks require a mention or direct reply.

To limit the mode to selected communities, set `mentionFreePrivateChannels: true` and `mentionFreePrivateChannelGuildIds: ["123456789012345678"]` on the bot account. Omit the list to keep the account-wide behavior, or set it to `[]` to select none. Outside the list, normal mention rules apply. This list does not grant access or replace `guildId` / `guildIds`.

- Within its scope, the mode decides the human mention rule in place of the bot’s flat `requireMention` and every `channels.<id>.requireMention` ([precedence rows 7 and 2](behavior.md#behavior-precedence)).
- A `requireMention` value in the bot’s `behavior` or any more specific scope overrides the mode. For named bots, the shared root `behavior` does not.
- All routing and sender restrictions remain in force. Bot messages and DMs keep their own rules.

## Move to behavior blocks

Moving the following settings is optional. Make each change in a single configuration edit and test one channel before removing older keys elsewhere.

| Earlier setting | Replacement |
| --- | --- |
| A flat behavior setting on a named bot, such as `"replyToMode": "first"` | `"behavior": { "replyToMode": "first" }` on the same bot |
| A flat behavior setting on the default bot | The same move to `channels.fluxer-for-openclaw.behavior`. That block also becomes the shared default for named bots, so keep the flat setting if they should not inherit it. |
| `channels.<channel>.requireMention` | `communities.<community>.rooms.<channel>.behavior.requireMention`. Keep `"<channel>": {}` in the `channels` map. |
| `mentionFreePrivateChannels` with `mentionFreePrivateChannelGuildIds` | For each listed community, set `communities.<community>.behavior.requireMention` to `true` and `channelClasses.privateText.requireMention` to `false`. Then remove both legacy keys. Without a list, the mode covered every allowed community. |

Private text mode ignores per-channel mention settings in its communities. After you remove it, any `channels.<channel>.requireMention` value in those communities applies again. Remove such values to keep the same behavior.
