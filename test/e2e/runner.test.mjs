import assert from 'node:assert/strict';
import test from 'node:test';
import { run } from './run.mjs';
import { checkCard } from './cases.mjs';
import { Blocked } from './client.mjs';
test('browser-only echo and close; no raw messages', async () => {
  const events = [];
  const env = { ready: s => s === 'smoke', inspect: () => events.push('inspect'), close: () => events.push('close') };
  assert.equal(await run(env, 'smoke', r => events.push(r), { echo: () => ({ reply: '42', text: 'private' }) }), 0);
  assert.deepEqual(events, ['inspect', { name: 'echo', status: 'PASS', reply: '42', ms: events[1].ms }, 'close', { name: 'result', status: 'PASS' }]);
});
test('close on failed browser preflight', async () => {
  let closed = false;
  await assert.rejects(run({ ready: () => true, inspect() { throw Error(); }, close() { closed = true; } }, 'chat', () => { }));
  assert.ok(closed);
});
test('no false off pass from missing card alone', () => {
  const reply = { id: '1', text: 'QA' };
  assert.throws(() => checkCard('off', { frames: [reply], reply }), Blocked);
  reply.text += '\n\n 00:01 · 3 calls';
  assert.throws(() => checkCard('off', { frames: [reply], reply }), Blocked);
  assert.throws(() => checkCard('off', { frames: [{ id: '1', text: 'working' }], reply }));
});
test('temporary bot card need not share the answer ID', () => {
  const reply = { id: '5', text: 'QA' };
  const frame = { author: 'bot', id: '4', text: 'QA Working\n📊 ✅ Session Status ×3' };
  const check = f => checkCard('cards', { frames: [f, { ...reply, author: 'bot' }], reply, input: '3' }, 'bot');
  check(frame);
  assert.throws(() => check({ ...frame, text: "QA Working\n📊 ✅ Session Status\n\n📊 ⏳ Session Status" }), Blocked);
  check({ ...frame, text: "QA Working\n💬 Checking\n\n📊 ✅ Session Status" });
  assert.throws(() => check({ ...frame, text: "QA Working\n📊 ⏳ Session Status\n💬 ✅ Session Status pending" }), Blocked);
  assert.throws(() => check({ ...frame, text: "QA Working · Session Status failed" }), assert.AssertionError);
  assert.throws(() => check({ ...frame, text: "QA Working · Session Status" }), Blocked);
  assert.throws(() => check({ ...frame, author: 'user' }));
  assert.throws(() => check({ ...frame, text: 'QA Working' }));
});
import { previewPrompt as prompt } from './preview.mjs';
test('preview fixture has no sentence fallback within a paragraph', () => {
  const line = prompt('QA').split('Musterzeile: ')[1];
  assert.ok(line.length > 200 && line.length < 480);
  assert.doesNotMatch(line, /[.!?\n]/);
});
import { main } from "./run.mjs";
import { validate } from "./adapter.mjs";
import config from "./config.example.json" with { type: "json" };
test("configuration binds distinct room and account IDs before launch", () => {
  for (const suite of ["smoke", "chat", "preview"])
    validate(config, suite);
  for (const change of [{ user: config.bot.id }, { origin: "http://example.invalid" },
    { viewerName: 'a"]' }, { rooms: { ...config.rooms, off: config.rooms.cards } }]) {
    assert.throws(() => validate({ ...config, ...change }, "chat"), Blocked);
  }
});
test("preview requires an explicit contract before launching a browser", () => {
  for (const previewExpectation of [null, undefined, "auto", ""]) {
    assert.throws(() => validate({ ...config, previewExpectation }, "preview"), Blocked);
  }
  validate({ ...config, previewExpectation: "growing" }, "preview");
});
test("unknown, implicit and relative live invocations are refused", async () => {
  for (const args of [["--live", "unknown"], ["smoke"], ["--live", "smoke", "config", "state", "report"]])
    assert.equal(await main(args), 2);
});
test("missing tool proof permits remaining menu checks but cannot pass chat", async () => {
  const rows = [];
  const checks = new Proxy({ off: () => checkCard("off", { frames: [{ id: "1", text: "QA" }], reply: { id: "1", text: "QA" } }) }, { get: (t, key) => t[key] ?? (() => ({})) });
  assert.equal(await run({ ready: () => true, inspect() { }, close() { } }, "chat", r => rows.push(r), checks), 2);
  assert.equal(rows.at(-2).name, "verbose");
  assert.equal(rows.at(-1).status, "BLOCKED");
});

