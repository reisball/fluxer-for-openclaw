import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { client, requireReady, tag, until } from "./client.mjs";
import { previewPrompt, verifyPreview } from "./preview.mjs";

export async function echo(c, tools = false) {
  const nonce = tag();
  const prompt = tools ? "Nutze dreimal nur session_status ohne Details wiederzugeben." : "Keine Tools.";
  return c.send(prompt + " Antworte nur mit " + nonce, { done: s => s === nonce, reload: true });
}

export function evidence(turn) {
  return { input: turn.input, reply: turn.reply.id };
}

async function chat(env, key) {
  const c = await client(env, key);
  const turn = await echo(c, key === "cards" || key === "off");
  if (key === "cards" || key === "off") {
    const count = await env.sessionStatusCalls(turn.input);
    requireReady(Number.isSafeInteger(count) && count > 0);
    if (key === "off") {
      // Custom working labels need not contain any recognizable tool name.
      assert.ok(turn.frames.length > 0);
      assert.ok(turn.frames.every(f => f.id === turn.reply.id && f.text === turn.reply.text));
    } else assert.ok(turn.frames.some(f => /session status/i.test(f.text)));
  }
  return evidence(turn);
}

export function numbers(text) {
  return [...text.matchAll(/^(?:\s*)([1-9]\uFE0F?\u20E3|🔟)\s+/gmu)].map(m => m[1]);
}

async function menu(env, key, command) {
  const c = await client(env, key);
  const turn = await c.send("/" + command, {
    done: s => key === "off" ? /verbose/i.test(s) : s.includes("React to this message"),
  });
  const { text } = turn.reply;
  const expected = numbers(text);
  if (key === "off") {
    assert.match(text, /^Current verbose level: off\.?($|\n)/i);
    assert.equal(expected.length, 0);
    assert.ok(!text.includes("React to this message"));
  } else {
    assert.ok(expected.length && new Set(expected).size === expected.length);
    assert.match(text, command === "model" ? /Choose a provider/i : new RegExp(command + (command === "think" ? "|thinking" : ""), "i"));
  }
  const controls = () => env.numbers(c.article(turn.reply.id));
  if (key === "off") {
    assert.deepEqual(await controls(), []);
    await sleep(2500);
    await c.guard();
  } else await until(async () => (await controls()).length >= expected.length, 10000);
  assert.deepEqual(await controls(), expected);
  const result = evidence(turn);
  if (key !== "off" && command === "verbose") {
    requireReady(/Current verbose level: off\b/i.test(text) && /^2️⃣ off\s*$/m.test(text));
    result.confirmation = await c.react(turn.reply, "2️⃣", s => /Verbose logging disabled/i.test(s));
  }
  return result;
}

async function preview(env, mode) {
  const c = await client(env, mode);
  const nonce = tag();
  const turn = await c.send(previewPrompt(nonce), { done: s => s.endsWith("ENDE-" + nonce), reload: true });
  assert.equal(await env.replyTarget(c.article(turn.reply.id)), turn.input);
  assert.ok(turn.frames.every(f => f.id === turn.reply.id));
  return { ...evidence(turn), prefixes: verifyPreview(mode, nonce, turn.frames, turn.reply.text).prefixes };
}

async function approvals(env) {
  // A real exec request must never be used for this test. The private
  // harness supplies a disposable, non-executing gateway and fresh prompt.
  requireReady(env.inert?.isolated === true);
  const c = await client(env, "approvals", "reviewer");
  const ids = new Set();
  for (const [emoji, decision] of [["👎", "deny"], ["👍", "allow-once"], ["♾️", "allow-always"]]) {
    const nonce = tag();
    const prompt = await env.inert.create(nonce);
    requireReady(typeof prompt.approvalId === "string" && prompt.approvalId.length >= 8 && prompt.channel === c.channel && !ids.has(prompt.id) && prompt.text.includes(nonce) &&
      await env.inert.bound(prompt.id, nonce) === true);
    ids.add(prompt.id);
    await c.react(prompt, emoji, s => s.includes("Exec approval:") && s.includes("ID: " + prompt.approvalId),
      () => env.inert.bound(prompt.id, nonce));
    assert.deepEqual(await env.inert.decisions(nonce), [decision]);
  }
  return { decisions: ids.size };
}

export const cases = {
  echo: e => chat(e, "commands"),
  cards: e => chat(e, "cards"),
  off: e => chat(e, "off"),
  disabled: e => menu(e, "off", "verbose"),
  dm: e => chat(e, "dm"),
  directMenu: e => menu(e, "dm", "verbose"),
  ...Object.fromEntries(["think", "reasoning", "model", "verbose"].map(k => [k, e => menu(e, "commands", k)])),
  partial: e => preview(e, "partial"),
  block: e => preview(e, "block"),
  approvals,
};
