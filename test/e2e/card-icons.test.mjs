import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { checkCard, MissingToolEvidence } from "./cases.mjs";
import { observeTurn } from "./client.mjs";

test("live card evidence requires rendered icons in the correct activity row", async t => {
  const browser = await chromium.launch({ channel: process.env.QA_BROWSER || "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  const image = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
  const article = page.locator("article");
  for (const mode of ["visible", "hidden", "transparent", "broken", "different-row", "failed", "late"]) {
    await page.setContent(`<article id="chat-messages-2-11" data-flx-author-id="4">
      <div class="messageContent"><div class="markup" style="white-space:pre-wrap"></div></div></article>`);
    await article.evaluateAll(observeTurn, { channel: "2", last: "10", toolStatus: true });
    const frames = await page.evaluate(async ({ image, mode }) => {
      const m = globalThis.document.querySelector(".markup");
      const alt = mode === "failed" ? "❌" : "✅";
      const style = mode === "hidden" ? "display:none" : mode === "transparent" ? "opacity:0" : "";
      const gap = mode === "different-row" ? "\n" : " ";
      m.innerHTML = `<span>QA Working\n\n</span><span><img alt="📊" src="${image}"></span><span> </span><span style="${style}"><img alt="${alt}"></span><span>${gap}Session Status ×3</span>`;
      const icons = m.querySelectorAll("img");
      await icons[0].decode();
      if (mode === "late") await new Promise(resolve => globalThis.requestAnimationFrame(resolve));
      icons[1].src = mode === "broken" ? "data:image/png;base64,AA==" : image;
      await icons[1].decode().catch(() => {});
      await new Promise(resolve => globalThis.requestAnimationFrame(resolve));
      globalThis.qaTurn.disconnect();
      return globalThis.qaTurn.frames;
    }, { image, mode });
    const check = () => checkCard("cards", { frames, input: "10", reply: { id: "12", text: "ok" } }, "4");
    if (mode === "visible" || mode === "late") check();
    else if (mode === "failed") assert.throws(check, /Tool failed/);
    else assert.throws(check, MissingToolEvidence, mode);
  }
});
