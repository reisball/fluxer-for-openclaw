export function isSafeAttachmentFilename(filename: unknown): filename is string {
  return typeof filename === "string" && !!filename && filename === filename.trim() &&
    filename !== "." && filename !== ".." && filename.length <= 255 &&
    !/[/\\\p{Cc}\p{Cf}\p{Cs}]/u.test(filename);
}
