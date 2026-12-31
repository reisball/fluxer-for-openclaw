import { chromium } from "playwright-core";
import test from "node:test";
import assert from "node:assert/strict";
import { reactions } from "./adapter.mjs";
const env = reactions("4");
test("pin exact keycap after reorder and reject changed or detached controls", async (t) => {
  const b = await chromium.launch({ channel: process.env.QA_BROWSER || "chrome" });
  t.after(() => b.close());
  const p = await b.newPage({ offline: true });
  await p.setContent('<article id="test" data-flx-author-id="4"><button class="reactionButton">1️⃣</button><button class="reactionButton">2️⃣</button><div class="messageContent"><div class="markup">2️⃣ off</div></div></article>');
  const el = p.locator("article");
  const target = await env.reaction(el, "2️⃣");
  await el.evaluate(a => a.append(a.firstChild));
  assert.equal(await target.innerText(), "2️⃣");
  const h = await env.pin(target, p.locator("article"));
  await env.click(h, p.locator("article"));
  await el.locator(".markup").evaluate(e => e.innerText = "2️⃣ on");
  await assert.rejects(env.click(h, p.locator("article")));
  await el.locator(".markup").evaluate(e => e.innerText = "2️⃣ off");
  await h.evaluate(b => b.innerText = "1️⃣");
  await assert.rejects(env.click(h, p.locator("article")));
  await h.evaluate(b => { b.innerText = "2️⃣"; b.remove(); });
  await assert.rejects(env.click(h, p.locator("article")));
  await assert.rejects(env.reaction(el, "2️⃣"));
  await el.evaluate(a => a.remove());
  await assert.rejects(env.numbers(el));
});
test('pin after Fluxer remounts on hover', async (t) => {
  const b = await chromium.launch({ channel: process.env.QA_BROWSER || "chrome" });
  t.after(() => b.close());
  const p = await b.newPage({ offline: true });
  await p.setContent('<article id="test" data-flx-author-id="4"><button class="reactionButton">2️⃣</button><div class="messageContent"><div class="markup">2️⃣ off</div></div></article>');
  await p.locator("button").evaluate(b => b.addEventListener("mouseenter", () => b.replaceWith(b.cloneNode(true)), { once: true }));
  const target = await env.reaction(p.locator("article"), "2️⃣");
  const h = await env.pin(target, p.locator("article"));
  await env.click(h, p.locator("article"));
});

test("the synthetic question cannot select a different prompt or a verbose menu", async t => {
  const b = await chromium.launch({ channel: process.env.QA_BROWSER || "chrome" });
  t.after(() => b.close());
  const p = await b.newPage({ offline: true });
  const nonce = "QA0123456789ab";
  await p.setContent('<article id="test" data-flx-author-id="4"><button class="reactionButton">2️⃣</button>' +
    '<div class="messageContent"><div class="markup">Obst ' + nonce + '?<ol><li>Apfel</li><li>Birne</li></ol>' +
    'Tap 1️⃣ 2️⃣ below or type your answer here. Mention me if required.</div></div></article>');
  const article = p.locator("article");
  const handle = await env.pin(await env.reaction(article, "2️⃣"));
  await assert.rejects(env.click(handle, article));
  await assert.rejects(env.click(handle, article, "QA000000000000"));
  await env.click(handle, article, nonce);
  await p.locator(".markup").evaluate(e => e.innerText = "2️⃣ off");
  await assert.rejects(env.click(handle, article, nonce));
});
