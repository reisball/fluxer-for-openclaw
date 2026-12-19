# Migrating an existing configuration

[Documentation](README.md) · [New setup](setup.md) · [Configuration reference](configuration.md)

**From v0.4.0 to configuration V2 only.** Update the plugin and configuration together. The plugin rejects obsolete paths; it has no aliases and performs no automatic migration. Keep a protected copy of the old configuration and record each bot’s effective settings before editing. Work on a copy and resolve any ambiguity before enabling delivery. For older releases, see the [v0.4.0 guide](https://github.com/reisball/fluxer-for-openclaw/blob/v0.4.0/docs/migration.md) first.

## Name every account

The channel root is `channels.fluxer-for-openclaw`. Keep only `enabled`, `accounts`, shared `behavior` and shared `dm.behavior` there.

1. Keep all existing named IDs. Move an actual root bot (formerly `default`) to a **new, unused** `accounts.<id>`. Stop on collisions; never merge bots. The names `default`, `constructor` and `prototype` are reserved. Do not invent a bot for root defaults alone.
2. Copy each bot’s `origin`, `enabled`, `logLevel`, `directory`, existing `agentId` restriction and `token` to its account. For the former root bot, explicitly reference the previous credential, for example `"token": {"source":"env","provider":"default","id":"FLUXER_BOT_TOKEN"}`. Setting an environment variable alone no longer selects it. The SecretRef provider named `default` is not an account ID.
3. Choose root `enabled` separately. It gates **all** accounts, not just the former root bot. Preserve each bot’s intended activation, including any previously disabled by the master switch. No configured account means no bot.
4. Update every affected top-level [binding](accounts.md#binding-precedence) with the new `match.accountId`. Preserve OpenClaw’s native `match.guildId` and `peer` format. A bot’s `agentId` only constrains the selection; it cannot replace a binding. Update account-qualified [command and owner grants](commands.md), including global fallbacks, and verify who still has elevated access.
5. Update explicit sends, scheduled jobs and all other addressed deliveries. Set `accountId` explicitly with multiple bots. Only a sole configured ID is inferred by the plugin. OpenClaw can choose a session account or the agent’s first bound account before invoking the plugin. Older sessions carrying `default` can fail with `channel=last`. Specify the channel, destination and new account rather than relying on binding order or old session state.
6. A new ID is a **new identity**. Reapprove pairings for it or explicitly allow individually reviewed IDs under an appropriate policy. Start new sessions and have contacts send a fresh admitted message to re-establish [human DMs](direct-messages.md#return-to-an-existing-dm). Do not assume old history is copied or deleted.

## Fluxer Cloud origin

Use `https://fluxer.com` for Fluxer Cloud. If `https://fluxer.app` redirects during discovery, update the origin explicitly. A change of host also separates established DM records. Self-hosted origins can stay as they are.

## Preserve account access

Calculate the two filters **independently for each bot**. Use the **intersection**, never the union, of the filters present in each row. Treat a single ID as a one-element list.

| v0.4.0 filters | New account path |
| --- | --- |
| `guildId` and `guildIds` | `access.communityIds` |
| `channelId` and the keys of the bot’s `channels` map | `access.channelIds` |

If neither filter in a row existed, omit that dimension. If just one existed, keep its IDs. An empty map, empty list or empty intersection becomes **`[]`**, never an omitted field. For example, `guildId: "123"` with `guildIds: ["456"]` must produce `access.communityIds: []`. Both dimensions must pass. Preserve channel admission even when discarding a superseded mention rule.

| v0.4.0 bot setting | New account path |
| --- | --- |
| `channelAllowFrom` | `access.channelAllowFrom` (an empty list still blocks everyone there) |
| `botAllowFrom`, `botRequireMention`, `botLoop` | `access.bots.allowFrom`, `access.bots.requireMention`, `access.bots.loopProtection` |
| `dmPolicy`, `allowFrom`, `outboundDmRecipients` | `dm.policy`, `dm.allowFrom`, `dm.outboundRecipients` |
| `inboundAttachments`, `outboundAttachments` | `attachments.inbound`, `attachments.outbound` (retain nested limits and timeouts) |
| `voiceMediaLoadTimeoutSeconds` | `attachments.voice.loadTimeoutSeconds` |
| Flat `linkPreview` | `outbound.linkPreview` **and** the automatic reply default [below](#flat-behavior-settings) |

[DMs](direct-messages.md) default to `disabled`. Only `open` permits and requires `"*"` in `dm.allowFrom`. If a wildcard existed under another policy, **do not automatically open DMs**. Remove it and review explicit IDs (`allowlist` needs at least one), or deliberately choose `open`. Bot DMs require both bot and DM admission. Native OpenClaw Doctor repairs can move older DM fields or add `"*"` for `open`; these are independent of plugin migration. Review the resulting policy and grants before activation.

## Move to behavior blocks

Translate each scope separately, preserving [inheritance](behavior.md#behavior-precedence). In v0.4.0 the root `behavior` was both the root bot’s own behavior and a lower-priority shared default for named bots. Keep shared defaults shared; do not promote the old root bot’s *flat* settings to shared defaults. Preserve shared and account-specific `dm.behavior` separately. The shared DM override still wins over ordinary account behavior.

- Keep `communities.<id>.behavior` and `categories.<id>.behavior` within their accounts and communities.
- Under each community, change `channelClasses.<type>` to `channelTypes.<type>.behavior` and `rooms.<channel>.behavior` to `channels.<channel>.behavior`. Types, categories and channels are siblings. These channel entries are **not** an access list.
- Verify the community ID for each channel-specific rule. If uncertain, stop rather than guessing or broadening its scope.

## Flat behavior settings

For a flat setting, put the translated value in that account’s `behavior` unless the old bot’s own `behavior` explicitly overrode it. For named accounts a flat value outranked the shared default. For the old root bot its root `behavior` outranked flat values. Keep all more specific overrides. Paths below are relative to each `behavior` block.

| Old field | New field |
| --- | --- |
| `requireMention` | `requireMention` — first [resolve the old exceptions](#per-channel-mention-settings) |
| `replyToMode`, `linkPreview`, `includeReplyContext` | `messages.replyToMode`, `messages.linkPreview`, `messages.includeReplyContext` |
| `showVoiceTranscript`, `voiceTranscriptReply`, `captionedFinalText` | `voiceNote.showTranscript`, `voiceNote.transcriptReply`, `voiceNote.includeFinalText` |
| `ackReaction`, `ackReactionScope`, `statusReactions` | `reactions.acknowledgement.emoji`, `reactions.acknowledgement.scope`, `reactions.status` (keep `enabled`, `emojis`, `timing`) |
| `streaming` | Keep all mode, preview and progress settings under `streaming`. |

Leave an unset reply mode unset: it differs from `off`, `first` and `all`. Only the old flat `linkPreview` controls explicit sends, polls and scheduled delivery; retain its default `true` if absent. For example, flat `false` with bot behavior `true` becomes `outbound.linkPreview: false` and `behavior.messages.linkPreview: true`. Do not change top-level OpenClaw `messages`. In nested objects keep explicit `false`, `0` and `off` values; arrays replace inherited lists. Experimental calls and sharing are separate opt-ins, not v0.4.0 settings to migrate.

<a name="migrate-status-cards-from-03x"></a>

## Migrate status cards

Move these v0.4.0 behavior settings in **every** scope, including DMs. `streaming.mode` still activates cards or previews.

| Under `behavior.fluxer` | Under `behavior` now |
| --- | --- |
| `toolProgressMessages` | `streaming.toolProgressMessages` (leave unset for automatic) |
| `reply`, `minimal`, `clock`, `model` | `statusCard.replyToMessage`, `statusCard.minimal`, `statusCard.showClock`, `statusCard.showModel` |
| `plan`, `delegated`, `recap` | `statusCard.showPlan`, `statusCard.showSubagentCount`, `statusCard.showRecap` |
| `toolStatusIcons`, `patchSummary` | `statusCard.showToolStatusIcons`, `statusCard.showPatchSummary` |
| `status`, `summary` | `statusCard.status`, `statusCard.summary`, retaining their nested fields |

Review [preview visibility](live-status-cards.md): native activity rows may include paths or search terms even with `commandText: "status"`. For answer-only previews choose `partial` with `streaming.preview.toolProgress: false`; choose `off` for no preview.

## Reaction menus

Move `behavior.fluxer.reactionMenus` to `behavior.reactionMenus`. Keep `enabled` and `timeoutSeconds` there, but move `model`, `think`, `reasoning` and `verbose` under `reactionMenus.commands`. Menus default to off. For community menus only, enable them on the account and set `dm.behavior.reactionMenus.enabled` to `false`.

## Per-channel mention settings

Evaluate the old **effective human rule**, not just the keys. DMs and other bots have separate rules.

1. V2 defaults to `true`. In v0.4.0, absent any applicable override, the default was `true` with `channelId` and **`false` without it**, even without a `channels` map or with only one entry. Preserve the effective fallback explicitly at account level, respecting existing flat and shared values.
2. Outside [private text mode](#private-text-mode), a bot’s `channels.<id>.requireMention` outranked category, type, community and bot behavior. Move it to `communities.<community>.channels.<id>.behavior.requireMention`, **unless** an explicit old room rule already wins. Merge other room fields unchanged.
3. Inside that mode’s scope, **discard** the flat channel mention rule, even for public channels and even when the bot’s own behavior overrode the mode’s mention value. Keep the channel’s access entry.

## Private text mode

If `mentionFreePrivateChannels` was true, `mentionFreePrivateChannelGuildIds` selected its scope: omitted meant all allowed communities, a list meant only those communities, and `[]` meant none. Preserve ordinary rules outside that scope. Remove both old keys after translating them.

- **Bot behavior set `requireMention` explicitly:** carry that value (including `false`) to account behavior. Do **not** generate a private exception. For the root bot this means root `behavior`; for a named bot it means its own `behavior`, **not** the shared root default or a flat field. This override replaced the mode’s mention value, not its suppression of flat channel rules. Example: mode active, bot behavior `true`, flat channel rule `false` → still `true` even privately unless a more specific behavior overrides it.
- **No such bot value, no community list:** set account `behavior.requireMention: true` and account `channelTypes.privateText.behavior.requireMention: false`. These replace the old mode’s effect over flat bot and shared defaults.
- **No such bot value, explicit list:** only in each selected community, set `behavior.requireMention: true` and `channelTypes.privateText.behavior.requireMention: false`. Do not create an exception below an explicit community mention value; it already overrode the mode. An empty list adds nothing.

In every case keep higher-priority explicit community, type, category and room rules. Never overwrite an existing type value with a generated exception. Only confirmed private text channels qualify; unknown visibility is **not private**. If the combination cannot be represented equivalently, stop and resolve it before switching versions. Never silently relax access.

## Verify before switching

Run `openclaw config validate`, review the full paths of any rejected settings, then check `openclaw doctor` and `openclaw security audit`. Compare old and new effective values per bot, including empty lists, denied senders, public, private and unknown visibility, DMs and command ownership. In a trusted test channel check bindings, automatic replies, previews, explicit sends and scheduled deliveries separately. Verify disabled and unknown accounts do not send. See [diagnostics](diagnostics.md) for permissions and receipts.
