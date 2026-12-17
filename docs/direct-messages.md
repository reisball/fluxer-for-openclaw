# Direct messages

[Documentation](README.md)

[Incoming DMs](#incoming-dms) · [Start a DM by user ID](#start-a-dm-by-user-id)

## Incoming DMs

Fluxer must permit the DM. Set `dmPolicy` and `allowFrom` (default `[]`) on the receiving bot and supply a matching binding. Community access and command grants do not open DMs. Group DMs are unsupported. To change replies after admission, see [Customize one-to-one DMs](behavior.md#customize-one-to-one-dms).

| `dmPolicy` | Who can reach the agent |
| --- | --- |
| `disabled` (default) | Nobody via DM. |
| `allowlist` | Use a nonempty `allowFrom` list of sender IDs, for example `["345678901234567891"]`. |
| `pairing` | New human senders outside the allowed set get a code. Approvals are account-specific. |
| `open` | Anyone Fluxer allows to DM the bot. Requires `"*"` in `allowFrom`. |

**Remove the wildcard when leaving open access.** It also permits everyone under `pairing` or `allowlist`.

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

Before approving a DM-only user, set [`commands.ownerAllowFrom`](commands.md) to the intended owner. With no owner configured, the CLI also makes the first approved sender a command owner. Run `openclaw pairing approve fluxer-for-openclaw <code>` (add `--account <id>` for a named bot), then ask the sender to send a new DM.

**Bot senders** must pass both `botAllowFrom` and the receiving bot’s DM policy, even under `open`. For `allowlist`, put the sending bot’s user ID in both `botAllowFrom` and `allowFrom`. The plugin verifies the sole other participant. Bots get no pairing challenges or command privileges. [Loop limits](access-control.md#bot-loop-limits) apply.

**History** stays separate by account and peer for named bots. The default bot honors OpenClaw’s effective DM scope except for `main`, including implicit `main`, which uses account-and-peer history instead. Existing history is not copied. Peers linked by `session.identityLinks` can share a history.

### Return to an existing DM

| Task | Target and requirements |
| --- | --- |
| Reply during an admitted turn | Automatic replies stay in the DM. The `message` tool can send text or attachments through the same bot. Only the triggering message ID is valid as an explicit `replyTo`. Omit it to use [automatic reply links](behavior.md#customize-one-to-one-dms). |
| Send later to an established human DM | Use `fluxer-for-openclaw:<dm-channel-id>` on the same account. An admitted inbound human DM must have established the conversation first. A session, pairing approval or allowlist entry alone is insufficient. |
| Return a deferred final answer | The producing session must identify the same bot and participant. Omit the reply reference. A destination session alone, shared identity alias or cross-channel peer key cannot authorize it. |

The plugin remembers established human conversations across restarts. If the plugin has no record of an existing conversation, the user must send an admitted DM first. Bot DMs permit replies during the turn only. Channel-ID sends never create DMs.

**Upgrading existing DM records.** Keep the original `origin` spelling for the first start after upgrading. Fluxer moves the old directory to the normalized scope for the same account and bot if that destination does not exist. Hostname case, a trailing slash and an explicit default port then share the same records. Distinct origins, accounts and bots stay separate. If both directories exist, Fluxer uses the normalized one, leaves the old one untouched and logs `established_dm_migration_skipped`. If a move fails or the old spelling is unknown, have the person send another admitted DM to re-establish a missing conversation.

Later delivery requires a current matching binding, DM policy (including any pairing approval) and verified participant. A `message` tool request must come from the participant’s own DM on the same account, agent and scoped session. Host-native actions without a tool or requester context can also deliver. A deferred final answer needs an account-and-peer session, though a sole default bot also accepts a bound `per-channel-peer` session.

During an active DM turn, only its authorized reply can be prepared. An overlapping send may stop between parts. Already delivered parts remain visible.

**Retention.** Each record stores the conversation and participant IDs in plaintext, without message content or credentials. Keep the Gateway state and backups private. Records do not expire. Revoking access blocks delivery but leaves the record, so reauthorization can restore delivery. To forget a conversation, stop the account, remove its record under `<stateDir>/fluxer-for-openclaw/established-dms-v1/<scope-hash>/<dm-channel-id>.json` and restart. Keep the scope directory even when empty: deleting it can allow a leftover legacy directory to be migrated again on startup with the old spelling. The scope covers the instance, account and bot. A subsequent admitted human DM establishes the record again.

## Start a DM by user ID

On the **sending bot**, add the recipient’s user ID to `outboundDmRecipients` (default `[]`). For this example, set it to `["345678901234567891"]`. Then use the OpenClaw `message` tool with a `user:` target and no thread or reply reference.

```json message
{
  "action": "send", "channel": "fluxer-for-openclaw", "accountId": "lab",
  "target": "user:345678901234567891", "message": "Hello!"
}
```

Only listed user IDs qualify. A bare numeric target means a channel. This permission allows initiation without prior contact, independently of inbound policy, pairing, command grants or community membership. Removing an ID revokes initiation while leaving independently authorized replies available.

Fluxer opens or reuses the one-to-one conversation. The plugin verifies the sole peer. OpenClaw outbound and cross-context rules, Fluxer privacy settings, blocking and instance policy still apply. A delivery receipt cannot confirm that the peer saw the message.

For another OpenClaw bot to reply, configure [inbound bot admission and a binding](#incoming-dms) there. To process that return message, configure reciprocal admission and routing on the initiating bot. Only independent initiation in the reverse direction needs another outbound recipient grant.
