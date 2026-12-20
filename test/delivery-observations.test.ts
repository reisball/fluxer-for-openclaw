import assert from "node:assert/strict";
import test from "node:test";
import { createDeliveryObservations } from "../src/delivery-observations.ts";

test("queued settlements are per attempt and never certify terminal answers", () => {
  const events: string[] = [];
  const { options } = createDeliveryObservations((level, event) => events.push(level + ":" + event));
  const [source] = options.queuedDeliveryCorrelations;
  const first = source.begin();
  const next = source.begin();
  next({ visibleReplySent: true, failed: false, transportPending: true });
  first(undefined);
  next({ visibleReplySent: true, failed: false, completed: true });
  source.begin()({ visibleReplySent: false, failed: false, completed: true });
  source.begin()({ visibleReplySent: true, failed: true });
  assert.deepEqual(events, [
    "info:queued_delivery_started", "info:queued_delivery_started",
    "warn:queued_delivery_pending", "warn:queued_delivery_unknown",
    "info:queued_delivery_started", "warn:queued_delivery_unknown",
    "info:queued_delivery_started", "warn:queued_delivery_failed",
  ]);
});
