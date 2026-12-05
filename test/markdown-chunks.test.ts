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

test("hard breaks keep adjacent static and animated community emoji intact", sdk, () => {
  const tokens = ["<:wave_2:123456789012345678>", "<a:dance:987654321098765432>"];
  const text = "😀".repeat(1948) + tokens.join("") + "x".repeat(3890) + tokens[0] + "z".repeat(4000);
  const parts = chunkFluxerMarkdown(text);
  assert.ok(parts.every(p => p.length <= 3900 && p.isWellFormed()));
  assert.equal(parts.join(""), text);
  assert.deepEqual(parts.flatMap(p => [...p.matchAll(/<a?:\w+:\d+>/g)].map(m => m[0])), [...tokens, tokens[0]]);
});

test("emoji-like literal text in a fence retains SDK chunking", sdk, async () => {
  const { chunkMarkdownTextWithMode } = await import("openclaw/plugin-sdk/reply-chunking");
  const text = "```txt\n" + "x".repeat(22) + "<:name:123456789012345678>".repeat(3) + "\n```";
  assert.deepEqual(chunkFluxerMarkdown(text, 40), chunkMarkdownTextWithMode(text, 40, "length"));
});

test("emoji in regular prose retain the SDK's word boundaries", sdk, async () => {
  const { chunkMarkdownTextWithMode } = await import("openclaw/plugin-sdk/reply-chunking");
  const text = "alpha bravo <:wave:123456789> charlie delta ".repeat(50);
  assert.deepEqual(chunkFluxerMarkdown(text, 32), chunkMarkdownTextWithMode(text, 32, "length"));
});

test("authored private-use text and combining marks next to emoji survive hard cuts", sdk, () => {
  const token = "<:a:1>";
  const text = "\uE000" + "\u0300".repeat(5) + "\u0600" + token + "\u0300".repeat(10) + "tail";
  const parts = chunkFluxerMarkdown(text, token.length);
  assert.ok(parts.every(p => p.length <= token.length));
  assert.equal(parts.join(""), text);
  assert.ok(parts.some(p => p.includes(token)));
});

test("fitting links containing custom emoji keep their SDK boundaries", sdk, async () => {
  const { chunkMarkdownTextWithMode } = await import("openclaw/plugin-sdk/reply-chunking");
  const link = "[wave <:wave:123456789>](https://example.org)";
  const text = "before ".repeat(9) + link + " after".repeat(12);
  assert.deepEqual(chunkFluxerMarkdown(text, link.length + 2), chunkMarkdownTextWithMode(text, link.length + 2, "length"));
});

test("rejects a limit smaller than a renderable token but not its fenced literal", sdk, () => {
  const token = "<a:long_name:123456789012345678>";
  assert.throws(() => chunkFluxerMarkdown(token, 20), /limit too small for custom emoji/);
  const parts = chunkFluxerMarkdown("```\n" + token + "\n```", 20);
  assert.ok(parts.every(p => p.length <= 20));
});
