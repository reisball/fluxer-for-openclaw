import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { meetingChat, meetingOptions } from "../src/meeting-chat.ts";
import { messageTextLimit, type Transport } from "../src/transport.ts";

function chat(send: Transport["send"], view = {}, check = () => {}) {
  const options = meetingOptions({
    transcription: { showTranscript: true, ...view }, transcriptionNotices: { stop: false },
  });
  return meetingChat(options, { send, signal: new AbortController().signal } as Transport, "22", check, () => {});
}

test("long meeting text retains labels across escaped Markdown and Unicode boundaries", async () => {
  const posts: string[] = [];
  const c = chat(async (_, text) => { posts.push(text); return "1"; }, { showTimestamp: false });
  c.posted("101", "Kai", 0, "👍*".repeat(3000));
  await c.finish();
  assert.ok(posts.length > 1);
  assert.ok(posts.every(p => p.startsWith("**Kai**\n> ") && p.length <= messageTextLimit && p.isWellFormed()));
  assert.equal(posts.map(p => p.slice(10)).join(""), "👍\\*".repeat(3000));
});

test("cancel aborts in-flight chat and discards queued and late results", async () => {
  const sent: string[] = [];
  let active: AbortSignal | undefined;
  const c = chat(async (_, text, __, options) => {
    sent.push(text);
    active = options?.signal;
    return new Promise(() => {});
  }, { showSpeaker: false });
  c.posted("101", "Kai", 0, "one");
  c.posted("101", "Kai", 0, "two");
  await tick();
  c.cancel();
  c.posted("101", "Kai", 0, "three");
  await c.finish();
  assert.ok(active?.aborted);
  assert.deepEqual(sent, ["**00:00:00 UTC**\n> one"]);
});

test("revoked meeting policy cannot publish queued chat or warning text", async () => {
  const posts: string[] = [];
  let valid = true;
  const c = chat(async (_, text) => { posts.push(text); return "1"; }, {}, () => {
    if (!valid) throw new Error("changed");
  });
  c.posted("101", "Kai", 0, "one");
  valid = false;
  await c.finish();
  assert.deepEqual(posts, []);
});

test("overflow reports one gap once the queue drains and never displaces a pending post", async () => {
  const sent: string[] = [];
  const c = chat(async (_, text) => { sent.push(text); return "1"; });
  for (let i = 0; i < 130; i++) c.posted("101", "Kai", 0, "line " + i);
  await c.finish();
  assert.equal(sent.filter(p => p.startsWith("**")).length, 128);
  assert.deepEqual(sent.filter(p => p.startsWith("⚠️")), ["⚠️ Some transcript text may be missing."]);
});

test("a failed warning can be retried on recovery without a retry loop or duplicate delivery", async () => {
  let tries = 0;
  const c = chat(async (_, text) => {
    if (text.startsWith("⚠️") && ++tries === 1) throw new Error("rate limited");
    return "1";
  });
  c.warning();
  await tick();
  assert.equal(tries, 1);
  c.posted("101", "Kai", 0, "back online");
  await tick();
  assert.equal(tries, 2);
  c.warning();
  await c.finish();
  assert.equal(tries, 2);
});
