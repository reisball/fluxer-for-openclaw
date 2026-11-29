import assert from "node:assert/strict";
import { test } from "node:test";
import { createBotLoopGuard } from "../src/bot-loop.ts";

test("the default budget admits 12 events, then cools down from the first denial", () => {
  let time = 0;
  const allow = createBotLoopGuard(undefined, () => time);
  for (let i = 0; i < 12; i++) assert.equal(allow("channel", "sender"), true);

  time = 1_000;
  assert.equal(allow("channel", "sender"), false);
  time = 60_999;
  assert.equal(allow("channel", "sender"), false);
  time = 61_000;
  for (let i = 0; i < 12; i++) assert.equal(allow("channel", "sender"), true);
  assert.equal(allow("channel", "sender"), false);
});

test("pairs and target-account instances have independent budgets", () => {
  const opts = { maxEvents: 1 };
  const allow = createBotLoopGuard(opts, () => 0);
  const allowOtherAccount = createBotLoopGuard(opts, () => 0);
  assert.equal(allow("a:b", "c"), true);
  assert.equal(allow("a:b", "c"), false);
  assert.equal(allow("a:b", "d"), true);
  assert.equal(allow("d", "c"), true);
  assert.equal(allow("a", "b:c"), true);
  assert.equal(allowOtherAccount("a:b", "c"), true);
});

test("the rolling window expires each event at the configured cutoff", () => {
  let time = 0;
  const allow = createBotLoopGuard({ maxEvents: 2, windowSeconds: 1.5 }, () => time);
  assert.equal(allow("channel", "sender"), true);
  time = 1_499;
  assert.equal(allow("channel", "sender"), true);
  time = 1_500;
  assert.equal(allow("channel", "sender"), true);
  assert.equal(allow("channel", "sender"), false);
});

test("at capacity novel pairs fail closed without evicting live pairs, then reuse expired slots", () => {
  let time = 0;
  const allow = createBotLoopGuard(
    { maxEvents: 2, windowSeconds: 10, cooldownSeconds: 5 },
    () => time,
  );
  for (let i = 0; i < 4096; i++) assert.equal(allow("channel", `sender-${i}`), true);
  assert.equal(allow("channel", "sender-0"), true);
  assert.equal(allow("channel", "sender-0"), false);
  assert.equal(allow("channel", "overflow"), false);
  assert.equal(allow("channel", "sender-1"), true);
  time = 4_999;
  assert.equal(allow("channel", "overflow"), false);
  assert.equal(allow("channel", "sender-0"), false);
  time = 5_000;
  assert.equal(allow("channel", "overflow"), true);
  assert.equal(allow("channel", "sender-0"), false);
  time = 9_999;
  assert.equal(allow("channel", "sender-0"), false);
  time = 10_000;
  assert.equal(allow("channel", "sender-0"), true);
});
