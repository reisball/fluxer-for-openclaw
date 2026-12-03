import test from "node:test";
import assert from "node:assert/strict";
import { createReactionMenus, reactionMenuPage } from "../src/reaction-menu.ts";

test("numbered pages expose every choice and independent navigation", () => {
  const choices = Array.from({ length: 19 }, (_, value) => ({ value, label: String(value) }));
  assert.deepEqual(reactionMenuPage(choices)?.actions.get("🔟"), { kind: "page", index: 1 });
  assert.deepEqual(reactionMenuPage(choices, 2)?.actions.get("9️⃣"), { kind: "page", index: 1 });
  assert.deepEqual(reactionMenuPage(choices, 2)?.actions.get("3️⃣"), { kind: "choose", value: 18 });
  assert.equal(reactionMenuPage(choices, 3), undefined);
});

test("only the original actor in the original channel can claim a menu once before expiry", () => {
  let now = 100;
  const menus = createReactionMenus<number>(20, () => now);
  const owner = { userId: "9", channelId: "8", sessionKey: "key", sessionId: "session" };
  const page = reactionMenuPage([{ label: "First", value: 1 }])!;
  const actor = { userId: "9", channelId: "8", emoji: "1⃣" };
  assert.equal(menus.add("5", owner, page.actions), true);
  assert.equal(menus.claim("5", { ...actor, userId: "7" }), undefined);
  assert.equal(menus.claim("5", { ...actor, channelId: "7" }), undefined);
  assert.equal(menus.claim("7", actor), undefined);
  assert.deepEqual(menus.claim("5", actor), { owner, selection: { kind: "choose", value: 1 } });
  assert.equal(menus.claim("5", actor), undefined);
  menus.add("6", owner, page.actions);
  now = 120;
  assert.equal(menus.claim("6", actor), undefined);
});
