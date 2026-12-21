import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { createApprovalActivity, forwardedOutcome, gatewayOutcome } from "../src/approval-activity.ts";
import type { Transport } from "../src/transport.ts";

function fixture() {
  const events: unknown[][] = [];
  const deleted: string[] = [];
  const controller = new AbortController();
  const warnings: string[] = [];
  const activity = createApprovalActivity({ signal: controller.signal,
    async deleteMessage(target: string, id: string) {
      deleted.push(target + ":" + id);
      if (id === "99") throw new Error("unconfirmed");
    },
  } as Transport, () => !controller.signal.aborted, () => warnings.push("failed"));
  const stop = activity.watch("22", "turn", (...args) => events.push(args));
  const now = Date.now();
  const request = { target: "22", sessionKey: "turn", approvalId: "a", createdAtMs: now, expiresAtMs: now + 12000 };
  return { activity, request, stop, events, deleted, controller, warnings };
}

test("approval countdown terminates once and cleans confirmed parts, including late receipts", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 100000 });
  const f = fixture();
  const a = f.activity.track(f.request, () => a.finish("expired"));
  assert.deepEqual(f.events, []);
  a.receipt("30");
  a.receipt("31");
  assert.deepEqual(f.events, [["a", 12000, undefined, 0]]);
  t.mock.timers.tick(5000);
  assert.deepEqual(f.events.at(-1), ["a", 7000, undefined, 5000]);
  t.mock.timers.tick(7000);
  assert.deepEqual(f.events.at(-1), ["a", 0, "expired", 12000]);
  a.finish("approved");
  a.receipt("31");
  a.receipt("99");
  await setImmediate();
  assert.deepEqual(f.deleted, ["22:30", "22:31", "22:99"]);
  assert.deepEqual(f.warnings, ["failed"]);
  assert.equal(f.events.length, 3);
});

test("approval decisions cannot reach a new turn or clean up through a stopped account", () => {
  const f = fixture();
  const a = f.activity.track(f.request, () => assert.fail());
  a.receipt("30");
  f.activity.watch("22", "turn", () => assert.fail("new turn"));
  f.stop();
  a.finish("denied");
  assert.equal(f.events.length, 1);
  assert.deepEqual(f.deleted, ["22:30"]);
  const b = f.activity.track({ ...f.request, sessionKey: "other" }, () => assert.fail());
  b.receipt("40");
  f.controller.abort();
  b.finish("cancelled");
  assert.deepEqual(f.deleted, ["22:30"]);
});

test("the confirmed gateway decision wins over the requested emoji", () => {
  assert.equal(gatewayOutcome({ applied: false, approval: { decision: "deny" } }, "allow-once"), "denied");
  assert.equal(gatewayOutcome({ applied: true }, "allow-always"), "approved");
  assert.equal(gatewayOutcome({ applied: false, approval: { status: "expired", decision: "deny" } }, "deny"), "expired");
  assert.equal(gatewayOutcome({ ok: true }, "deny"), undefined);
});

test("unattributed forwarded cancellations do not claim a human denied the request", () => {
  const denial = { decision: "deny", resolvedBy: "reviewer" };
  const cancel = { decision: "deny", terminalStatus: "cancelled" };
  assert.equal(forwardedOutcome({ decision: "deny" }), "not-approved");
  assert.equal(forwardedOutcome(denial), "denied");
  const storageFailure = { decision: "deny", resolvedBy: "storage-error" };
  assert.equal(forwardedOutcome(storageFailure), "not-approved");
  assert.equal(forwardedOutcome(cancel), "cancelled");
  assert.equal(gatewayOutcome({ approval: { status: "allowed" } }, "deny"), "approved");
});

let hasSdk = true;
try { import.meta.resolve("openclaw/plugin-sdk/approval-runtime"); }
catch { hasSdk = false; }

