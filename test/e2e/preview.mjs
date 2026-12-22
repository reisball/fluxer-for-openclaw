import { Blocked } from "./client.mjs";

export class InvalidSample extends Blocked {
  constructor(step, paragraph) {
    super("Invalid preview sample");
    this.qaStep = step;
    this.paragraph = paragraph;
  }
}

function check(condition, qaStep = "preview-evidence") {
  // Never include captured messages or identifiers in test reports.
  if (!condition) throw Object.assign(new Error("Invalid preview evidence"), { qaStep });
}

function checkNonce(nonce) {
  check(typeof nonce === "string" && /^[A-Za-z0-9_-]+$/.test(nonce));
}

const line = Array.from({ length: 22 }, () => "0,1,2,3,4,5,6,7,8,9").join(";");

export function previewPrompt(nonce) {
  checkNonce(nonce);
  // One sentence per paragraph avoids sentence-boundary fallbacks in block mode.
  return [
    "Nutze zuerst dreimal session_status nur lesend, keine Sitzungsdetails ausgeben.",
    "Gib danach ausschließlich das Muster aus: keine Kommentare, Erklärungen, Überschriften oder Codeblöcke.",
    "Kopiere alle 22 Zahlengruppen pro Absatz unverändert. Ändere nur die Absatznummern und ergänze die Start- und Endkennung.",
    "Wiederhole die folgende Musterzeile genau achtmal als Klartext, mit einer Leerzeile zwischen den Absätzen.",
    "Ersetze in jedem Absatz n in An und Zn mit seiner Nummer von 1 bis 8.",
    `Die erste Zeile beginnt mit „${nonce} A1: “ und die letzte endet auf „ Z8 ENDE-${nonce}“.`,
    `Musterzeile: An: ${line} Zn`,
  ].join(" ");
}

const tool = /\bsession[ _]status\b/i;

function paragraphRanges(nonce, finalText) {
  check(typeof finalText === "string");
  if (tool.test(finalText)) throw new InvalidSample("fixture-text");
  const paragraphs = finalText.split("\n\n");
  if (paragraphs.length !== 8) throw new InvalidSample("fixture-count");
  let offset = 0;
  return paragraphs.map((paragraph, index) => {
    const number = index + 1;
    const start = (number === 1 ? nonce + " " : "") + `A${number}: `;
    const tail = number === 8 ? ` ENDE-${nonce}` : "";
    const end = ` Z${number}` + tail;
    if (!paragraph.startsWith(start) || !paragraph.endsWith(end)) throw new InvalidSample("fixture-marker", number);
    const body = paragraph.slice(start.length, -end.length);
    if (body !== line) throw new InvalidSample("fixture-text", number);
    const bodyStart = offset + start.length;
    offset += paragraph.length;
    const boundary = offset - tail.length;
    offset += 2; // Blank line between paragraphs.
    return { bodyStart, boundary };
  });
}

// The synthetic turn only requests Session Status. Do not treat arbitrary
// non-prefix text (for example a rewritten answer) as a progress card.
function activityOnly(text) {
  const title = /^(?:⏳\s*)?(?:(?:\d+:)?\d\d:\d\d(?:\s*·\s*Working)?|Working)$/u;
  const status = /^(?:(?:📊|🛠️|⏳|✅)\s*)*Session[ _]Status(?: ×[1-3])?(?:: (?:running|completed))?$/iu;
  return text.split("\n").every(row => !row.trim() || title.test(row.trim()) || status.test(row.trim()));
}

// Ordered visible message bodies without reply quotes, including the final edit.
export function verifyPreview(mode, nonce, frames, finalText, expectation = "growing") {
  check(expectation === "gated" || expectation === "growing");
  checkNonce(nonce);
  check(mode === "partial" || mode === "block");
  const ranges = paragraphRanges(nonce, finalText);
  check(Array.isArray(frames));
  const id = frames[0]?.id;
  check(typeof id === "string" && id.trim());
  let sawTool = false;
  let unfinished = false;
  let length = 0;
  let prefixes = 0;
  for (const frame of frames) {
    check(frame?.id === id && typeof frame.text === "string");
    const text = frame.text.replace(/\s*\(bearbeitet\)\s*$/, "").trim();
    check(text);
    if (expectation === "gated" && text !== finalText) {
      check(!length && activityOnly(text), "preview-early-text");
      if (tool.test(text)) sawTool = true;
      continue;
    }
    if (!length && !finalText.startsWith(text)) {
      // The clock may render before the first tool row. Never strip a card from an answer.
      check(!text.includes(nonce) && !/\bA[1-8]:/.test(text), "preview-prefix");
      if (tool.test(text)) sawTool = true;
      continue;
    }
    check(sawTool, "preview-tool");
    check(finalText.startsWith(text) && text.length >= length, "preview-prefix");
    if (text.length === length) continue;
    length = text.length;
    if (length === finalText.length) continue;
    prefixes++;
    if (mode === "block") check(ranges.some(range => length === range.boundary), "block-boundary");
    if (ranges.some(range => length > range.bodyStart && length < range.boundary)) unfinished = true;
  }
  check(length === finalText.length, "preview-final");
  if (expectation === "gated") return { prefixes };
  check(prefixes >= 2, "preview-growth");
  check(mode === "block" || unfinished, "partial-boundary");
  return { prefixes };
}
