import { isQuestion } from "./question.mjs";
import { observeDM } from "./direct.mjs";
import { requireReady } from "./client.mjs";

const scopes = {
  question: ["commands"], media: ["media"], off: ["off"],
  smoke: ["commands"],
  preview: ["partial", "block"],
  chat: ["commands", "cards", "off", "dm"],
};

export function validate(config, suite) {
  const { origin, user, guild, bot, rooms, viewerName } = config;
  const scope = scopes[suite];
  if (suite === "preview") requireReady(["gated", "growing"].includes(config.previewExpectation));
  const label = s => typeof s === "string" && s.trim() && !/["\\\r\n]/.test(s);
  requireReady(Array.isArray(scope) && new URL(origin).origin === origin && origin.startsWith("https://"));
  requireReady([viewerName, bot.name, bot.tag].every(label));
  const ids = [user, guild, bot.id, ...scope.map(k => rooms[k]?.id)];
  requireReady(ids.every(id => typeof id === "string" && /^[1-9]\d{0,19}$/.test(id)) &&
    new Set(ids).size === ids.length);
  requireReady(scope.every(k => k === "dm" || label(rooms[k].name)));
  return scope;
}

export function browserAdapter(chromium, config, storageState, proxy) {
  const { origin, guild, user, viewerName, bot, rooms } = config;
  const links = new Map();
  let browser, page, scope, active, verifiedDM;
  const target = key => origin + "/channels/" + (key === "dm" ? "@me" : guild) + "/" + rooms[key].id;

  async function verify(p, key, role, id, channel) {
    return p === page && active === key && scope.includes(key) && role === "viewer" &&
      id === user && channel === rooms[key].id && p.url() === target(key) &&
      await p.locator('[aria-label^="Benutzermenü für "] [data-flx-user-id]:visible').count() === 1 &&
      await p.locator('[aria-label="Benutzermenü für ' + viewerName + ' öffnen"] [data-flx-user-id="' + user + '"]:visible').count() === 1 &&
      (key !== "dm" || verifiedDM() &&
        await p.locator('[class*=ChannelHeader] [data-flx-user-id]:visible').count() === 1 &&
        await p.locator('[class*=ChannelHeader] [data-flx-user-id="' + bot.id + '"]:visible').count() === 1);
  }

  async function open(key, role) {
    requireReady(scope.includes(key) && role === "viewer");
    active = key;
    const channel = rooms[key].id;
    const label = key === "dm" ? "@" + bot.name : "#" + rooms[key].name;
    const composer = '[contenteditable=true][aria-label="Nachricht an ' + label + '"]';
    if (page.url() !== target(key)) await page.goto(target(key), { waitUntil: "domcontentloaded" });
    const box = page.locator(composer);
    await box.waitFor({ timeout: 15000 });
    requireReady(await verify(page, key, role, user, channel) && !(await box.innerText()).trim() &&
      !await box.locator("[data-lexical-composer-mention]").count() && !await page.locator("[role=dialog]:visible").count());
    return { page, channel, guild, user, composer };
  }

  return {
    origin, bot, open, verify, previewExpectation: config.previewExpectation, ...reactions(bot.id),
    ready(suite) { scope = validate(config, suite); return true; },
    author: el => el.getAttribute("data-flx-author-id"),
    async botOption(el, id) {
      return id === bot.id && await el.locator('[data-flx-user-id="' + id + '"]').count() === 1;
    },
    async replyTarget(el) {
      requireReady(await el.locator("button[class*=repliedTextPreview]:visible").count() === 1);
      return links.get(await el.getAttribute("data-message-id"));
    },
    async inspect() {
      browser = await chromium.launch({
        channel: process.env.QA_BROWSER || "chrome", proxy,
        env: { HOME: process.env.HOME, PATH: process.env.PATH, LANG: "de_DE.UTF-8" },
      });
      page = await browser.newPage({ locale: "de-DE", storageState, permissions: [] });
      if (scope.includes("dm")) verifiedDM = observeDM(page, config);
      page.on("response", async res => {
        const channel = rooms[active]?.id;
        if (!res.url().startsWith(origin + "/api/v1/channels/" + channel + "/messages?") || !res.ok()) return;
        try {
          for (const m of await res.json()) {
            const ref = m.message_reference;
            if (m.author?.id === bot.id && m.channel_id === channel && ref?.message_id && ref.channel_id === channel)
              links.set(m.id, ref.message_id);
          }
        } catch { /* Missing reply evidence fails the preview check. */ }
      });
      for (const key of scope) await open(key, "viewer");
    },
    async submit(p, channel) {
      // Wait for the confirmed row instead of accepting an optimistic client ID.
      const endpoint = origin + "/api/v1/channels/" + channel + "/messages";
      const [response] = await Promise.all([
        p.waitForResponse(r => r.url() === endpoint && r.request().method() === "POST", { timeout: 10000 }),
        p.keyboard.press("Enter"),
      ]);
      requireReady(response.ok());
      const { id } = await response.json();
      requireReady(typeof id === "string" && /^\d+$/.test(id));
      await p.locator('#chat-messages-' + channel + '-' + id + '[data-flx-author-id="' + user + '"]').waitFor({ timeout: 10000 });
      return id;
    },
    async close() { await browser?.close(); },
  };
}

function controls(el) { return el.locator('button[class*=reactionButton]:visible, [role=button][class*=reactionButton]:visible'); }
async function labels(el) {
  if (await el.count() !== 1 || !await el.isVisible())
    throw Error();
  const names = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "keycap_ten"];
  const values = await controls(el).evaluateAll((bs, names) => bs.map(b => {
    const name = b.querySelector('img')?.alt;
    if (names.includes(name) && b.ariaLabel?.startsWith(name + ":"))
      return name === "keycap_ten" ? "🔟" : (names.indexOf(name) + 1) + "️⃣";
    return b.innerText.match(/[1-9]️?⃣|🔟/u)?.[0] ?? "";
  }), names);
  if (values.some(v => !v))
    throw Error();
  return values;
}
export function reactions(bot) {
  return {
    numbers: async (el) => (await labels(el)).filter(Boolean),
    async reaction(el, emoji) {
      const list = await labels(el);
      if (emoji !== "2️⃣" || list.filter(x => x === emoji).length !== 1)
        throw Error();
      const button = controls(el).filter({ has: el.page().locator('img[alt="two"]') }).or(controls(el).filter({ hasText: "2️⃣" }));
      if (await button.count() !== 1)
        throw Error();
      return button;
    },
    async pin(target) {
      // Hover first: Fluxer remounts this button on pointer entry.
      await target.hover({ timeout: 3000 });
      return target.elementHandle();
    },
    async click(handle, el, nonce) {
      const message = await el.getAttribute("id");
      const { menu, text } = await el.locator('[class*=messageContent] [class*=markup]').evaluate(b => {
        const copy = b.cloneNode(true);
        for (const i of copy.querySelectorAll("img"))
          i.replaceWith(i.alt);
        const ol = copy.querySelector("ol");
        if (ol && ol.start === 1 && !ol.reversed &&
            [...ol.children].every(li => li.tagName === "LI" && !li.hasAttribute("value"))) {
          ol.replaceWith("\n" + [...ol.children].map((li, i) => (i + 1) + ". " + li.textContent.trim()).join("\n") + "\n");
        }
        return { menu: b.innerHTML, text: copy.textContent.trim() };
      });
      if (!message || (nonce === undefined ? !/^2️⃣ off\s*$/m.test(text) : !isQuestion(text, nonce)))
        throw Error();
      await handle.evaluate((b, { message, bot, menu }) => {
        const guard = e => {
          const a = b.closest('article,[role=article]');
          const tokens = [b.innerText, ...Array.from(b.querySelectorAll("img"), i => i.alt === "two" && b.ariaLabel?.startsWith("two:") ? "2️⃣" : i.alt)].join(" ").match(/[1-9]️?⃣|🔟/gu);
          const match = tokens?.length === 1 && tokens[0] === "2️⃣" &&
            a?.querySelector('[class*=messageContent] [class*=markup]')?.innerHTML === menu && b.isConnected && b.contains(e.target) && a?.id === message && a.dataset.flxAuthorId === bot &&
            (b.innerText.includes("2️⃣") || b.querySelector('img[alt="two"]'));
          if (!match) {
            e.stopImmediatePropagation();
            e.preventDefault();
          }
          b.qaAccepted = !!match;
        };
        globalThis.addEventListener("click", guard, { once: true, capture: true });
      }, { message, bot, menu });
      await handle.click({ timeout: 3000 });
      if (!await handle.evaluate(b => b.qaAccepted === true))
        throw Error();
    }
  };
}
