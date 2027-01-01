# Direct messages

[Documentation](README.md)

[Incoming DMs](#incoming-dms) · [Start a DM by user ID](#start-a-dm-by-user-id)

## Incoming DMs

Send the bot a one-to-one DM, such as “Please summarize this note.” If Fluxer allows the DM and it passes the checks below, your agent replies in the same conversation. Group DMs are unsupported. [Search](messaging.md#search-messages) and [message reads](messaging.md#read-messages) are limited to the active one-to-one conversation.

**If you run the bot**, set `dm.policy` and `dm.allowFrom` (default `[]`) on the receiving account and add a matching binding. The plugin asks OpenClaw to select the agent and check the account’s DM policy. Community access and command grants do not open DMs. To change how the bot replies once it accepts a DM, see [Customize one-to-one DMs](behavior.md#customize-one-to-one-dms).

| `dm.policy` | Who can reach the agent |
| --- | --- |
| `disabled` (default) | Nobody via DM. |
| `allowlist` | Only senders on the nonempty `dm.allowFrom` list of user IDs, for example `["345678901234567891"]`. |
| `pairing` | New human senders outside the allowed set get a code. Approvals are account-specific. |
| `open` | Anyone Fluxer allows to DM the bot. Requires `"*"` in `dm.allowFrom`. |

**Only `open` accepts `"*"`**. Remove it when changing policy. The plugin uses nested DM settings only. Review any [native Doctor repairs](migration.md) before enabling the account.

For a known sender, append a direct binding like this one to the top-level `bindings` array. Replace `lab-agent` with an existing agent ID, `lab` with the receiving account ID and the numeric string with the sender’s user ID. For unknown senders, use an account-wide binding without `peer` or `guildId`. This also routes eligible community messages unless a more specific binding wins.

```json binding
{
  "agentId": "lab-agent",
  "match": {
    "channel": "fluxer-for-openclaw",
    "accountId": "lab",
    "peer": { "kind": "direct", "id": "345678901234567891" }
  }
}
```

**Pairing.** OpenClaw manages pairing requests and approvals. If the bot sends you a code, share it privately with the bot operator. Once the operator approves it, send the bot a new DM.

**For operators:** Before approving a DM-only user, set [`commands.ownerAllowFrom`](commands.md) to the intended owner. With no owner configured, the OpenClaw CLI also makes the first approved sender a command owner. Run `openclaw pairing approve fluxer-for-openclaw <code> --account <id>` for the receiving account, then ask the sender to send a new DM.

**Bot senders** must pass both `access.bots.allowFrom` and the receiving bot’s DM policy, even under `open`. For `allowlist`, put the sending bot’s user ID in both `access.bots.allowFrom` and `dm.allowFrom`. The plugin verifies the sole other participant. Bots get no pairing challenges or command privileges. [Loop limits](access-control.md#bot-loop-limits) apply.

**History.** For each bot account, the plugin uses a separate OpenClaw session for each person or bot it chats with. Existing history is not copied. Peers linked by `session.identityLinks` can share a history.

### Return to an existing DM

Ask your agent in a DM, “Send me the chart here when it’s ready.” If the chart takes time to generate, the bot can deliver it later in the same DM. **Replies do not require a `dm.outboundRecipients` entry.**

For later delivery, the plugin must have accepted a DM from the human recipient on the same account. A chat visible in Fluxer, a session, a pairing approval or an allowlist entry alone is not enough.

| What the bot does | Delivery requirements |
| --- | --- |
| Replies during an admitted turn | Automatic replies stay in the DM. The agent’s `message` tool can send text or attachments through the same bot. Only the triggering message ID is valid as an explicit `replyTo`. Without it, [automatic reply links](behavior.md#customize-one-to-one-dms) apply. |
| Sends a follow-up to an established human DM | The target is `fluxer-for-openclaw:<dm-channel-id>` on the same account. A channel ID never creates a DM. |
| Answers a queued DM | On hosts supporting queued origin preparation, automatic links point to the queued DM. With `first`, only the first part links back; with `all`, every part does. The request must omit the explicit reply ID. |
| Resumes work in the same DM without a new message from you | After a background process or subagent finishes, your agent can send the result without quoting an older message. OpenClaw must still confirm the current session for this bot and participant, and the destination must match the DM. An old message ID cannot stand in for a new message. |
| Returns a deferred final answer | The session that produced the answer must identify the same bot and participant. The request must omit the reply reference. A shared identity alias or cross-channel peer key cannot identify that conversation. |

The plugin remembers established human conversations across restarts. If the record is missing, the person must send another DM that the bot accepts. For DMs from another bot, replies are possible only during the active turn.

**Upgrading existing DM records.** Keep the original `origin` spelling for the first start after upgrading. The plugin moves the old directory to the normalized scope for the same account and bot if that destination does not exist. Hostname case, a trailing slash and an explicit default port then share the same records. Distinct origins, accounts and bots stay separate. If both directories exist, the plugin uses the normalized one, leaves the old one untouched and logs `established_dm_migration_skipped`. If a move fails or the old spelling is unknown, have the person send another admitted DM to re-establish a missing conversation.

**Who can send later?** The binding and DM policy (including any pairing approval) must still allow the conversation, and the plugin verifies the participant again. An agent’s `message` tool request must come from the participant’s own DM on the same account, agent and scoped session. Native OpenClaw actions without a tool or requester context can also deliver. A deferred final answer needs a session specific to both the account and the participant.

**Core delivery after a turn.** OpenClaw can send text or attachments, such as an image generated in the background, without a separate reply grant from the plugin. This requires the native pre-send check, the explicit account, the exact account-and-peer session and an established human DM. OpenClaw cannot use an unbound reply reference. The session identifies the destination, not the job that produced the content. Another OpenClaw-authorized delivery using the same route, such as a scheduled send, can also post there. Restrict who can arrange sends in OpenClaw.

During an active DM turn, only its authorized reply can be prepared. For example, a queued follow-up can ask you a question while it runs. OpenClaw identifies the run that sent it; the DM address alone is not enough. Supported [single-choice questions](reactions.md#agent-questions) from that follow-up have the same numbered reactions and answer cleanup as ordinary DM questions. An overlapping send may stop between parts. Already delivered parts remain visible.

**Retention.** Each record stores the conversation and participant IDs in plaintext, without message content or credentials. Keep the Gateway state and backups private. Records do not expire. Revoking access blocks delivery but leaves the record, so reauthorization can restore delivery. To forget a conversation, stop the account, remove its record under `<stateDir>/fluxer-for-openclaw/established-dms-v1/<scope-hash>/<dm-channel-id>.json` and restart. Keep the scope directory even when empty: deleting it can allow a leftover legacy directory to be migrated again on startup with the old spelling. The scope covers the instance, account and bot. A subsequent admitted human DM establishes the record again.

## Start a DM by user ID

To contact someone who has never messaged the bot, ask your agent, “Send ‘Hello!’ by DM to Fluxer user 345678901234567891.” The bot can open a conversation or reuse an existing one. **Sending by user ID always requires permission for that recipient**, even if the chat already exists.

**For operators:** Add the recipient’s user ID to `dm.outboundRecipients` (default `[]`) on the **sending bot**. For this example, set it to `["345678901234567891"]`.

**Tool reference.** The agent’s OpenClaw `message` tool uses a `user:` target with no thread or reply reference. A bare numeric target means a channel.

```json message
{
  "action": "send", "channel": "fluxer-for-openclaw", "accountId": "lab",
  "target": "user:345678901234567891", "message": "Hello!"
}
```

The plugin checks the recipient list before asking Fluxer to open or reuse the DM. Only listed user IDs qualify. This permission is independent of inbound policy, pairing, command grants and community membership. Removing a recipient’s ID blocks sends to that `user:` target but leaves independently authorized replies available.

The plugin verifies that the recipient is the only other participant. OpenClaw outbound and cross-context rules, Fluxer privacy settings, blocking and instance policy still apply. A delivery receipt cannot confirm that the recipient saw the message.

**If the recipient is another OpenClaw bot**, its operator must configure [inbound bot admission and a binding](#incoming-dms) so it can reply. To process that reply, the initiating bot must also accept and route DMs from the other bot. The other bot needs its own outbound recipient grant only to start a DM in the reverse direction.
