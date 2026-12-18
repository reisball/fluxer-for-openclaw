import test from "node:test";
import assert from "node:assert/strict";
import { createReactionEngine } from "../src/reaction-engine.ts";

const event = { channelId: "8", messageId: "5", userId: "9", emoji: "1⃣" };
const fixture = () => {
  const controller = new AbortController();
  const engine = createReactionEngine({ signal: controller.signal, botId: "99", async setOwnReaction() {} });
  return { ...engine, abort: () => controller.abort() };
};

test("one message routes to one handler per account and cannot be rebound while active", async () => {
  const a = fixture(), b = fixture();
  const calls: string[] = [];
  const binding = { ...event, guildId: "1", emojis: ["1️⃣"], async handle(e: typeof event & { guildId?: string }) {
    assert.equal(e.guildId, "1");
    calls.push("menu");
  } };
  const slot = a.reserve({ kind: "menu" })!;
  await slot.bind(binding);
  const approval = { kind: "approval" as const, expiresAtMs: Date.now() + 5000, current: () => true, onRelease() {} };
  const collision = a.reserve(approval)!;
  await collision.bind({ ...binding, async handle() { assert.fail(); } });
  assert.equal(collision.active(), false);
  await b.reserve(approval)!.bind({ ...binding, async handle() { calls.push("approval"); } });
  for (const change of [{ userId: "99" }, { channelId: "7" }, { guildId: "2" }, { messageId: "6" }]) {
    await a.react({ ...event, ...change });
  }
  await a.react(event);
  slot.release();
  await a.react(event);
  await b.react(event);
  assert.deepEqual(calls, ["menu", "approval"]);
});

test("in-flight menu reservations do not evict approvals; shutdown releases both pools once", async () => {
  const engine = fixture();
  const slots = Array.from({ length: 256 }, () => engine.reserve({ kind: "menu" })!);
  assert.equal(engine.reserve({ kind: "menu" }), undefined);
  let released = 0;
  const pending = engine.reserve({ kind: "approval", expiresAtMs: Date.now() + 5000,
    current: () => true, onRelease() { released++; } })!;
  assert.ok(pending.active());
  slots[0].release();
  assert.ok(engine.reserve({ kind: "menu" }));
  engine.abort();
  pending.release();
  assert.equal(released, 1);
  assert.equal(engine.reserve({ kind: "menu" }), undefined);
  assert.ok(slots.every(s => !s.active()));
});

test("expiry applies before approval delivery but starts at menu delivery; clock rollback never extends approval", async t => {
  const engine = fixture();
  let elapsed = 0;
  t.mock.method(performance, "now", () => elapsed);
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const approval = engine.reserve({ kind: "approval", expiresAtMs: 2000, current: () => true, onRelease() {} })!;
  const menu = engine.reserve({ kind: "menu", timeoutSeconds: 1 })!;
  elapsed = 1000;
  t.mock.timers.tick(500);
  assert.equal(approval.active(), false);
  const calls: string[] = [];
  const binding = { ...event, emojis: [], async handle() { calls.push("click"); } };
  await approval.bind(binding);
  await engine.react(event);
  assert.equal(calls.length, 0);
  await menu.bind(binding);
  t.mock.timers.tick(999);
  await engine.react(event);
  t.mock.timers.tick(1);
  await engine.react(event);
  assert.deepEqual(calls, ["click"]);
});
