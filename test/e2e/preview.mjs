function check(condition) {
  // Never include captured messages or identifiers in test reports.
  if (!condition) throw new Error("Invalid preview evidence");
}

function checkNonce(nonce) {
  check(typeof nonce === "string" && /^[A-Za-z0-9_-]+$/.test(nonce));
}

export function previewPrompt(nonce) {
  checkNonce(nonce);
  return [
    "Nutze zuerst dreimal nacheinander ausschließlich session_status für die aktuelle Sitzung, nur lesend.",
    "Gib keine Sitzungsdetails wieder.",
    "Erzähle danach eine erfundene Geschichte über einen Leuchtturm in genau acht Absätzen",
    "mit je etwa 235 Zeichen (insgesamt unter 3000 Zeichen). Nur Klartext, keine Überschrift.",
    "Schreibe jeden Absatz auf eine Zeile und trenne die Absätze durch eine Leerzeile.",
    "Kennzeichne die Absätze der Reihe nach mit A1: bis A8: am Anfang und Z1 bis Z8 am Ende.",
    `Beginne die erste Zeile mit „${nonce} A1: “ und beende die letzte mit „ Z8 ENDE-${nonce}“.`,
  ].join(" ");
}

const tool = /\bsession[ _]status\b/i;

function paragraphRanges(nonce, finalText) {
  check(typeof finalText === "string" && !tool.test(finalText));
  const paragraphs = finalText.split("\n\n");
  check(paragraphs.length === 8);
  let offset = 0;
  return paragraphs.map((paragraph, index) => {
    const number = index + 1;
    const start = (number === 1 ? nonce + " " : "") + `A${number}: `;
    const tail = number === 8 ? ` ENDE-${nonce}` : "";
    const end = ` Z${number}` + tail;
    check(paragraph.startsWith(start) && paragraph.endsWith(end));
    const body = paragraph.slice(start.length, -end.length);
    check(body.trim() && !/[\r\n]|\b(?:A\d+:|Z\d+\b|ENDE-)/.test(body));
    const bodyStart = offset + start.length;
    offset += paragraph.length;
    const boundary = offset - tail.length;
    offset += 2; // Blank line between paragraphs.
    return { bodyStart, boundary };
  });
}

// Ordered visible message bodies without reply quotes, including the final edit.
export function verifyPreview(mode, nonce, frames, finalText) {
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
    if (!length && !finalText.startsWith(text)) {
      // The clock may render before the first tool row. Never strip a card from an answer.
      check(!text.includes(nonce) && !/\bA[1-8]:/.test(text));
      if (tool.test(text)) sawTool = true;
      continue;
    }
    check(sawTool && finalText.startsWith(text) && text.length >= length);
    if (text.length === length) continue;
    length = text.length;
    if (length === finalText.length) continue;
    prefixes++;
    if (mode === "block") check(ranges.some(range => length === range.boundary));
    if (ranges.some(range => length > range.bodyStart && length < range.boundary)) unfinished = true;
  }
  check(length === finalText.length && prefixes >= 2 && (mode === "block" || unfinished));
  return { prefixes };
}
