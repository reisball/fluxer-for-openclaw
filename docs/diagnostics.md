# Diagnostics and troubleshooting

[Documentation](README.md)

## Account status and permissions

Run `openclaw channels status` to check enabled bots. For each bot with a configuration error, Fluxer reports the first problem and suggests a fix. Every enabled account needs its own resolved `accounts.<id>.token`. Check the SecretRef provider and the Gateway environment. Disabled bots produce no configuration warnings. This local check makes no requests to Fluxer and cannot tell whether the server will accept a token.

Use `openclaw channels status --probe` to check the bot identity over HTTPS and inspect posting permissions for community text channels listed in `access.channelIds`. The identity check can pass even when the bot cannot post. Fluxer reads the bot's membership, roles and [channel permission overrides](https://docs.fluxer.com/http-api/permissions/) without sending a test message or opening a new Gateway connection. A positive result covers the permissions checked at that moment. It does not guarantee delivery.

In the status line, `works` refers to authentication. Only `audit ok` confirms that all listed channels passed the permission check. Add `--json` to see each channel's result in `audit.channels`. **Denied** means the bot lacks permission to view or send, or has an active communication timeout. **Unchecked** means the check could not establish the result, for example after a 403, missing role data or a rate limit. Threads and other channel types stay unchecked. Without explicit targets, the probe checks identity only. All requests for one bot share a time limit.

## Access checks

Run `openclaw doctor` to review inherited mention rules and `openclaw security audit` to identify broad sender access. Both work offline. See [access warnings and remedies](access-control.md#check-who-can-reach-the-bot).

## Identify a failed message

Look for `inbound_dispatch_failed` in the Gateway log. You do not need to turn on tracing first. For example, a voice message can be transcribed successfully but fail while OpenClaw builds the message context. The relevant JSON fields are:

```text
{"event":"inbound_dispatch_failed","inputKind":"voice","stage":"context","reason":"timeout"}
```

- `inputKind` distinguishes voice, attachment, sticker and text input.
- `stage` identifies where the failure surfaced. Check access and bindings for `admission`, `routing`, `sender` or `command`. The `stop` stage identifies stop-queue failures. Check media handling for `voice_input`, `voice_download`, `voice_transcription` or `attachments`. Later steps include `context`, `preparation`, `dispatch`, `delivery` and `cleanup`.
- `reason` is a category, not the underlying exception. For example, `timeout` or `network` can help narrow the search. An unrecognized error is `unknown`. The plugin does not include message content, transcripts, platform IDs, paths, URLs or raw error text in these fields.

An `inbound_channel_metadata_unavailable` warning means a queued message depended on a category or channel-type exception to the mention rule. Fluxer could not confirm the exception at dequeue (`routing`) or before dispatch (`preparation`), so it did not forward the message to OpenClaw. Check the channel and role lookup permissions or resend with an explicit mention.

With tracing off, `inbound_voice_unavailable` is a warning. A missing or unusable recording can produce `unavailable`, a missing or blank transcript produces `empty`, and `busy` means a previous transcription is still running. A separate `reply_delivery_failed` can mean the failure notice itself could not be sent. With tracing on, look for the specific voice event or `dispatch_failed` instead. For example, `voice_admission_failed` indicates that the access recheck after download failed. A failure is not proof that no reply was posted.

## Trace a missing reply

1. Run `openclaw channels status` and check that the intended bot is enabled, configured and connected. Check [Fluxer permissions and the binding](accounts.md). A log entry of `agent_binding_missing_or_mismatched` points to a missing route or conflicting `agentId`.
2. Check [sender and mention rules](access-control.md) or [DM admission](direct-messages.md#incoming-dms). Try a short text message mentioning the bot in the allowed community channel. If only commands fail, check [command grants](commands.md).
3. For delivery details, append `fluxer.delivery` to top-level `diagnostics.flags` and run `openclaw logs --follow`. For example, merge this fragment if no flags are set.

```json openclaw
{ "diagnostics": { "flags": ["fluxer.delivery"] } }
```

Tracing is off by default. Remove the flag to stop it. Keep the bot’s `logLevel` at `info` to see dispatch and confirmed delivery. `warn` retains partial, pending, missing-receipt and voice warnings. `error` keeps terminal failures. Gateway log filtering also applies.

Match `dispatch_started` to the outcome by `correlation`. The trace omits message content and platform IDs. `elapsedMs` measures time since turn preparation.

An `inbound_config_changed` error means Fluxer stopped a prepared message because its configuration or account scope changed. This event also appears with tracing off and can occur before `dispatch_started`. Fluxer does not retry the old route or send a notice to it. Check the current bot, binding and permissions, then check the conversation and session before asking the sender to resend. OpenClaw may already have recorded the message.

| Event | Meaning |
| --- | --- |
| `delivery_confirmed` | Fluxer confirmed a post and OpenClaw settled delivery. |
| `delivery_partial` | A post succeeded but part of the turn failed. Check the conversation before resending. |
| `delivery_pending`, `delivery_receipt_missing` | Delivery is pending or could not be verified. |
| `delivery_not_visible` | No visible delivery was recorded. |
| `delivery_failed`, `dispatch_failed`, `dispatch_cancelled` | Delivery failed, dispatch failed or the turn was cancelled. |

**Retry only when safe.** A community destination lookup or DM participant check can fail before sending due to a timeout, network failure, HTTP 429 or 5xx. OpenClaw can retry a reported transient pre-send failure, respecting a valid `Retry-After` delay. The plugin rechecks access. A denial or cancellation is not a retry signal. If a post or upload might already have reached Fluxer, check the destination before retrying.
