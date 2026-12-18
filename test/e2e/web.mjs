import { requireReady } from "./client.mjs";

// Inject Playwright from the operator's private project. No browser binary,
// cookie jar or deployment mechanism is shipped in the plugin package.
export function webFixture(chromium, config, host) {
  const sessions = new Map();
  let browser;
  const { rooms, accounts, selectors } = config;
  const identity = async (page, role) => {
    const { account, id } = accounts[role];
    return await page.locator(account).isVisible() &&
      await page.locator(account).getAttribute(selectors.userId) === id;
  };
  return {
    ...host, origin: config.origin, bot: config.bot,
    async start(archive, sha) {
      await host.start(archive, sha);
      browser = await chromium.launch({ channel: config.browser || "chrome" });
    },
    async restore() {
      let closed = true;
      try { await browser?.close(); } catch { closed = false; }
      sessions.clear();
      return await host.restore() === true && closed;
    },
    async open(key, role) {
      const room = rooms[key], account = accounts[role];
      requireReady(room && account && account.storageState && /^https:\/\//.test(config.origin) &&
        new URL(config.origin).origin === config.origin && /^\d+$/.test(room.channel) &&
        (key === "dm" || /^\d+$/.test(room.guild)));
      if (!sessions.has(role)) {
        const context = await browser.newContext({ storageState: account.storageState, permissions: [] });
        sessions.set(role, await context.newPage());
      }
      const page = sessions.get(role);
      const url = config.origin + "/channels/" + (key === "dm" ? "@me" : room.guild) + "/" + room.channel;
      if (page.url() !== url) await page.goto(url, { waitUntil: "domcontentloaded" });
      await page.locator(room.composer).waitFor({ timeout: 15000 });
      return { ...room, page, user: account.id };
    },
    async verify(page, key, role, user, channel) {
      return sessions.get(role) === page && rooms[key].channel === channel &&
        accounts[role].id === user && await identity(page, role) &&
        await page.locator(rooms[key].destination).isVisible() &&
        await host.verify(page, key, role, user, channel) === true;
    },
    author: host.author ?? (el => el.getAttribute(selectors.authorId)),
    botOption: host.botOption ?? (async (el, id) => await el.getAttribute(selectors.userId) === id),
    replyTarget: host.replyTarget ?? (el => el.locator(selectors.quote).getAttribute(selectors.replyId)),
    reaction: host.reaction ?? ((el, emoji) => el.locator(selectors.reactions).filter({ hasText: emoji })),
    numbers: host.numbers ?? (async el => (await el.locator(selectors.reactions).allInnerTexts())
      .flatMap(s => s.match(/[1-9]\uFE0F?\u20E3|🔟/gu) ?? [])),
  };
}
