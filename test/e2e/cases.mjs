import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { Blocked, client, requireReady, tag, until } from "./client.mjs";
import { media } from "./media.mjs";
import { question } from "./question.mjs";
import { previewPrompt, verifyPreview } from "./preview.mjs";

export function evidence(turn) {
  return { input: turn.input, reply: turn.reply.id };
}

export function isDM(text, nonce) {
  return text === nonce || (text.startsWith(nonce) && /^\n\n[ \t]+\d{2}:[0-5]\d · 0 calls$/.test(text.slice(nonce.length)));
}
async function chat(env, key, activity = key) {
  const c = await client(env, key);
  const nonce = tag();
  const tools = activity === 'off' || activity === 'cards';
  const prompt = tools ? 'Nutze dreimal nur session_status ohne Details wiederzugeben.' : 'Keine Tools.';
  const turn = await c.send(prompt + ' Antworte nur mit ' + nonce, {
    done: s => tools ? s === nonce || (s.startsWith(nonce) && /^\n\n[ \t]+\d{2}:[0-5]\d · \d+ calls?$/.test(s.slice(nonce.length))) : isDM(s, nonce),
    toolStatus: activity === "cards", reload: true
  });
  if (tools)
    checkCard(activity, turn, env.bot.id, nonce);
  return evidence(turn);
}
export class MissingToolEvidence extends Blocked {
}
export function checkCard(key, { frames, reply, input }, bot, nonce) {
  if (key === 'cards') {
    // Match the final activity block only, as in withToolStatusIcons.
    const rows = frames.filter(f => f.author === bot && BigInt(f.id) > BigInt(input) &&
      BigInt(f.id) < BigInt(reply.id) && /QA Working/i.test(f.text))
      .flatMap(f => f.text.split("\n\n").at(-1).split("\n")).filter(line => /session[ _]status/i.test(line));
    assert.ok(rows.length, "Missing card");
    assert.ok(!rows.some(line => /failed|error|❌|⏸|⏹|⏭/i.test(line)), "Tool failed");
    assert.doesNotMatch(reply.text, /· 0 calls$/);
    if (!rows.some(line => /^📊 ✅ Session Status(?: ×[1-9]\d*)?$/.test(line.trim())))
      throw Object.assign(new MissingToolEvidence(), { input, reply: reply.id });
  } else {
    if (!frames.length || frames.some(f => f.id !== reply.id || f.text !== reply.text))
      assert.fail("Unexpected card");
    // A total cannot identify the tool or prove it succeeded.
    throw Object.assign(new MissingToolEvidence(), { input, reply: reply.id, nonce });
  }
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
  let qaStep = 'send-reload';
  try {
    const turn = await c.send(previewPrompt(nonce), { done: s => s.endsWith('ENDE-' + nonce), reload: true });
    qaStep = 'reply-target';
    assert.equal(await env.replyTarget(c.article(turn.reply.id)), turn.input);
    qaStep = 'author-and-id';
    assert.ok(turn.frames.every(f => f.author === env.bot.id && f.id === turn.reply.id));
    qaStep = 'preview-evidence';
    const { prefixes } = verifyPreview(mode, nonce, turn.frames, turn.reply.text, env.previewExpectation);
    return { ...evidence(turn), prefixes };
  }
  catch (error) {
    error.qaStep ??= qaStep;
    throw error;
  }
}

export const cases = {
  media, question,
  echo: e => chat(e, "commands"),
  cards: e => chat(e, "cards"),
  off: e => chat(e, "off"),
  disabled: e => menu(e, "off", "verbose"),
  dm: e => chat(e, "dm"),
  dmCards: e => chat(e, "dm", "cards"),
  directMenu: e => menu(e, "dm", "verbose"),
  ...Object.fromEntries(["think", "reasoning", "model", "verbose"].map(k => [k, e => menu(e, "commands", k)])),
  partial: e => preview(e, "partial"),
  block: e => preview(e, "block"),
};
