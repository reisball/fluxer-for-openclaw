# Approval requests

[Documentation](README.md)

## Which requests support reactions?

- **Exec:** forwarded session requests on OpenClaw 2026.12.7 or later. See the example below.
- **Plugin:** forwarded session requests on the same hosts. Configure `approvals.plugin` separately from `approvals.exec` if you want plugin forwarding. Only the decisions offered by OpenClaw are shown. A channel that cannot enforce a configured scoped reviewer policy may not receive the prompt.
- **OpenClaw changes (system agent):** on hosts with native system approval routing, the original active conversation can show 👍 for one change and 👎 to deny. Permanent approval is not available. This uses the native system route, not the exec forwarding switch. A decision and successful application of a change are different events.

The original conversation may be a community channel or one-to-one DM. The channel does not add decision reactions to arbitrary forwarded copies. The controls need a matching live account, conversation and human turn. If there is no legend, use the commands offered on the request or review it in OpenClaw. If the bot cannot add a listed emoji, add that reaction manually. The text route remains available.

When a native system change expires, Fluxer can send one timeout notice in the original DM if the account, participant, route and current policy still permit delivery. A timeout does not establish whether the change was applied. A change approved before the deadline can finish later; check OpenClaw before retrying. An application result can arrive after the deadline if the timeout has not already settled the request. This does not extend the approval window. A terminal notice is attempted at most once; after a failed or uncertain send, check OpenClaw for the result.

Adapter tests use simulated Fluxer delivery. The native system route and plugin reaction flow still need live-client confirmation.

## Exec approvals

OpenClaw sends the command and available decisions as a text message. If a progress card is active, it also shows that the turn is waiting. To forward exec requests to their originating session, merge these **top-level** settings into your OpenClaw configuration. Replace the example user ID with the intended command owner. For multiple Fluxer origins, use the qualified IDs in the [command grants table](commands.md).

```json openclaw
{
  "commands": {
    "text": true,
    "allowFrom": { "fluxer-for-openclaw": ["345678901234567891"] },
    "ownerAllowFrom": ["fluxer-for-openclaw:345678901234567891"]
  },
  "approvals": {
    "exec": {
      "enabled": true,
      "mode": "session",
      "sessionFilter": ["fluxer-for-openclaw"]
    }
  }
}
```

Everyone who can read the destination can see the forwarded command and its details. Use a trusted room or a one-to-one DM. The session filter matches session keys by substring. Preserve any other forwarding routes and owner grants you already use.

## Respond to a request

Read the command, warnings and expiry in the original conversation. On OpenClaw 2026.12.7 or later, a forwarded prompt from an active community or one-to-one DM turn can include a reaction legend. Click a listed reaction **on that message** (the last part of a long prompt). The click submits the decision immediately. Use only a choice listed on that prompt:

- 👍 **Allow Once** — approve this request only.
- ♾️ **Allow Always** — persist the grant. Use this only if you intend to allow future matches.
- 👎 **Deny** — refuse the request.

Only the choices offered for this request apply. These controls are independent of command reaction menus. A visible emoji is not confirmation: the same command and owner checks apply at decision time, and only the first valid decision can win. Reactions can remain visible after expiry or an account restart but no longer work.

If reactions are unavailable or you prefer text:

1. Copy the request ID from the original message.
2. Send one of the offered decisions as its own message, such as `/approve <id> allow-once` or `/approve <id> deny`. Mention or reply to the bot where required.
3. Wait for confirmation. It means OpenClaw accepted the decision. Command execution can still fail. Sending `/stop` cancels the waiting turn.

Only use `allow-always` when OpenClaw offers it and you intend to persist the grant. OpenClaw handles expiry and rejects repeated decisions.

Fluxer requires both command access and command ownership on the originating account and conversation. Forwarding a prompt elsewhere gives no authority there. Direct session forwarding requires a matching, active DM turn. If the host omits the conversation ID, review the request in OpenClaw.

## Decision notices in DMs

In addition to the `/approve` acknowledgement, OpenClaw can forward the decision to the original one-to-one DM. The notice contains the decision and request ID. It omits the command text.

Fluxer must have prepared the original session prompt on the same connected account, and the conversation must still be authorized. The decision must arrive before the approval request expires. The separate 15-minute limit for sending the prompt does not shorten that decision window.

Restarting the account clears pending associations. A forwarded decision grants no additional DM access. If the request expires, you may receive no separate DM about the timeout.
