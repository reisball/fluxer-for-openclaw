import assert from "node:assert/strict";
import test from "node:test";
import { inboundStickers, requireStickerIds } from "../src/stickers.ts";

test("sticker IDs use Fluxer's decimal string schema without coercion", () => {
  const values = ["0", "9007199254740993", "9223372036854775807"];
  assert.deepEqual(requireStickerIds(values), values);
  for (const bad of [[], new Array(1), [1], ["01"], ["+1"], ["1\n"], ["-1"], ["9223372036854775808"], [...values, "1"]]) {
    assert.throws(() => requireStickerIds(bad));
  }
});

test("inbound sticker metadata retains order and only known wire fields", () => {
  const a = { id: "72", name: "/stop", animated: false };
  const b = { id: "71", name: "Wave" };
  assert.deepEqual(inboundStickers([{ ...a, description: "ignored" }, { id: 2, name: "bad" }, b]), [a, b]);
  for (const value of [null, {}, [null], [{ ...a, animated: "true" }], [a, b, a, b]]) {
    assert.deepEqual(inboundStickers(value), []);
  }
});
