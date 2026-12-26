# Accounts and agent bindings

[Documentation](README.md)

When you message a bot in a community, Fluxer controls where the bot can read and post. Your Gateway settings determine which agent receives the message and who can reach it.

| Decision | Who controls it | What to check |
| --- | --- | --- |
| Can the bot read and post here? | Fluxer | Invite each bot to the community. Check **View Channel** and **Send Messages** in the destination. Outgoing files and voice need **Attach Files**. [Reactions](reactions.md#react-to-a-community-message) have additional requirements. |
| Which agent handles the message? | Top-level OpenClaw `bindings` | Match the plugin, bot account and optional community or peer. The plugin requires a matching binding and checks it against the account’s `agentId` if set. |
| May this message trigger that agent? | [Per-bot access rules](access-control.md) in the plugin | Check the community, channel and sender filters, then the mention rule. [Commands](commands.md) also require OpenClaw authorization. |
| How does the bot respond? | [Behavior settings](behavior.md) in the plugin | Mention rule, reply links, link previews, quoted context, status cards and how to display OpenClaw’s voice transcripts. Set them once and override them per community, channel type, category or channel. |

The mention rule is the only behavior setting that affects admission. It can hold back a message that passed every access filter until the bot is mentioned. It never admits a message that Fluxer, a binding or an access filter blocks.

## Common settings

Use [account diagnostics](diagnostics.md) to check a bot’s configuration and posting permissions.

Enable the plugin at `plugins.entries.fluxer-for-openclaw.enabled`. At `channels.fluxer-for-openclaw` the only settings are the master switch `enabled`, the `accounts` map and two shared behavior blocks. Put `bindings`, `commands` and `diagnostics` alongside `channels` at the top level.

Configure **every bot** under `channels.fluxer-for-openclaw.accounts.<id>`. Credentials, access, DM grants, voice permissions and delivery settings are never inherited. Only these defaults are shared:

- [`behavior`](behavior.md#behavior-precedence) applies to all conversations unless a more specific setting overrides it.
- [`dm.behavior`](behavior.md#customize-one-to-one-dms) overrides ordinary behavior in one-to-one DMs. A named bot can override individual DM fields again.

| Setting | Default or requirement | Use |
| --- | --- | --- |
| `enabled` | Off per account unless explicitly `true` | Enable each bot separately. Root `false` disables **all** bots; omitting it leaves each account’s switch in control. Setting root `true` alone creates no account. |
| `origin` | Required when enabled | Use `https://fluxer.com` for Fluxer Cloud. For self-hosting, use an HTTPS origin without credentials, path, query or fragment. The public API and secure WebSocket must share its host and port. |
| `agentId` | Optional | Reject a binding that selects a different agent. Omit to let different bindings select different agents. |
| `accounts` | Optional, root only | Map account IDs to complete bot configurations. Account and agent IDs use 1–64 lowercase letters, digits, underscores or hyphens, starting with a letter or digit. The account names `default`, `constructor` and `prototype` are reserved. |
| `token` | Required for every enabled bot | Prefer a SecretRef with `source` (`env`, `file`, `exec` or `store`), `provider` and `id`. A nonblank string is also accepted. Use distinct tokens on the same origin. There is no automatic environment fallback. |
| `logLevel` | `info` | Choose `debug`, `info`, `warn` or `error`. [Delivery tracing](diagnostics.md#trace-a-missing-reply) is separately opt-in. |
| [`inboundRecovery`](#recover-waiting-text-after-a-restart) | Disabled | Keep references to waiting human text in OpenClaw state for restart recovery. |
| [`presence`](#public-bot-presence) | Unset | Default availability and optional public activity for this bot only. |
| `behavior` | Unset | Chat behavior for every conversation of this bot. At the root, it supplies the shared default for all bots. See [Inherit chat behavior](behavior.md). |
| `communities` | Unset | Behavior overrides keyed by community ID, with optional channel type, category and channel levels. Grants no access. |

To extend the [setup example](setup.md), add IDs to `access.channelIds`. Review [community access](access-control.md) and [DM policy](direct-messages.md#incoming-dms) separately.

## When the inbound queue fills

For each running bot account, the plugin accepts up to **64 pending messages per conversation** and **256 in total**. The last 32 pending places are for conversations with no pending message. This keeps a backlog in one channel from filling the account queue. These are counts, not byte limits or a guarantee of service if many chats fill the account at once.

Pending work includes route registration, waiting on a shared session, recovery writes and reads, and media preparation. Once the plugin calls OpenClaw to dispatch a turn, the reply no longer uses a pending place. Ordering, duplicate protection and reply callbacks still need memory. The plugin therefore also limits **all outstanding ordinary messages to 512** per account, including pending work and turns still waiting for OpenClaw to finish. Stop and approval decisions keep their separate queues and access checks.

At capacity, the plugin rejects the **new** message before registering it or writing it for recovery. It does not evict accepted messages, keep an overflow queue, send a chat notice or retry automatically. A later delivery of the rejected ID can be admitted; delivery is not guaranteed. Look for [the overload warning](diagnostics.md#inbound-overload).

## Recover waiting text after a restart

Add this object to a named account and restart the account:

```json
{
  "accounts": {
    "lab": {
      "inboundRecovery": {
        "enabled": true,
        "maxAgeMinutes": 15,
        "maxEntries": 32
      }
    }
  }
}
```

Only `enabled: true` opts in. At startup, `maxAgeMinutes` (default 15) excludes messages that have reached that age. `maxEntries` (default 32) keeps the most recently updated pending records per account. Both are non-negative integers. Set either to `0` to disable that limit, or both to `0` for unlimited pending recovery. This can increase storage and startup work. Neither limit applies while waiting during normal operation or after a message qualifies at startup.

The [live limits](#when-the-inbound-queue-fills) also bound how many startup records can be scheduled at once. The recovery index still scales with the configured startup retention. Older eligible records enter the window as places open. New messages cannot jump ahead of unscheduled records for the same conversation or linked DM session; they are rejected until those records have been scheduled.

Leave it off for the normal memory-only queue. Use one running gateway per account, persistent OpenClaw state and a bot that can read message history. No extra service or plugin database is needed.

- **What can return?** Admitted, bound human text in community channels and one-to-one DMs. Thread messages, replies (including question answers), bot messages, stops, approvals, commands, stickers, attachments and voice stay outside recovery. To avoid interpreting replayed text as a command, text containing a slash or starting with `!` also stays in memory.
- **When is it protected?** Only after OpenClaw commits the guarded enqueue. Missed events, startup buffering, admission, queue overflow and interrupted writes are not guaranteed. On startup the SDK drain recovers eligible abandoned claims. The plugin reads waiting messages again from Fluxer, checks the bot, origin, sender, destination, text and mention, and uses current access, pairing and binding checks. It does not issue a pairing challenge during replay. Changed agent or session, revoked access, edits, missing history or a failed lookup can drop the message.
- **When does protection end?** The plugin confirms completion of the exact claim **before** starting the turn, not after sending a reply. This deliberately favors losing a turn over repeating its effects. A crash in that gap, an ambiguous completion, or a later dispatch error can lose work. No automatic replay of a started turn, no guarantee of exactly-once processing and no outbound recovery. A failed reservation does not stall later messages. An earlier pending message may be recovered on a later restart, out of order. If SDK storage is unavailable there is no fallback dispatch for a failed durable admission.
- **What remains on disk?** Account-scoped message, channel, community and sender IDs, timestamps, queue bookkeeping and hashes for identity, binding and message verification. No message bodies, names, credentials or media URLs in these records. Hashes are not encryption. Only startup pruning applies the configured pending limits. At startup and after drain passes the SDK also prunes failed records (15 minutes or 32 entries) and completed markers for duplicate detection (24 hours or 2,048 entries). Claims have their own SDK lifecycle. This is not secure erasure or background cleanup while disabled. Re-enabling can recover still-eligible records. After marker removal or state loss a repeated gateway event can run again.

## Public bot presence

Presence applies to **everyone who can see this bot**, not just the requesting channel. Omit `presence` to leave the gateway’s behavior unchanged. For a default, merge this fragment into the channel configuration:

```json
{
  "accounts": {
    "lab": {
      "presence": { "status": "online", "activity": "Office hours until 16:00 UTC" }
    }
  }
}
```

Choose `online`, `idle`, `dnd` (do not disturb) or `invisible` (appears offline). The optional `activity` is Fluxer’s custom status text: one nonblank line, at most 128 UTF-16 code units. Use only text explicitly intended for public display. Never copy private messages or session details into it.

An OpenClaw owner can use the `set-presence` message action from an authorized community text channel. Specify the bot’s `accountId` and the current numeric `channelId` (not `target`) for authorization. No message is posted. If the command policy changes during a request, ask again under the new policy. For example:

> Set the lab bot’s presence to idle with the public activity “Back at 14:00 UTC”.

- Supply the public text in `activityState`. Only `custom` is supported; `activityType` is optional. Rich activities, `activityName`, `activityUrl`, custom emoji fields and expiry are not supported.
- To **clear the text**, send a status without activity fields. To **restore the default**, send `status: "default"` without activity fields. With no configured default this sets `online` and clears the text.
- The plugin reapplies the last submitted presence when it reconnects to the Fluxer gateway or resumes the connection. Restarting the account discards the override and uses its configuration again. A successful submission is not confirmation that the server accepted the text or that a client displayed it.

## Choosing an account

The plugin counts configured account IDs, not connected bots. With exactly one ID it uses that ID when no account is specified. With zero or multiple IDs there is no usable plugin default: `default` denotes a disabled placeholder, not a bot. An empty map lists no bots. Explicit `default`, unknown IDs and disabled accounts never fall back to another bot.

For explicit and scheduled sends, set `accountId` to the intended bot, especially with several accounts. OpenClaw can choose an account **before** calling the plugin: after an explicit selection it can use the session’s account, then the agent’s first bound account. Do not rely on binding order. Old sessions with account ID `default` can fail with `channel=last`; [update deliveries](migration.md) explicitly.

**Session history.** For each bot account, the plugin uses a separate OpenClaw session per community channel, even with the same agent or `session.groupScope: "main"`. A [public thread](#public-threads) can start with a snapshot of its parent session.

## Public threads

To keep a discussion in an active public thread, mention the bot **inside the thread**. Its reply stays there. If you reply to a message in the parent text channel instead, the conversation stays in that channel.

**For operators:** OpenClaw checks an explicit thread channel binding before the parent binding. Use the actual Fluxer IDs for bindings. The parent must be an allowed channel. Sender restrictions on both parent and thread apply. Channel behavior inherits from the parent, with a more specific thread override if configured.

On the first turn, if the same agent and bot account handle both conversations, the plugin asks OpenClaw to fork the parent session. This is a snapshot **when the thread is first processed**, not a cut at the selected message. Your agent may therefore know about later parent messages. The plugin can also pass along a readable starter message as context. OpenClaw may skip copying a missing or oversized parent. With a guild history cutoff, the thread starts without parent context. The plugin does not fetch a replacement history. Later turns use the separate thread session. Recreating a thread with a different creation timestamp starts a new session.

Both the sender and bot need parent visibility, history access and permission to send in threads. Private, announcement, archived and locked threads, unsupported parent types and threads without a verifiable creation time are excluded. The bot does not create or reopen threads. Reaction command menus and inbound restart replay are not supported in threads.

OpenClaw can deliver text and attachments, including background-generated images, directly to the thread ID with the matching account and exact thread session. An optional thread ID must agree with the destination. The plugin checks the current agent binding, community, parent access, creation time, history cutoff and bot permissions before each post. There is no fallback to the parent. A send from a thread session that explicitly addresses an allowed community channel (including the parent) without a thread ID follows normal channel rules. OpenClaw authorizes the send: it does not supply an authenticated author for background deliveries, so sender restrictions are checked at intake, not repeated on that path. This does not enable other thread actions such as reading history or managing reactions.

**Approvals:** In-thread approval prompts and decisions (including `/approve`) are not supported. Requests may time out. Start work that requires approval in a regular channel or DM instead. The plugin does not redirect approval prompts to the parent.

If a thread previously behaved like an ordinary channel, its old channel session is not imported into the new thread session.

## Binding precedence

Use `"channel": "fluxer-for-openclaw"` and the bot’s `accountId` in each `match`. Use raw numeric Fluxer IDs as strings. Among these bindings, OpenClaw selects the most specific match.

| Priority | Additional fields in `match` | Scope |
| --- | --- | --- |
| 1 | `"peer": {"kind":"channel","id":"234567890123456781"}` | One community channel |
| 1 | `"peer": {"kind":"direct","id":"345678901234567891"}` | DMs from this user ID |
| 2 | `"guildId": "123456789012345678"` | One community, excluding DMs |
| 3 | None | Account-wide fallback, including admitted DMs |

Setting the bot’s `agentId` alone creates no binding. If it disagrees with the winning binding, the plugin ignores the message without trying a broader match. Expanding `access.communityIds` also requires a binding that covers the additional communities. Behavior settings never select an agent.

For example, set `FLUXER_LAB_TOKEN` in the protected Gateway environment and merge this named account and its bindings into your configuration. Replace the sample IDs and origin. Use two agents already configured in OpenClaw. The bindings route the first channel to `qa-agent` and the second to `lab-agent`. Both channels require a mention or direct reply.

```json
{
  "channels": {
    "fluxer-for-openclaw": {
      "accounts": {
        "lab": {
          "enabled": true,
          "origin": "https://fluxer.example",
          "token": { "source": "env", "provider": "default", "id": "FLUXER_LAB_TOKEN" },
          "access": {
            "communityIds": ["123456789012345678"],
            "channelIds": ["234567890123456781", "234567890123456782"]
          },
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
