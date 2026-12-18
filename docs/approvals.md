# Exec approvals

[Documentation](README.md)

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

Read the command, warnings and expiry in the original conversation. On OpenClaw 2026.12.7 or later, a forwarded prompt from an active community or one-to-one DM turn can include a reaction legend. Click a listed reaction **on that message** (the last part of a long prompt). The click submits the decision immediately:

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
