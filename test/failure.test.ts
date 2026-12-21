import test from "node:test";
import assert from "node:assert/strict";
import { failureReason, failureSource, tagFailure, rejectionReason } from "../src/failure.ts";

test("fixed diagnostics recognize causes but never reflect exception text or inspect accessors", () => {
  const hidden = "PRIVATE_PAYLOAD";
  assert.equal(failureReason(new Error("Agent database execution reference is released")), "database_reference_released");
  assert.equal(failureReason(new Error("Agent database execution reference is released" + hidden)), "unknown");
  assert.equal(failureReason(new TypeError(hidden, { cause: { code: "ETIMEDOUT" } })), "timeout");
  assert.equal(failureReason({ cause: { name: "PluginInventoryRetiredError" } }), "inventory_retired");
  assert.equal(failureReason({ cause: { code: "fluxer_attachment_permission_denied" } }), "forbidden");
  assert.equal(failureReason(new DOMException(hidden, "AbortError")), "aborted");
  const opaque = new Proxy({}, { getOwnPropertyDescriptor() { throw new Error(hidden); } });
  let calls = 0;
  const hostile: any = {};
  for (const key of ["name", "code", "cause", "message", "stack"]) {
    Object.defineProperty(hostile, key, { get() { calls++; throw new Error(hidden); } });
  }
  const cycle: any = {};
  cycle.cause = cycle;
  for (const value of [hostile, opaque, cycle, hidden, { name: hidden, code: hidden, message: hidden }]) {
    assert.equal(failureReason(value), "unknown");
  }
  assert.equal(calls, 0);
});

test("HTTP errors keep their identity and only expose a known category and source", () => {
  for (const [status, reason] of [[401, "authentication"], [403, "forbidden"], [404, "not_found"],
    [413, "too_large"], [429, "rate_limited"], [500, "service_error"]] as const) {
    const err = new Error("PRIVATE");
    assert.equal(tagFailure(err, rejectionReason(status)), err);
    assert.equal(failureReason(err), reason);
    assert.equal(failureSource(reason), "fluxer");
    assert.deepEqual(Object.keys(err), []);
  }
  assert.equal(failureSource("unknown"), undefined);
  assert.equal(failureSource("invalid_target"), "plugin");
});

test("inactive Fluxer runtime is recognized exactly, including nested errors", () => {
  const message = 'Plugin "fluxer-for-openclaw" runtime is no longer active.';
  const cause = new Error(message);
  assert.equal(failureReason(cause), "runtime_inactive");
  assert.equal(failureSource(failureReason(new Error("PRIVATE", { cause }))), "openclaw");
  for (const other of [message + " PRIVATE", message.replace("fluxer-for-openclaw", "another")]) {
    assert.equal(failureReason(new Error(other)), "unknown");
  }
});

test("retiring Fluxer instance is recognized without exposing variable error text", () => {
  const message = "Plugin fluxer-for-openclaw is retiring";
  const reason = failureReason(new Error("outer", { cause: new Error(message) }));
  assert.equal(reason, "runtime_inactive");
  assert.equal(failureSource(reason), "openclaw");
  for (const other of [message + " PRIVATE", "Plugin another is retiring"]) {
    assert.equal(failureReason(new Error(other)), "unknown");
  }
});
