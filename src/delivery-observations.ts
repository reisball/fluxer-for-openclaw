import type { GetReplyOptions } from "openclaw/plugin-sdk/reply-runtime";

type Trace = (level: "info" | "warn", event: string) => void;

// Keep only the source's random trace handle. A collected follow-up can outlive
// its inbound dispatch; it must never write through the next message's owner.
export function createDeliveryObservations(trace: Trace) {
  let observed = false;
  function observe() {
    if (observed) return;
    observed = true;
    trace("info", "reply_delivery_observed");
  }
  const options = {
    onObservedReplyDelivery: observe,
    queuedDeliveryCorrelations: [{
      begin() {
        trace("info", "queued_delivery_started");
        let settled = false;
        return outcome => {
          if (settled) return;
          settled = true;
          // Completion describes execution, not transport. Even a partially
          // delivered answer can have completed=true and visibleReplySent=true.
          if (outcome?.failed) trace("warn", "queued_delivery_failed");
          else if (outcome?.transportPending) trace("warn", "queued_delivery_pending");
          else if (outcome?.visibleReplySent) trace("info", "queued_delivery_visible");
          else trace("warn", "queued_delivery_unknown");
        };
      },
      onReplyDelivered() {
        // May be progress or a partial reply. Never retain the payload.
        trace("info", "queued_reply_observed");
      },
    }],
  } satisfies Pick<GetReplyOptions, "onObservedReplyDelivery" | "queuedDeliveryCorrelations">;
  return { options, observe, get observed() { return observed; } };
}
