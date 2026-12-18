import test from "node:test";
import assert from "node:assert/strict";
import { menuSelection, reactionMenuPage } from "../src/reaction-menu.ts";

test("numbered pages expose every choice and independent navigation", () => {
  const choices = Array.from({ length: 19 }, (_, value) => ({ value, label: String(value) }));
  assert.deepEqual(reactionMenuPage(choices)?.actions.get("🔟"), { kind: "page", index: 1 });
  assert.deepEqual(reactionMenuPage(choices, 2)?.actions.get("9️⃣"), { kind: "page", index: 1 });
  assert.deepEqual(reactionMenuPage(choices, 2)?.actions.get("3️⃣"), { kind: "choose", value: 18 });
  assert.equal(reactionMenuPage(choices, 3), undefined);
});

test("only numbered choices on this page are accepted, including unqualified keycaps", () => {
  const page = reactionMenuPage([{ label: "First", value: 1 }])!;
  assert.deepEqual(menuSelection(page.actions, "1⃣"), { kind: "choose", value: 1 });
  for (const emoji of ["1", "2️⃣", "👍", "♾️", "👎"]) assert.equal(menuSelection(page.actions, emoji), undefined);
});
