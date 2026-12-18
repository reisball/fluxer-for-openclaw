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
