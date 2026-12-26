# Migrating an existing configuration

[Documentation](README.md) · [New setup](setup.md) · [Configuration reference](configuration.md)

**Upgrading from a version before v0.5.0 to v0.5.0 or later?** Migrate your configuration manually, even for one bot. The plugin rejects obsolete paths. It does not convert them or provide aliases. For a new installation, use [the setup guide](setup.md) instead.

[Upgrade steps](#upgrade-steps) · [One bot before and after](#one-bot-before-and-after) · [Field reference](#name-every-account) · [Verification](#verify-before-switching) · [Rollback](#rollback)

## Upgrade steps

1. **Back up the working installation.** Record the plugin version and installation source. Keep a protected copy of the complete configuration and a way to restore the matching plugin. Check the [runtime requirements](../README.md#requirements), especially if you still use Node.js 22.
2. **Record what each bot does now.** Note its agent, allowed communities, channels and senders, mention rules, DMs and command permissions. Include defaults you rely on, not just settings written in the file.
3. **Prepare the plugin’s V2 configuration on a copy.** Start with the [example](#one-bot-before-and-after) or the [field reference](#name-every-account). Update bindings and scheduled deliveries too. Keep unrelated OpenClaw settings and other bots intact.
4. **Switch the plugin and configuration together.** Pause scheduled sends and stop the Gateway before replacing the active files. Update the plugin using your existing installation method and put the migrated configuration in place. Do not start the Gateway with mismatched versions.
5. **Validate before starting.** Run `openclaw config validate` with the new plugin installed. Resolve any errors, then start the Gateway and run `openclaw channels status --probe`. [Check routing and access](#verify-before-switching) before resuming scheduled sends. If the checks fail, [roll back](#rollback).

### Which version are you coming from?

- **v0.4.0:** Use the field mappings below directly.
- **v0.3.x:** First translate any old `statusCard*` or `behavior.toolProgressMessages` settings using the [v0.4.0 mapping](https://github.com/reisball/fluxer-for-openclaw/blob/v0.4.0/docs/migration.md#migrate-status-cards). Then apply the [V2 card mappings](#migrate-status-cards). Check the [reaction menu defaults](#reaction-menus) for your target version.
- **v0.1.0 or v0.2.0:** Move your single root bot to a named account as shown below. Keep its community restriction even though later versions make it optional. Follow the same card mapping if you used status cards. Review [reply links](behavior.md#reply-links-and-quoted-text) and keep DMs disabled unless you intend to allow them.

These are configuration steps, not instructions to install intermediate releases. The detailed tables below use v0.4.0 field names.

## One bot before and after

This example keeps one bot in one trusted channel of one community, routed to the same agent. The Gateway already has `FLUXER_BOT_TOKEN` in its protected environment. Replace the sample origin, IDs and agent name with yours. Merge these sections into your existing file. Do not replace unrelated settings.

**Before v0.5.0** — the bot lives at the channel root. Its binding uses `default`.

```text
{
  "plugins": { "entries": { "fluxer-for-openclaw": { "enabled": true } } },
  "channels": {
    "fluxer-for-openclaw": {
      "enabled": true,
      "origin": "https://fluxer.example",
      "agentId": "example-agent",
      "guildId": "123456789012345678",
      "channels": { "234567890123456781": {} }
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

**After upgrading to v0.5.0** — the new account ID `lab` appears in both the account map and the binding. The binding still uses `guildId`; only the plugin’s access filters change names.

```json
{
  "plugins": { "entries": { "fluxer-for-openclaw": { "enabled": true } } },
  "channels": {
    "fluxer-for-openclaw": {
      "enabled": true,
      "accounts": {
        "lab": {
          "enabled": true,
          "origin": "https://fluxer.example",
          "agentId": "example-agent",
          "token": { "source": "env", "provider": "default", "id": "FLUXER_BOT_TOKEN" },
          "access": {
            "communityIds": ["123456789012345678"],
            "channelIds": ["234567890123456781"]
          },
          "behavior": { "requireMention": false }
        }
      }
    }
  },
  "bindings": [
    {
      "agentId": "example-agent",
      "match": {
        "channel": "fluxer-for-openclaw",
        "accountId": "lab",
        "guildId": "123456789012345678"
      }
    }
  ]
}
```

**Why `requireMention: false`?** The old example used a `channels` map, not the singular `channelId`. With no other mention rule, humans could address the bot without a mention. V2 would require one by default. Keep `false` **only** if that was the intended behavior. If you previously used `channelId` with no override, use `true` instead or keep the V2 default. See [per-channel mention settings](#per-channel-mention-settings) for exceptions.

For this example, a plain message from an allowed human in the listed channel should still reach `example-agent`. A message in a different channel or a DM should not. A valid configuration alone does not prove that routing and access are correct.

## Name every account

The channel root is `channels.fluxer-for-openclaw`. Keep only `enabled`, `accounts`, shared `behavior` and shared `dm.behavior` there.

1. Keep all existing named IDs. Move an actual root bot (formerly `default`) to a **new, unused** `accounts.<id>`. Stop on collisions; never merge bots. The names `default`, `constructor` and `prototype` are reserved. Do not invent a bot for root defaults alone.
2. Copy each bot’s `origin`, `enabled`, `logLevel`, `directory`, existing `agentId` restriction and `token` to its account. For the former root bot, explicitly reference the previous credential, for example `"token": {"source":"env","provider":"default","id":"FLUXER_BOT_TOKEN"}`. Setting an environment variable alone no longer selects it. The SecretRef provider named `default` is not an account ID.
3. Choose root `enabled` separately. It gates **all** accounts, not just the former root bot. Preserve each bot’s intended activation, including any previously disabled by the master switch. No configured account means no bot.
4. Update every affected top-level [binding](accounts.md#binding-precedence) with the new `match.accountId`. Preserve OpenClaw’s native `match.guildId` and `peer` format. The plugin checks the bot’s `agentId` against the agent OpenClaw selected. It cannot replace a binding. Update account-qualified [command and owner grants](commands.md), including global fallbacks, and verify who still has elevated access.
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

Leave an unset reply mode unset: it differs from `off`, `first` and `all`. Keep the old flat `linkPreview` as the outbound switch (default `true`). Explicit and scheduled text now also inherit [destination settings](behavior.md#what-behavior-settings-do-not-change); polls still use the switch alone. For example, flat `false` with bot behavior `true` becomes `outbound.linkPreview: false` and `behavior.messages.linkPreview: true`. Do not change top-level OpenClaw `messages`. In nested objects keep explicit `false`, `0` and `off` values; arrays replace inherited lists. Experimental calls and sharing are separate opt-ins, not v0.4.0 settings to migrate.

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

Review [preview visibility](live-status-cards.md): activity rows from OpenClaw may include paths or search terms even with `commandText: "status"`. For answer-only previews choose `partial` with `streaming.preview.toolProgress: false`; choose `off` for no preview.

## Reaction menus

Move `behavior.fluxer.reactionMenus` to `behavior.reactionMenus`. Keep `enabled` and `timeoutSeconds` there, but move `model`, `think`, `reasoning` and `verbose` under `reactionMenus.commands`.

In v0.5.0–v0.5.2, menus were off by default. Starting with v0.5.3, [menus](commands.md#reaction-menus) are on by default in community channels and one-to-one DMs. Explicit settings still apply. To keep text commands without menus, set `behavior.reactionMenus.enabled` to `false`. To disable menus only in DMs, set `dm.behavior.reactionMenus.enabled` to `false`.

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

Before starting the Gateway, review the full paths of any rejected settings from `openclaw config validate`. After startup, check `openclaw doctor` and `openclaw security audit`. Compare old and new effective values per bot, including empty lists, denied senders, public, private and unknown visibility, DMs and command ownership. In a trusted test channel check bindings, automatic replies, previews, explicit sends and scheduled deliveries separately. Verify disabled and unknown accounts do not send. See [diagnostics](diagnostics.md) for permissions and receipts.

## Rollback

If the new configuration fails validation, keep the Gateway stopped. If a live check fails, stop it again. Restore the **previous plugin version and its matching configuration** together, including the original bindings and scheduled delivery targets. Validate with the restored version, then start the Gateway and check the original bot and agent in a trusted channel before resuming jobs. Restoring configuration does not undo sent messages or move session history between account IDs.
