# Diagnostics and troubleshooting

[Documentation](README.md)

**No reply in Fluxer?** Check that you mentioned the right bot or replied directly to it, and that you’re in the intended channel or thread. If the problem persists, tell the bot operator which bot you contacted, where and when.

**If you run the Gateway**, check the bot’s connection and posting permissions first, then [check the Gateway log](#identify-a-failed-message) or [trace the missing reply](#trace-a-missing-reply).

## Account status and permissions

Run `openclaw channels status` to check enabled bots. For each bot with a configuration error, OpenClaw shows the first problem and suggested fix reported by the plugin. Every enabled account needs its own resolved `accounts.<id>.token`. Check the SecretRef provider and the Gateway environment. Disabled bots produce no configuration warnings. This local check makes no requests to Fluxer and cannot tell whether the server will accept a token.

Use `openclaw channels status --probe` to check the bot identity over HTTPS and inspect posting permissions for community text channels listed in `access.channelIds`. The identity check can pass even when the bot cannot post. The plugin asks Fluxer for the bot’s membership, roles and [channel permission overrides](https://docs.fluxer.com/http-api/permissions/) without sending a test message or opening a new Gateway connection. A positive result covers the permissions checked at that moment. It does not guarantee delivery.

In the status line, `works` refers to authentication. Only `audit ok` confirms that all listed channels passed the permission check. Add `--json` to see each channel's result in `audit.channels`. **Denied** means the bot lacks permission to view or send, or has an active communication timeout. **Unchecked** means the check could not establish the result, for example after a 403, missing role data or a rate limit. Threads and other channel types stay unchecked. Without explicit targets, the probe checks identity only. All requests for one bot share a time limit.

## Access checks

Run `openclaw doctor` to review inherited mention rules and `openclaw security audit` to identify broad sender access. Both work offline. See [access warnings and remedies](access-control.md#check-who-can-reach-the-bot).

## Inbound overload

`inbound_dispatch_full` means the plugin rejected a new request at the [admission limit](accounts.md#when-the-inbound-queue-fills). This warning appears at most once per 30 seconds per running account, without message text or sender details. It is not a count or a receipt for a specific message. Wait for the backlog to clear and check whether the action already happened before resending. Increasing recovery retention does not raise the live limits.

## Identify a failed message

Look for `inbound_dispatch_failed` in the Gateway log. You do not need to turn on tracing first. For example, a voice message can be transcribed successfully but fail while OpenClaw builds the message context. The relevant JSON fields are:

```text
{"event":"inbound_dispatch_failed","inputKind":"voice","stage":"context","reason":"timeout"}
```

- `inputKind` distinguishes voice, attachment, sticker and text input.
- `stage` identifies where the failure surfaced. Check access and bindings for `admission`, `routing`, `sender` or `command`. The `stop` stage identifies stop-queue failures. Check media handling for `voice_input`, `voice_download`, `voice_transcription` or `attachments`. Later steps include `context`, `preparation`, `dispatch`, `delivery` and `cleanup`.
- `reason` is a category, not the underlying exception. For example, `timeout` or `network` can help narrow the search. An unrecognized error is `unknown`. The plugin does not include message content, transcripts, platform IDs, paths, URLs or raw error text in these fields.

When available, `source` identifies the component associated with the error category, not necessarily the root cause. The same categories apply to delivery tracing and errors such as `outbound_send_failed` and `message_action_failed`. The plugin checks the exception and up to four nested causes. Unknown names, codes and free-form error messages are not logged.

| Source | Example reasons | What to check |
| --- | --- | --- |
| `openclaw` | `runtime_inactive` (the host reports an inactive or retiring Fluxer instance), `plugin_unavailable`, `inventory_retired`, `database_reference_released` | Check Gateway lifecycle events and the session around the failure. After a reload, send a harmless test message and confirm a reply. A connected status alone does not confirm delivery. |
| `fluxer` | `authentication`, `forbidden`, `not_found`, `too_large`, `rate_limited`, `service_error` | Check credentials, destination, permissions or instance limits. For rate limits, wait before retrying. |
| `plugin` | `invalid_target`, `invalid_token`, `config_changed` | Check the account and destination configuration. |
| `transport` | `unconfirmed`, `request_failed`, `startup_failed` | Check connectivity and actual delivery before resending. |

For an early failed handoff of a human text message, the bot can post one short notice in the same channel or DM after checking access again. The notice does **not** mean an action failed or is safe to repeat. The bot does not retry the original request. It skips this notice after recording or delivery starts, on cancellation, for approvals, and when it cannot confirm access. A notice failure is logged separately as `dispatch_notice_failed`.

An `inbound_channel_metadata_unavailable` warning means a queued message depended on a category or channel-type exception to the mention rule. The plugin could not confirm the exception at dequeue (`routing`) or before dispatch (`preparation`), so it did not forward the message to OpenClaw. Check the channel and role lookup permissions or resend with an explicit mention.

With tracing off, `inbound_voice_unavailable` is a warning. For incoming voice notes, `invalid_attachment` means missing or invalid attachment metadata, `oversize` means the recording exceeds the OpenClaw audio budget, and `disabled` or `scope_denied` means transcription is off or blocked. For `timeout`, check the stage. An unavailable download can produce `unavailable`, a blank transcript produces `empty`, and `busy` means a previous transcription is still running. A separate `reply_delivery_failed` can mean the failure notice itself could not be sent. With tracing on, look for the specific voice event or `dispatch_failed` instead. For example, `voice_admission_failed` indicates that the access recheck after download failed. A failure is not proof that no reply was posted.

## Trace a missing reply

1. Run `openclaw channels status` and check that the intended bot is enabled, configured and connected. Check [Fluxer permissions and the binding](accounts.md). A log entry of `agent_binding_missing_or_mismatched` points to a missing route or conflicting `agentId`.
2. Check [sender and mention rules](access-control.md) or [DM admission](direct-messages.md#incoming-dms). Try a short text message mentioning the bot in the allowed community channel. If only commands fail, check [command grants](commands.md).
3. For delivery details, append `fluxer.delivery` to top-level `diagnostics.flags` and run `openclaw logs --follow`. For example, merge this fragment if no flags are set.

```json openclaw
{ "diagnostics": { "flags": ["fluxer.delivery"] } }
```

Tracing is off by default. Remove the flag to stop it. Keep the bot’s `logLevel` at `info` to see dispatch and confirmed delivery. `warn` retains partial, pending, missing-receipt and voice warnings. `error` keeps terminal failures. Gateway log filtering also applies.

Match `dispatch_started` to the outcome by `correlation`. The trace omits message content and platform IDs. `elapsedMs` measures time since turn preparation.

An `inbound_config_changed` error means the plugin stopped processing a message after a change to its configuration or account scope. This event also appears with tracing off and can occur before `dispatch_started`. The plugin does not retry the old route or send a notice to it. Check the current bot, binding and permissions, then check the conversation and session before asking the sender to resend. OpenClaw may already have recorded the message.

| Event | Meaning |
| --- | --- |
| `final_post_confirmed` | A non-error terminal reply matched its original Fluxer IDs for every part and the final lane settled without a reported failure or pending delivery. This is not a read receipt. |
| `delivery_confirmed` | A post was confirmed, but not identified as a complete final answer. It could be a tool result or a notice. |
| `delivery_deferred` | OpenClaw handed work to the active run. Look for later events with the same correlation. |
| `queued_delivery_started`, `queued_reply_observed` | OpenClaw began tracking this source, or reported visible output for it. A collected answer can notify multiple sources. Even progress or part of a reply can trigger this. |
| `queued_delivery_visible`, `queued_delivery_pending` | OpenClaw reported visibility or retained delivery. Neither proves all parts arrived. |
| `queued_delivery_failed`, `queued_delivery_unknown` | The queued attempt failed or was cancelled, or there was no conclusive delivery signal. |
| `reply_delivery_observed` | OpenClaw observed output through another path. This event carries no message ID and does not override a failure. |
| `delivery_partial` | A post succeeded but part of the turn failed. Check the conversation before resending. |
| `delivery_pending`, `delivery_receipt_missing` | Delivery is pending or could not be verified. |
| `delivery_not_visible` | No visible delivery was recorded. |
| `delivery_failed`, `dispatch_failed`, `dispatch_cancelled` | Delivery failed, dispatch failed or the turn was cancelled. |

For example, after a collected response, each participating source may show `queued_delivery_started`, `queued_reply_observed` and `queued_delivery_visible`. Follow each original correlation separately. Do not count those lines as three posts or assume that every question was answered. A later source may have a different outcome.

For automatic chat replies, OpenClaw receives a receipt for the confirmed posts in order. Each part records its Fluxer message ID, type (text, media or voice), actual reply link if any, and public thread ID when applicable. A file and its attached caption are one media post. A follow-up text or question prompt is a text post. A partial receipt does not mean the whole reply succeeded.

**OpenClaw hooks are separate from tracing.** For automatic chat replies, OpenClaw can notify registered `message_sent` and internal `message:sent` listeners at settlement. These standard events can include content, the requested destination, an ID or an error. Check which listeners are installed before enabling them. Disabling diagnostic logs does not disable hooks. OpenClaw handles explicit and routed sends separately. The plugin’s automatic reply observer excludes live calls, including both voice and text replies. Do not count hooks as additional messages or infer a complete multipart receipt from a single ID.

**Retry only when safe.** A community destination lookup or DM participant check can fail before sending due to a timeout, network failure, HTTP 429 or 5xx. OpenClaw can retry a reported transient pre-send failure, respecting a valid `Retry-After` delay. The plugin rechecks access. A denial or cancellation is not a retry signal. If a post or upload might already have reached Fluxer, check the destination before retrying.