import { matchesDM } from "./direct.mjs";

test("DM requires the viewer's one-to-one channel with exactly the configured bot", () => {
  const dm = { type: 1, id: "1", recipients: [{ id: "2" }] };
  const check = (channel, id = "3") => matchesDM({ user: { id }, private_channels: [channel] }, "3", "2", "1");
  assert.ok(check(dm));
  assert.ok(!check(dm, "4"));
  for (const change of [{ type: 3 }, { guild_id: "5" }, { id: "6" }, { recipients: [{ id: "7" }] },
    { recipients: [...dm.recipients, { id: "7" }] }]) assert.ok(!check({ ...dm, ...change }));
});

import { verifyPreview } from "./preview.mjs";
const previewEnv = { ready: () => true, inspect() {}, close() {} };
const sample = prompt("QA").split("Musterzeile: ")[1].slice(4, -3);
const lines = Array.from({ length: 8 }, (_, i) => "A" + (i + 1) + ": " + sample + " Z" + (i + 1));
const answer = "QA " + lines.join("\n\n") + " ENDE-QA";
const observe = (...texts) => ["Session Status", ...texts, answer].map(text => ({ id: "1", text }));

test("invalid samples block only their mode and report the first affected paragraph without text", async () => {
  const rows = [];
  const checks = {
    partial: () => verifyPreview("partial", "QA", [], answer.replace("A6: 0,1,", "A6: ")),
    block: () => verifyPreview("block", "QA", [], answer.replace(" Z1\n", " Z1\n(private aside)\n")),
  };
  assert.equal(await run(previewEnv, "preview", row => rows.push(row), checks), 2);
  assert.deepEqual(rows.map(({ name, status, step, paragraph }) => [name, status, step, paragraph]), [
    ["partial", "BLOCKED", "fixture-text", 6],
    ["block", "BLOCKED", "fixture-marker", 1],
    ["result", "BLOCKED", undefined, undefined],
  ]);
  assert.doesNotMatch(JSON.stringify(rows), /private|0,1,2/);
});

test("a gated preview exposes the contract and early-text diagnostic, not content", async () => {
  const rows = [];
  const checks = { partial: env => verifyPreview("partial", "QA", observe("private"), answer, env.previewExpectation) };
  assert.equal(await run({ ...previewEnv, previewExpectation: "gated" }, "preview", row => rows.push(row), checks), 1);
  assert.equal(rows[0].expectation, "gated");
  assert.equal(rows[0].step, "preview-early-text");
  assert.doesNotMatch(JSON.stringify(rows), /private/);
});

test("a real block boundary failure takes precedence over an invalid partial sample", async () => {
  const rows = [];
  const checks = {
    partial: () => verifyPreview("partial", "QA", [], answer.replace("\n\n", " ")),
    block: () => verifyPreview("block", "QA", observe(answer.slice(0, 40)), answer),
  };
  assert.equal(await run(previewEnv, "preview", row => rows.push(row), checks), 1);
  assert.deepEqual(rows.map(r => r.step), ["fixture-count", "block-boundary", undefined]);
  assert.equal(rows.at(-1).status, "FAIL");
});

test("valid samples keep distinct streaming diagnostics and cannot pass on one edit", async () => {
  const first = "QA " + lines[0];
  const second = first + "\n\n" + lines[1];
  for (const [step, frames] of [
    ["preview-growth", observe(first)],
    ["partial-boundary", observe(first, second)],
    ["preview-tool", observe(first, second).slice(1)],
    ["preview-prefix", observe(second, first)],
    ["preview-final", observe(first, second).slice(0, -1)],
  ]) {
    const rows = [];
    const checks = { partial: () => verifyPreview("partial", "QA", frames, answer) };
    assert.equal(await run(previewEnv, "preview", row => rows.push(row), checks), 1);
    assert.equal(rows[0].step, step);
  }
});
