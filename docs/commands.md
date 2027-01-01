# Commands and reaction menus

[Documentation](README.md)

**In Fluxer:** Send a [session command](#session-commands) as a text message in a conversation you can already use. If the bot requires a mention, select it from the mention picker or reply directly to one of its messages. A standalone [`/stop`](#stopping-a-request) is an exception. For example, send `@Bot /model` to [choose a model](#reaction-menus). The Fluxer plugin treats messages from other bots, voice transcripts and messages with attachments as content, not commands.

**On the Gateway:** Enable text commands and grant access to trusted users at the **top level** of your OpenClaw configuration.

```json openclaw
{
  "commands": {
    "text": true,
    "allowFrom": { "fluxer-for-openclaw": ["345678901234567891"] }
  }
}
```

This grants OpenClaw command access beyond the menus. Community and DM allowlists alone do not authorize commands. Use these ID formats for command grants.

| Configured Fluxer origins | `commands.allowFrom["fluxer-for-openclaw"]` entry | Explicit `commands.ownerAllowFrom` entry |
| --- | --- | --- |
| One | `345678901234567891` | `fluxer-for-openclaw:345678901234567891` |
| Several, including disabled accounts | `lab:345678901234567891` | `fluxer-for-openclaw:lab:345678901234567891` |

Use the configured account ID in qualified grants, never `default`. The same grant format applies to the global `commands.allowFrom["*"]` fallback. A list entry of `"*"` authorizes every otherwise eligible human in scope. Owner checks also apply to ordinary messages. Keep raw IDs for pairing and DM access.

## Sender verification and Gateway permissions

For accounts on one Fluxer origin, the plugin passes the human author's stable ID from a native community post or DM to OpenClaw's channel ingress. The evidence belongs to that message, account and route. Bot posts, reaction-generated commands and live microphone events do not carry this proof. With multiple configured origins the plugin keeps qualified command identities and does not attest bare sender IDs.

This does **not** grant operator access. OpenClaw 2026.12.16 binds verified channel identities to Gateway permissions only for bundled channels or installations it recognizes as trusted official plugins. An ordinary third-party installation can therefore support owner-only commands but still refuse operator actions. On a trusted installation, review explicit owner grants before upgrading: a verified owner can receive Gateway administrative permissions. See [OpenClaw channel identity links](https://docs.openclaw.ai/concepts/user-model#channel-identity-links).

## Voice channel and browser sharing

> **Experimental:** This applies to voice calls, screen sharing, live microphone input and [spoken replies in the call](media.md#replies-to-live-speech), not ordinary voice notes.

The Fluxer plugin adds four commands for authorized owners. Use the same bot and session for all four. They control the **configured voice channel**, which may not be the one you’re in.

- `@Bot /join` brings the bot into the call muted. `@Bot /leave` ends the bot’s call and any active share.
- With [text session invitations](media.md#continue-a-text-session-in-voice) enabled, use `@Bot /join here` from the text channel or `@Bot /join from #development` in the configured voice room’s chat.
- `@Bot /share` brings the bot into the call if needed and shares a new, blank tab from OpenClaw’s managed browser. It does not show your desktop or an existing tab. Send the command without a URL or other argument.
- `@Bot /unshare` stops the video but leaves the bot in the call.

**Setup:** [Enable voice calls](media.md#share-a-new-browser-tab-in-a-voice-channel) first. Both sharing commands also require `voiceCall.screenShare.enabled`.

Only individually authorized speakers can use [`@Bot /listen` and `@Bot /unlisten`](media.md#experimental-live-microphone-input-one-speaker) in the voice room’s chat. Owning the bot does not automatically make you the speaker.

The bot’s replies to all six commands name the configured voice room. Acknowledgements use the invoking chat's
inherited `messages.replyToMode`: `off` posts without a reference, `first` links the
first successful post per command, and `all` links every post. With no override,
the acknowledgement replies to the command. For `/leave` the bot posts
“Leaving” before disconnecting and edits that post to “Left” on confirmation.
An edit keeps the original reference. If posting or editing the notice fails,
the bot uses the normal command response.

## Session commands

These are OpenClaw commands. The Fluxer plugin handles `/stop` directly and adds reaction menus for four session settings.

| Command | What it does |
| --- | --- |
| `/new` | Start a fresh conversation context through OpenClaw’s session reset handling. |
| `/status` | Show the current session status without a menu. |
| `/stop` | [Request a stop](#stopping-a-request) while the bot prepares media or handles an active request in this conversation. Recognized stop phrases such as `stop` and `/stop.` follow the same access checks. They cannot cancel a future turn or another conversation sharing the session. |
| `/approve <id> <decision>` | [Decide a pending request](approvals.md) in the originating conversation, even while the agent is waiting. Not supported in threads. |
| `/model` | Choose a provider and then a model for the session. Check the displayed runtime, billing and sign-in information before selecting. |
| `/think` | Select a thinking level supported by the current model. |
| `/reasoning` | Choose how OpenClaw displays reasoning. |
| `/verbose` | Change the session’s verbosity level. |

## Reaction menus

**The plugin’s reaction menus are on by default** in community channels and one-to-one DMs for users with command permission. Menus are unavailable in [threads](accounts.md#public-threads). OpenClaw handles commands as text when menus are off or when you supply an argument such as `/verbose on`.

**In Fluxer:**

1. Send `/model`, `/think`, `/reasoning` or `/verbose` without arguments. In a new community text channel, this can be your first message. The plugin asks OpenClaw to create the session without calling a model, so you can pick one before your first chat message.
2. Click or tap a number reaction under the menu to choose an item. The bot adds the numbers shown on each page, including the model list after you choose a provider. Use 1️⃣–8️⃣ for choices, 9️⃣ for the previous page and 🔟 for the next when shown.

Only the person who opened the menu can choose an option. Each page accepts one selection. A new page or submenu starts a fresh timer (120 seconds by default; the operator can set `timeoutSeconds` from 1 to 3600).

If a number is missing, add the matching reaction yourself. The menu stays active even if Fluxer prevents the bot from adding reactions. In communities, check the bot's **Read Message History** and **Add Reactions** permissions.

Menus and [approval requests](approvals.md#respond-to-a-request) share reaction handling, not permissions. Numbers select options only on the matching menu page. An approval emoji cannot select a menu item, and a number cannot approve a command.

The plugin rechecks access and session state before passing your choice to OpenClaw. In a DM, the requester still needs [DM access](direct-messages.md#incoming-dms) and command permission. A reaction never starts pairing.

Available choices depend on OpenClaw and the selected model. A DM without a session, a locked model, a missing catalog or unknown thinking levels can lead to a text response. Reopen the menu after a catalog change, configuration reload or reset. A reset during selection can apply the change to the new session.

**On the Gateway:** Set `behavior.reactionMenus.enabled` to `false` on the Fluxer account to turn off all four menus. To keep `/verbose` text-only and allow 60 seconds per page, merge this fragment into the account settings.

```json
{
  "behavior": {
    "reactionMenus": {
      "commands": { "verbose": false },
      "timeoutSeconds": 60
    }
  }
}
```

Each field inherits independently across [behavior scopes](behavior.md#behavior-precedence). The `model`, `think`, `reasoning` and `verbose` switches under `reactionMenus.commands` default to `true` and take effect only when `enabled` is `true`. For menus only in DMs, set `behavior.reactionMenus.enabled` to `false` on the account and `dm.behavior.reactionMenus.enabled` to `true`.

## Command reply links

### Stopping a request

Send `/stop` as a **new text message in the same conversation**. If you have command access and text commands are enabled, you can send just `/stop` even where mentions are normally required. This exception does not apply to phrases like `stop`, replies to someone else or other commands.

**Several bots in the channel?** Each bot that accepts your command can act on a bare `/stop`. To address one bot, select it from the mention picker and send `@Bot /stop`. To interrupt a request in a public thread, send the command inside that thread, not in its parent channel or in a DM.

For each authorized stop request, the bot reports what it could do in the current conversation:

- **Stop requested.** The plugin signalled the active request. This does not confirm that all work has finished.
- **Stop already requested.** The same request is still active and has already received a stop signal.
- **No matching active Fluxer request to stop here. Background work may still be running.** There was no matching request when the command arrived, or it ended or changed before the plugin could signal it.

A delayed stop never transfers to the next request, including in a thread. Separate background jobs and later replies from them can continue. A “Waiting for background work” or “Continuing background work” card shows activity, not control over that job. To stop an independent job, use the tool that started it. See [#421](https://github.com/reisball/fluxer-for-openclaw/issues/421).

**Example: two requests in one thread.** You send `/stop` while the bot is preparing a file for request A. While the plugin checks thread access, A finishes and request B starts. The bot reports no matching request for your stop. B continues. Send another `/stop` only if you also want to interrupt B.

**No acknowledgement?** Check that the bot can see and reply in this conversation, that you addressed the right bot, and that your account has [command access](#commands-and-reaction-menus). A voice note or an attachment with `/stop` in the caption is not a stop command. If the bot says there is no active request but you still see a waiting card, [check the background job](known-issues.md#background-work-may-continue-after-stop) before repeating the original task.

### Reply settings

The effective [`messages.replyToMode`](behavior.md#reply-links-and-quoted-text) applies to immediate `/stop` acknowledgements and reaction menus in channels and DMs. Notices, menu pages and the selection result all belong to one command.

| Mode | Which messages link back? |
| --- | --- |
| Unset | The stop acknowledgement links to `/stop`. Menu pages and model results stand alone. OpenClaw’s confirmations for the other three settings reply to the selected menu message. |
| `off` | None. |
| `first` | Only the first successful post links to the original command. |
| `all` | Every post links to the original command, including later pages and the result. |
