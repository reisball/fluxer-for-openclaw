import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { tagFailure } from "../src/failure.ts";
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

test("overflow reports the chat queue, not archive loss, without displacing a pending post", async () => {
  const sent: string[] = [];
  const c = chat(async (_, text) => { sent.push(text); return "1"; });
  for (let i = 0; i < 130; i++) c.posted("101", "Kai", 0, "line " + i);
  await c.finish();
  assert.equal(sent.filter(p => p.startsWith("**")).length, 128);
  assert.deepEqual(sent.filter(p => p.startsWith("⚠️")), ["⚠️ Live chat queue full. Some posts were skipped."]);
});

test("failed delivery is retried on recovery; subsequent errors still reach the room", async () => {
  let tries = 0;
  const c = chat(async (_, text) => {
    if (text.startsWith("⚠️") && ++tries === 1) throw new Error("rate limited");
    return "1";
  });
  c.warning("archive");
  await tick();
  assert.equal(tries, 1);
  c.posted("101", "Kai", 0, "back online");
  await tick();
  assert.equal(tries, 2);
  c.warning("archive");
  await c.finish();
  assert.equal(tries, 3);
});

test("distinct and recurring errors are visible without live text, including after a failed notice", async () => {
  const posts: string[] = [];
  let tries = 0;
  const c = chat(async (_, text) => {
    if (++tries === 1) throw new Error("private diagnostic");
    posts.push(text);
    return "1";
  }, { showTranscript: false });
  c.warning("scope");
  await tick();
  c.warning("no-model");
  await tick();
  c.warning("scope");
  await c.finish();
  assert.deepEqual(posts, [
    "⚠️ Transcription blocked by OpenClaw policy.",
    "⚠️ No transcription model available.",
    "⚠️ Transcription blocked by OpenClaw policy.",
  ]);
});

test("a notice-only meeting can retry at stop without waiting for any other post", async () => {
  const posts: string[] = [];
  let attempts = 0;
  const c = chat(async (_, text) => {
    if (++attempts === 1) throw new Error("private diagnostic");
    posts.push(text);
    return "1";
  }, { showTranscript: false });
  c.warning("archive");
  await tick();
  await c.finish();
  assert.deepEqual(posts, ["⚠️ Could not save a transcript segment."]);
});

test("a warning transport failure is never reported recursively", async () => {
  let tries = 0;
  const c = chat(async () => { tries++; throw new Error("unavailable"); });
  c.warning("archive");
  await c.finish();
  assert.equal(tries, 2);
});

test("failed posts do not replay deferred warnings; a successful post releases them", async () => {
  for (const reason of ["forbidden", "rate_limited", "timeout"] as const) {
    const attempts: string[] = [];
    let posts = 0, offline = true;
    const c = chat(async (_, text) => {
      if (text.startsWith("⚠️")) attempts.push(text);
      else posts++;
      if (offline) throw tagFailure(new Error("offline"), reason);
      return "1";
    });
    c.warning("archive");
    await tick();
    for (let i = 0; i < 32; i++) c.posted("101", "Kai", i, "line " + i);
    await tick();
    assert.equal(posts, 32);
    assert.equal(attempts.length, 2, reason);
    assert.match(attempts[0], /save a transcript segment/);
    assert.match(attempts[1], /Fluxer|Live chat/);
    offline = false;
    c.posted("101", "Kai", 33, "back online");
    await tick();
    assert.deepEqual(attempts.slice(2), attempts.slice(0, 2));
    await c.finish();
    assert.equal(attempts.length, 4);
  }
});

test("chat backlog pressure and changing delivery errors do not release previous notices", async () => {
  const attempts: string[] = [];
  let posts = 0;
  const c = chat(async (_, text) => {
    if (text.startsWith("⚠️")) attempts.push(text);
    else posts++;
    throw tagFailure(new Error("offline"), posts % 2 ? "timeout" : "rate_limited");
  });
  c.warning("scope");
  await tick();
  for (let i = 0; i < 140; i++) c.posted("101", "Kai", i, "line");
  await tick();
  assert.equal(posts, 128);
  assert.equal(attempts.length, 4); // policy, overflow and two transport causes
  assert.equal(new Set(attempts).size, 4);
  c.cancel();
  await c.finish();
  assert.equal(attempts.length, 4);
});
