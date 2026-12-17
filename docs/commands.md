# Commands and reaction menus

[Development documentation](README.md) · [Published version](README.md#published-version)

Type commands in a conversation where you already have chat access. Mention or reply to the bot where required. Bot messages, voice transcripts and messages with attachments are treated as content. Enable text commands and grant access to trusted users at the **top level** of the OpenClaw configuration.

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

Use `default` for the unnamed bot in qualified IDs. The same grant format applies to the global `commands.allowFrom["*"]` fallback. A list entry of `"*"` authorizes every otherwise eligible human in scope. Owner checks also apply to ordinary messages. Keep raw IDs for pairing and DM access.

## Session commands

| Command | What it does |
| --- | --- |
| `/new` | Start a fresh conversation context through OpenClaw’s session reset handling. |
| `/status` | Show the current session status without a menu. |
| `/stop` | Interrupt active media preparation or dispatch in this conversation. Recognized stop phrases such as `stop` and `/stop.` follow the same access checks. They cannot cancel a future turn or another conversation sharing the session. |
| `/approve <id> <decision>` | [Decide a pending request](approvals.md) in the originating conversation, even while the agent is waiting. |
| `/model` | Choose a provider and then a model for the session. Check the displayed runtime, billing and sign-in information before selecting. |
| `/think` | Select a thinking level supported by the current model. |
| `/reasoning` | Choose how OpenClaw displays reasoning. |
| `/verbose` | Change the session’s verbosity level. |

## Community menus

Send `/model`, `/think`, `/reasoning` or `/verbose` without arguments. React to the current menu with 1️⃣–8️⃣ to choose an item, 9️⃣ for the previous page or 🔟 for the next when offered. Each menu message accepts one selection by the requester within two minutes. Access and session checks run again on selection.

DMs use OpenClaw’s native text handling without reaction menus. Explicit values such as `/verbose on` also use text handling. Available options and other native commands depend on OpenClaw and the selected model. A new session, locked model, missing catalog or unknown thinking levels can lead to a text response. Reopen the menu after a catalog change, configuration reload or reset. A reset during selection can apply the change to the new session.
