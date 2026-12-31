import test from 'node:test';
import assert from 'node:assert/strict';
import { choose, isQuestion } from './question.mjs';
import { browserAdapter } from "./adapter.mjs";
import { client } from "./client.mjs";
import config from "./config.example.json" with { type: "json" };
test('bind only the exact synthetic choice and reject approval prompts', () => {
    const token = 'QA0123456789ab';
    const text = 'Obst ' + token + '?\n1. Apfel\n2. Birne\nTap 1️⃣ 2️⃣ below or type your answer here. Mention me if required.';
    assert.ok(isQuestion(text, token));
    for (const wrong of ['Exec approval ' + text, text.replace(token, 'QA000000000000'), text.replace('Birne', 'Apfel'), text.replace('Tap', '3. Nein\nTap'), text.replace('1.', '2.')])
        assert.ok(!isQuestion(wrong, token));
});

test("an accepted choice removes only its prompt and keeps one linked answer after reload", async t => {
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: process.env.QA_BROWSER || "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  const nonce = "QA0123456789ab";
  const message = (id, author, content) => ({ id, channel_id: "401", author: { id: author }, content });
  const earlier = message("9", "300", "An earlier question");
  const input = message("10", "200", "QA-Test " + nonce);
  const prompt = message("11", "300", "Obst " + nonce + "?\n1. Apfel\n2. Birne\nTap 1️⃣ 2️⃣ below or type your answer here. Mention me if required.");
  const answer = { ...message("12", "300", nonce + " Birne"), message_reference: { channel_id: "401", message_id: "10" } };
  const render = items => items.map(m => `
    <article id="chat-messages-${m.channel_id}-${m.id}" data-message-id="${m.id}" data-flx-author-id="${m.author.id}">
      ${m.message_reference ? '<button class="repliedTextPreview">Reply</button>' : ""}
      <div class="messageContent"><div class="markup" style="white-space:pre-wrap">${m.content}</div></div>
      ${m.id === prompt.id ? '<button class="reactionButton">1️⃣</button><button class="reactionButton">2️⃣</button>' : ""}
    </article>`).join("");
  let history = [], visible = [];
  await page.route("**/*", route => route.request().url().includes("/messages?")
    ? route.fulfill({ json: history })
    : route.fulfill({ contentType: "text/html; charset=utf-8", body: `
      <div aria-label="Benutzermenü für tester öffnen"><span data-flx-user-id="200">tester</span></div>
      <div contenteditable="true" aria-label="Nachricht an #qa-commands"></div>
      <main>${render(visible)}</main>
      <script>fetch("/api/v1/channels/401/messages?limit=50")</script>` }));
  const env = browserAdapter({ launch: async () => ({ newPage: async () => page }) }, config, "unused");
  env.ready("question");
  await env.inspect();
  const c = await client(env, "commands");
  const select = async (saved, rendered = saved) => {
    history = [...saved, earlier];
    visible = [earlier, ...rendered.toReversed()];
    await page.locator("main").evaluate((root, [before, after]) => {
      root.innerHTML = before;
      root.querySelector(".reactionButton:last-child").onclick = () => { root.innerHTML = after; };
    }, [render([earlier, input, prompt]), render([earlier, input, answer])]);
    return choose(env, c, { input: input.id, reply: { id: prompt.id, text: prompt.content } }, nonce);
  };

  const kept = [answer, input];
  const stale = [answer, prompt, input];
  const duplicate = [{ ...answer, id: "13" }, ...kept];
  await assert.rejects(select(stale, kept), assert.AssertionError);
  assert.deepEqual(await select(kept), { input: "10", reply: "11", confirmation: "12" });
  assert.equal(await c.article(earlier.id).innerText(), earlier.content);

  // A correct cached link or rendered pair must not mask faulty history (or vice versa).
  for (const [reason, saved, rendered] of [
    ["reappearing prompt", kept, stale],
    ["missing input", [answer], kept],
    ["unlinked answer", [{ ...answer, message_reference: null }, input], kept],
    ["link to prompt", [{ ...answer, message_reference: { channel_id: "401", message_id: "11" } }, input], kept],
    ["changed answer ID", [{ ...answer, id: "13" }, input], kept],
    ["duplicate in history", duplicate, kept],
    ["wrong author", kept, [{ ...answer, author: input.author }, input]],
    ["wrong fruit", kept, [{ ...answer, content: nonce + " Apfel" }, input]],
    ["duplicate on screen", kept, duplicate],
    ["edited input", kept, [answer, { ...input, content: nonce }]],
  ]) await assert.rejects(select(saved, rendered), assert.AssertionError, reason);
});

import { codes } from "./media.mjs";
import { run } from "./run.mjs";
test("separate image and text answers; only numeric evidence in reports", async () => {
  const [image, file] = codes();
  assert.match(image, /^\d{6}$/);
  assert.match(file, /^\d{6}$/);
  assert.notEqual(image, file);
  for (const group of ["question", "media", "off"]) {
    const rows = [];
    const env = { ready: name => name === group, inspect() {}, close() {} };
    assert.equal(await run(env, group, row => rows.push(row), {
      [group]: () => ({ input: "1", reply: "2", text: "private" }),
    }), 0);
    assert.deepEqual(rows.map(row => row.name), [group, "result"]);
    assert.doesNotMatch(JSON.stringify(rows), /private/);
  }
});
