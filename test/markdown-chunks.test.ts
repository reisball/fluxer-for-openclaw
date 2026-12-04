import assert from "node:assert/strict";
import test from "node:test";
import { chunkFluxerMarkdown } from "../src/markdown-chunks.ts";

const small = "| Name | State |\r\n| :--- | ---: |\r\n| A | **ok** |";
let peer = false;
try {
  import.meta.resolve("openclaw/plugin-sdk/reply-chunking");
  peer = true;
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
}
const sdk = { skip: !peer && !process.env.OPENCLAW_SDK_ROOT && "Requires an installed OpenClaw peer SDK" };

test("fitting native Markdown is byte-for-byte unchanged without initializing the SDK", () => {
  const text = "# Heading\r\n\r\n- **bold** *em* [link](https://example.org)\r\n\r\n" + small;
  assert.deepEqual(chunkFluxerMarkdown(text), [text]);
  assert.deepEqual(chunkFluxerMarkdown("a".repeat(3900)), ["a".repeat(3900)]);
  assert.deepEqual(chunkFluxerMarkdown("  \n"), []);
});

test("splits surrounding prose without splitting the fitting table or losing its quote prefix", sdk, () => {
  const quoted = small.split("\r\n").map(line => "> " + line).join("\r\n");
  const parts = chunkFluxerMarkdown(["before ".repeat(30), quoted, "after ".repeat(30)].join("\r\n\r\n"), quoted.length);
  assert.ok(parts.every(p => p.length <= quoted.length && p.trim()));
  const index = parts.indexOf(quoted);
  assert.ok(index > 0 && index < parts.length - 1);
  assert.equal(parts.slice(0, index).join(" ").match(/before/g)?.length, 30);
  assert.equal(parts.slice(index + 1).join(" ").match(/after/g)?.length, 30);
});

test("only oversized tables use the SDK fallback, with rows in source order", sdk, () => {
  const big = ["Key | State", "--- | ---", ...Array.from({ length: 10 }, (_, n) => `row-${n} | value-${n}`)].join("\n");
  const parts = chunkFluxerMarkdown(small + "\n\n" + big + "\n\nTail", 70);
  assert.ok(parts.every(p => p.length <= 70));
  assert.equal(parts[0], small);
  assert.deepEqual(parts.join("\n").match(/row-\d/g), Array.from({ length: 10 }, (_, n) => "row-" + n));
  assert.match(parts.join("\n"), /• State: value-9/);
  assert.ok(parts.at(-1)?.endsWith("Tail"));
});

test("an oversized header-only table keeps its headers", sdk, () => {
  const text = "LongHeader".repeat(9) + " | Other\n--- | ---";
  const parts = chunkFluxerMarkdown(text, 80);
  assert.ok(parts.length > 1 && parts.every(p => p.length <= 80));
  assert.ok(parts.join("\n").includes("Other"));
});

test("reopens fenced code and leaves literal table syntax and Unicode intact", sdk, () => {
  const code = ["left | right", "--- | ---", ...Array(8).fill("a | 👩‍💻")].join("\n");
  const parts = chunkFluxerMarkdown("```md\n" + code + "\n```", 50);
  assert.ok(parts.length > 1);
  assert.ok(parts.every(p => p.length <= 50 && p.startsWith("```md\n") && p.endsWith("\n```")));
  assert.equal(parts.map(p => p.slice(6, -4)).join("\n"), code);
});

test("honors the transport cap even when asked for more, without splitting surrogate pairs", sdk, () => {
  const text = "x" + "😀".repeat(4000);
  const parts = chunkFluxerMarkdown(text, 4000);
  assert.ok(parts.every(p => p.length <= 3900 && p.isWellFormed()));
  assert.equal(parts.join(""), text);
});
