import assert from "node:assert/strict";
import test from "node:test";
import { createDispatchBudget } from "../src/dispatch-budget.ts";

test("the last 32 pending slots are for conversations without pending work", () => {
  const reserve = createDispatchBudget();
  const leases = Array.from({ length: 223 }, (_, i) => reserve(String(i % 4))!);
  assert.ok(leases.every(Boolean));
  assert.ok(reserve("0"));
  assert.equal(reserve("0"), undefined);
  for (let i = 0; i < 31; i++) assert.ok(reserve("new" + i));
  assert.ok(reserve("last"));
  assert.equal(reserve("overflow"), undefined);
  leases[0].handoff();
  leases[0].handoff();
  leases[0].finish();
  assert.ok(reserve("overflow"));
  assert.equal(reserve("another"), undefined);
});

test("handed-off turns have a separate finite lifetime budget", () => {
  const reserve = createDispatchBudget();
  const held = Array.from({ length: 512 }, (_, i) => {
    const lease = reserve(String(i));
    assert.ok(lease);
    lease.handoff();
    return lease;
  });
  assert.equal(reserve("next"), undefined);
  held[0].finish();
  held[0].finish();
  assert.ok(reserve("next"));
  assert.equal(reserve("next"), undefined);
});