test("only origin receipts are cleaned, including a late chunk, for all approval kinds", { skip: !hasSdk }, async () => {
  const { createApprovalReactions } = await import("../src/approval-reactions.ts");
  const { createReactionEngine } = await import("../src/reaction-engine.ts");
  for (const kind of ["exec", "plugin", "system-agent"] as const) for (const direct of [true, false]) {
    const deleted: string[] = [];
    const controller = new AbortController();
    const transport = {
      signal: controller.signal, botId: "44", async setOwnReaction() {},
      async deleteMessage(target: string, id: string) { deleted.push(target + ":" + id); },
    } as unknown as Transport;
    const prompts = createApprovalReactions({}, transport, createReactionEngine(transport), () => true);
    const guild = direct ? undefined : "11";
    const events: unknown[][] = [];
    const stop = prompts.watch("22", "session", (...args) => events.push(args));
    const now = Date.now();
    const request = { kind, target: "22", sessionKey: "session", approvalId: "fixture", direct,
      createdAtMs: now - 1000, expiresAtMs: now + 60000, allowedDecisions: ["deny"] as const };
    const payload = prompts.prepare({ text: "Confirm?" }, request);
    assert.ok(payload.text?.includes("<t:" + Math.ceil(request.expiresAtMs / 1000) + ":R>"));
    assert.equal(prompts.claim(payload, "23", guild), undefined);
    assert.equal(prompts.claim({ ...payload, text: "changed" }, "22", guild), undefined);
    const claim = prompts.claim(payload, "22", guild)!;
    assert.ok(claim);
    assert.equal(prompts.claim(payload, "22", guild), undefined);
    claim.receipt("30");
    claim.receipt("31");
    await claim.bind("31");
    prompts.clear(kind, "fixture", "denied", "23", "session");
    prompts.clear(kind, "fixture", "denied", "22", "other");
    assert.deepEqual(deleted, []);
    prompts.clear(kind, "fixture", "denied", "22", "session", now);
    prompts.clear(kind, "fixture", "denied", "22", "session", now);
    claim.receipt("32");
    assert.deepEqual(deleted, ["22:30", "22:31", "22:32"]);
    assert.equal(events.length, 2);
    assert.deepEqual(events[1], ["fixture", 0, "denied", 1000]);
    stop();
    controller.abort();
  }
});

test("an unconfirmed send can be retried, but a partial delivery or a settled prompt cannot", { skip: !hasSdk }, async () => {
  const { createApprovalReactions } = await import("../src/approval-reactions.ts");
  const { createReactionEngine } = await import("../src/reaction-engine.ts");
  const deleted: string[] = [];
  const controller = new AbortController();
  const transport = {
    signal: controller.signal, botId: "44", async setOwnReaction() { assert.fail("legacy host"); },
    async deleteMessage(_target: string, id: string) { deleted.push(id); },
  } as unknown as Transport;
  const prompts = createApprovalReactions({}, transport, createReactionEngine(transport), () => true, undefined, false);
  const events: unknown[][] = [];
  prompts.watch("22", "session", (...args) => events.push(args));
  const now = Date.now();
  const request = { kind: "exec" as const, target: "22", sessionKey: "session", approvalId: "first", direct: false,
    createdAtMs: now, expiresAtMs: now + 60000, allowedDecisions: ["deny"] as const };
  const payload = prompts.prepare({ text: "Confirm?" }, request);
  assert.match(payload.text!, /Deadline:/);
  assert.doesNotMatch(payload.text!, /👎/);
  const system = { ...request, kind: "system-agent" as const };
  prompts.prepare({ text: "System?" }, system);
  const duplicate = prompts.prepare({ text: "System?" }, system);
  assert.match(duplicate.text!, /Deadline:/);
  assert.doesNotMatch(duplicate.text!, /react with|👎/i);
  assert.match(duplicate.text!, /System\?/);
  assert.equal(prompts.claim(duplicate, "22", "11"), undefined);
  const send = () => prompts.claim(payload, "22", "11");
  const first = send()!;
  assert.equal(send(), undefined);
  first.failed();
  const retry = send()!;
  assert.ok(retry);
  first.failed();
  assert.equal(send(), undefined);
  retry.receipt("30");
  retry.failed();
  assert.equal(send(), undefined);
  await retry.bind("30");
  prompts.clear("exec", "first", "denied", "22", "session", request.expiresAtMs);
  assert.deepEqual(events[1], ["first", 0, "expired", 60000]);
  assert.deepEqual(deleted, ["30"]);
  const second = prompts.prepare({ text: "Next?" }, { ...request, approvalId: "second" });
  const late = prompts.claim(second, "22", "11")!;
  prompts.clear("exec", "second", "cancelled");
  late.failed();
  assert.equal(prompts.claim(second, "22", "11"), undefined);
  controller.abort();
});
