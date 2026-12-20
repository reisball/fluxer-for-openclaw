import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

export const tag = () => "QA" + randomUUID().replaceAll("-", "").slice(0, 12);
export class Blocked extends Error {}
export function requireReady(condition) {
  if (!condition) throw new Blocked();
}

export async function until(read, timeout = 60000) {
  const end = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await sleep(200);
  } while (Date.now() < end);
  throw new Error("Missing observation");
}

// The browser adapter resolves the signed-in user and author IDs. Display
// names and accessible labels alone are not authorization or sender proof.
export async function client(env, key, role = "viewer") {
  const { page, channel, composer, user, guild } = await env.open(key, role);
  const { origin, bot } = env;
  const direct = key === "dm";
  const decimal = id => typeof id === "string" && /^\d+$/.test(id);
  requireReady(new URL(origin).origin === origin && origin.startsWith("https://") &&
    [channel, user, bot.id].every(decimal) && user !== bot.id && (direct || decimal(guild)));
  const url = origin + "/channels/" + (direct ? "@me" : guild) + "/" + channel;
  const box = page.locator(composer);
  const articles = page.locator('[id^="chat-messages-' + channel + '-"]:is(article,[role=article])');
  page.setDefaultTimeout(5000);

  async function guard() {
    requireReady(page.url() === url && await env.verify(page, key, role, user, channel) === true &&
      await box.isVisible() && !await page.locator('[role=dialog]:visible').count());
  }
  await guard();
  async function rows() {
    return articles.evaluateAll(list => list.map(a => {
      const body = a.querySelector('[class*=messageContent] [class*=markup]');
      let text = body?.innerText ?? "";
      // Keycap images have no innerText. Only augment plain, visible menu
      // lines when their DOM text agrees with the rendered layout.
      if (body && body.textContent === text && body.querySelector("img")) {
        const copy = body.cloneNode(true);
        const originals = body.querySelectorAll("img");
        copy.querySelectorAll("img").forEach((img, i) => {
          if (/^(?:[1-9]\uFE0F?\u20E3|🔟)$/u.test(img.alt) && originals[i].checkVisibility()) img.replaceWith(img.alt);
        });
        text = copy.textContent;
      }
      return {
        id: a.id.split("-").at(-1),
        text: text.replace(/\s*\(bearbeitet\)\s*$/, "").trim(),
      };
    }));
  }

  const article = id => {
    requireReady(decimal(id));
    return page.locator("#chat-messages-" + channel + "-" + id);
  };
  async function author(row) {
    const id = await env.author(article(row.id));
    requireReady(id === user || id === bot.id);
    return id;
  }

  async function send(text, { mention = !direct, done = s => !!s, reload = false, toolStatus = false } = {}) {
    await guard();
    const clean = s => s.replace(/Vollständiger Benutzer-Tag: @[^ ]+#[0-9]+/g, "").trim().replace(/\s+/g, " ");
    requireReady(!(await box.innerText()).trim() && !await box.locator('[data-lexical-composer-mention]').count());
    await box.focus();
    if (mention) {
      await page.keyboard.insertText("@" + bot.name);
      const option = page.getByRole("option").filter({ has: page.getByText(bot.tag, { exact: true }) });
      await option.waitFor();
      await guard();
      requireReady(await env.botOption(option, bot.id) === true);
      await option.click();
      await box.locator('[data-lexical-composer-mention=user]').waitFor();
    }
    await guard();
    requireReady(await box.evaluate(e => e.contains(e.ownerDocument.activeElement)));
    await page.keyboard.insertText((mention ? " " : "") + text);
    const expected = (mention ? "@" + bot.name + " " : "") + text;
    const before = await rows();
    const last = before.at(-1)?.id ?? "0";
    requireReady(decimal(last));
    // Capture transient updates, not just the DOM left after a turn.
    const watch = await articles.evaluateAll(observeTurn, { channel, last, toolStatus });
    requireReady(watch);
    let input, frames;
    const fresh = async () => (await rows()).filter(r => decimal(r.id) && BigInt(r.id) > BigInt(last));
    try {
      await guard();
      requireReady(clean(await box.innerText()) === clean(expected) &&
        await box.locator('[data-lexical-composer-mention=user]').count() === Number(mention) &&
        await box.evaluate(e => e.contains(e.ownerDocument.activeElement)));
      const confirmed = await env.submit(page, channel);
      input = await until(async () => {
        const first = (await fresh())[0];
        if (!first?.text) return;
        requireReady(first.id === confirmed && await author(first) === user && clean(first.text) === clean(expected));
        return first;
      }, 10000);
      await until(async () => (await fresh()).find(r => r.id !== input.id && done(r.text)));
      await sleep(900);
      frames = await page.evaluate(() => {
        const data = globalThis.qaTurn.frames;
        return data;
      });
      requireReady(frames.length < 500);
    } finally {
      await page.evaluate(() => { globalThis.qaTurn?.disconnect(); delete globalThis.qaTurn; });
    }
    const check = async () => {
      await guard();
      const items = await fresh();
      assert.equal(items[0]?.id, input.id);
      assert.equal(items.length, 2);
      const reply = items[1];
      assert.equal(await author(reply), bot.id);
      assert.ok(done(reply.text));
      return reply;
    };
    const reply = await check();
    if (reload) {
      await page.reload();
      await article(input.id).waitFor();
      await article(reply.id).waitFor();
      // A cached working card may be painted before refreshed history.
      await until(async () => (await rows()).some(r => r.id === reply.id && r.text === reply.text), 5000);
      assert.deepEqual(await check(), reply);
    }
    // The local optimistic input can have a temporary ID. Exclude only
    // a single vanished copy with the exact current sender and input.
    const candidates = frames.filter(r => r.id !== input.id && r.id !== reply?.id);
    const temporary = new Set(candidates.map(r => r.id));
    const ownCopy = temporary.size === 1 && candidates.every(r => r.author === user && clean(r.text) === clean(expected));
    return { input: input.id, reply, frames: frames.filter(r => r.id !== input.id && !(ownCopy && temporary.has(r.id))) };
  }

  async function react(message, emoji, confirm, nonce) {
    await guard();
    requireReady(await author(message) === bot.id);
    const target = article(message.id);
    const button = await env.reaction(target, emoji);
    requireReady(await button.isVisible() && await button.isEnabled() &&
      await button.evaluate((b, id) => b.closest("article,[role=article]")?.id === id,
        "chat-messages-" + channel + "-" + message.id));
    const last = (await rows()).at(-1);
    requireReady(last?.id === message.id && last.text === message.text);
    await guard();
    requireReady(await author(message) === bot.id);
    // Pin the click to the original DOM node, not a replacement menu.
    const handle = await env.pin(button, target);
    requireReady(handle && await handle.evaluate((b, id) => b.closest("article,[role=article]")?.id === id,
      "chat-messages-" + channel + "-" + message.id));
    await guard();
    requireReady((await rows()).at(-1)?.text === message.text && await author(message) === bot.id);
    await env.click(handle, target, nonce);
    const newer = async () => (await rows()).filter(r => BigInt(r.id) > BigInt(last.id));
    await until(async () => (await newer()).some(r => confirm(r.text)));
    await sleep(900);
    await guard();
    const replies = await newer();
    assert.equal(replies.length, 1);
    assert.equal(await author(replies[0]), bot.id);
    assert.ok(confirm(replies[0].text));
    return replies[0].id;
  }
  return { send, react, guard, article, page, user, channel };
}

// Runs in the page. Fluxer renders tool/status emoji as images, not innerText.
export function observeTurn(_list, { channel, last, toolStatus }) {
  const doc = globalThis.document;
  const frames = [];
  function cardText(body) {
    const raw = body.innerText;
    if (!toolStatus || !body.querySelector("img")) return raw;
    let plain = "", rendered = "";
    function visit(node) {
      if (node.nodeType === 3) {
        plain += node.data;
        rendered += node.data;
        return;
      }
      if (node.nodeType !== 1 || !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return;
      if (node.tagName === "TIME") return;
      if (node.tagName === "IMG") {
        if (node.complete && node.naturalWidth && node.width && node.height &&
            /^(?:📊|✅|⏳|❌|❔|⏸️?|⏭️?|⏹️?)$/u.test(node.alt)) rendered += node.alt;
        return;
      }
      for (const child of node.childNodes) visit(child);
    }
    visit(body);
    // Never infer a line boundary. Ignore a trailing edit timestamp only.
    const visible = raw.replace(/\s*\(bearbeitet\)\s*$/, "").trimEnd();
    return plain.trimEnd() === visible || plain === raw ? rendered : raw;
  }
  function capture() {
    for (const a of doc.querySelectorAll('[id^="chat-messages-' + channel + '-"]:is(article,[role=article])')) {
      const id = a.id.split("-").at(-1);
      if (!/^\d+$/.test(id) || BigInt(id) <= BigInt(last)) continue;
      const body = a.querySelector('[class*=messageContent] [class*=markup]');
      const text = body && cardText(body).trim();
      if (text && frames.length < 500 && (frames.at(-1)?.text !== text || frames.at(-1)?.id !== id)) frames.push({ id, text, author: a.getAttribute("data-flx-author-id") });
    }
  }
  const observer = new globalThis.MutationObserver(capture);
  globalThis.qaTurn?.disconnect();
  observer.observe(doc.body, { childList: true, characterData: true, subtree: true, attributes: toolStatus });
  if (toolStatus) doc.addEventListener("load", capture, true);
  globalThis.qaTurn = { disconnect() {
    observer.disconnect();
    doc.removeEventListener("load", capture, true);
  }, frames };
  return true;
}
