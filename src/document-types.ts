export type DocumentType = "application/pdf" | "text/plain";

export function documentTypeForFilename(filename: string): DocumentType | undefined {
  if (/\.pdf$/i.test(filename)) return "application/pdf";
  if (/\.txt$/i.test(filename)) return "text/plain";
}

export function isSafeAttachmentFilename(filename: unknown): filename is string {
  return typeof filename === "string" && !!filename && filename === filename.trim() &&
    filename !== "." && filename !== ".." && Buffer.byteLength(filename) <= 255 &&
    !/[/\\\p{Cc}\p{Cf}\p{Cs}]/u.test(filename);
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

// Identify the supported format, not whether the document can be parsed. The
// runtime owns PDF extraction, model/provider policy and prompt boundaries.
export function matchesDocumentType(bytes: Buffer, contentType: DocumentType) {
  if (contentType === "application/pdf") {
    return /^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(bytes.toString("latin1", 0, 10)) &&
      /%%EOF[\t\n\f\r ]*$/.test(bytes.subarray(-1024).toString("latin1"));
  }
  // ASCII-only PDFs are valid UTF-8 but must not be admitted as plain text.
  if (bytes.toString("latin1", 0, 5) === "%PDF-") return false;
  try {
    const decoded = utf8.decode(bytes);
    return !!decoded.length && !/[\u0000-\u0008\u000b\u000e-\u001f\u007f-\u009f]/.test(decoded);
  } catch {
    return false;
  }
}
