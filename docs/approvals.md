# Exec approvals

[Development documentation](README.md) · [Published version](README.md#published-version)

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

1. Read the command in the original conversation and copy the request ID.
2. Send one of the offered decisions as its own message, such as `/approve <id> allow-once` or `/approve <id> deny`. Mention or reply to the bot where required.
3. Wait for confirmation. It means OpenClaw accepted the decision. Command execution can still fail. Sending `/stop` cancels the waiting turn.

Only use `allow-always` when OpenClaw offers it and you intend to persist the grant. OpenClaw handles expiry and rejects repeated decisions.

Fluxer requires both command access and command ownership on the originating account and conversation. Forwarding a prompt elsewhere gives no authority there. Direct session forwarding requires a matching, active DM turn. If the host omits the conversation ID (observed on 2026.11.12 and 2026.11.33), review the request in OpenClaw. Same-chat decisions were tested on 2026.12.11, 2026.12.12-beta.3, 2026.12.13 and 2026.12.14.
