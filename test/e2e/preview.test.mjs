import assert from "node:assert/strict";
import test from "node:test";
import { previewPrompt, verifyPreview } from "./preview.mjs";

const nonce = "SYNTHETIC";
const card = "⏳ 00:01\n🛠️ Session Status";
const pattern = Array(22).fill("0,1,2,3,4,5,6,7,8,9").join(";");
const paragraphs = Array.from({ length: 8 }, (_, i) =>
  `A${i + 1}: ${pattern} Z${i + 1}`);
const through = count => nonce + " " + paragraphs.slice(0, count).join("\n\n");
const first = through(1);
const middle = through(4);
const fragment = first + "\n\nA2: 0,1";
const final = through(8) + " ENDE-" + nonce;
const frames = (...texts) => texts.map(text => ({ id: "synthetic", text }));

test("prompt requests read-only status and delimits a synthetic answer", () => {
  const prompt = previewPrompt(nonce);
  assert.match(prompt, /session_status.*nur lesend/);
  assert.match(prompt, /keine Sitzungsdetails/);
  assert.ok(prompt.includes(nonce + " A1: "));
  assert.ok(prompt.includes(" Z8 ENDE-" + nonce));
  assert.throws(() => previewPrompt("invalid\ninput"));
});

for (const mode of ["partial", "block"]) {
  test(mode + " with hooks requires activity then the complete answer without early text", () => {
    const observe = (...values) => verifyPreview(mode, nonce, frames(...values), final, "gated");
    assert.deepEqual(observe("⏳ 00:01", card, card, final, final), { prefixes: 0 });
    assert.deepEqual(observe("00:03 · Working\n\n Session Status: running",
      "00:05 · Working\n\n Session Status ×3\n \n (bearbeitet)", final), { prefixes: 0 });
    for (const early of ["S", first, fragment, "other text", card + "\n" + first, card + " unfiltered"]) {
      assert.throws(() => observe(card, early, final), { qaStep: "preview-early-text" });
    }
    assert.throws(() => observe(final), { qaStep: "preview-tool" });
    assert.throws(() => observe(card), { qaStep: "preview-final" });
    assert.throws(() => observe(card, final, card));
    assert.throws(() => verifyPreview(mode, nonce, frames(card, final), final, "growing"), { qaStep: "preview-growth" });
    assert.throws(() => verifyPreview(mode, nonce, frames(card, final), final, "automatic"));
    assert.throws(() => verifyPreview(mode, nonce, frames(card, first), first, "gated"), { qaStep: "fixture-count" });
    const changedId = frames(card, final);
    changedId[1].id = "elsewhere";
    assert.throws(() => verifyPreview(mode, nonce, changedId, final, "gated"));
  });
}

test("partial requires an unfinished paragraph and counts distinct nonfinal prefixes", () => {
  const observed = frames("⏳ 00:00", card, card, first, fragment, fragment, final, final);
  assert.deepEqual(verifyPreview("partial", nonce, observed, final), { prefixes: 2 });
  for (const extra of [middle, first + "\n\nA2:", through(8) + " EN"]) {
    assert.throws(() => verifyPreview("partial", nonce, frames(card, first, extra, final), final));
  }
});

test("edited labels on observed frames are not part of the plain reply", () => {
  const observed = frames(card, first, first + " (bearbeitet)", middle + "\n(bearbeitet)", final + " (bearbeitet)");
  assert.deepEqual(verifyPreview("block", nonce, observed, final), { prefixes: 2 });
});

test("block allows coalescing and the final tail, but not a single split paragraph", () => {
  const observed = frames(card, first, middle, through(8), final);
  assert.deepEqual(verifyPreview("block", nonce, observed, final), { prefixes: 3 });
  for (const split of [fragment, fragment + " Z2"]) {
    assert.throws(() => verifyPreview("block", nonce, frames(card, first, split, middle, final), final));
  }
});

test("requires tool activity before the answer, then only growing answer text", () => {
  for (const observed of [
    frames(first, middle, final),
    frames(first, card, middle, final),
    frames(card + "\n" + first, middle, through(8), final),
    frames(card, first, card, middle, final),
    frames(card, middle, first, final),
    frames(card, first, first, final),
    frames(card, first, middle),
    frames(card, first, middle, final, middle),
    frames(card, first, middle, middle + "unexpected", final),
  ]) {
    assert.throws(() => verifyPreview("block", nonce, observed, final), /^Error: Invalid preview evidence$/);
  }
});

test("the card, previews and final edit must share one nonempty identifier", () => {
  for (let i = 0; i < 4; i++) {
    const observed = frames(card, first, middle, final);
    observed[i].id = "other";
    assert.throws(() => verifyPreview("block", nonce, observed, final));
  }
  const missing = frames(card, first, middle, final).map(({ text }) => ({ text }));
  assert.throws(() => verifyPreview("block", nonce, missing, final));
});

test("rejects malformed or incomplete paragraphs even when all observed prefixes match", () => {
  for (const answer of [
    through(8),
    final + " extra",
    final.replace("A6: 0,1", "A6: 0,2"),
    final.replace("A6:", "A5:"),
    final.replace("Z6", "Z7"),
    final.replace("A6:", "A6: A6:"),
    final.replace(paragraphs[5], "A6: Z6"),
    final.replace(paragraphs[5], "A6: Session Status Z6"),
    final.replace("\n\nA6:", " A6:"),
    final.replace("\n\nA6:", "\n\nExtra\n\nA6:"),
  ]) {
    assert.throws(() => verifyPreview("block", nonce, frames(card, first, middle, answer), answer));
  }
  assert.throws(() => verifyPreview("block", "OTHER", frames(card, first, middle, final), final));
  assert.throws(() => verifyPreview("off", nonce, frames(card, first, middle, final), final));
});
