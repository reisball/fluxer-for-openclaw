export function publicMediaUrl(value: unknown, origins: readonly string[], channelId: string, id: string, fileName: string) {
  if (typeof value !== "string" || value.length > 2048 || /[#\\\s\p{Cc}\p{Cf}]/u.test(value)) return;
  // Match the raw path, not a WHATWG URL pathname with dot segments removed.
  // Only the original CDN attachment key is accepted; no proxy, API, or transform routes.
  const parts = /^https:\/\/([^/@?]+)(\/(?:media\/)?attachments\/([0-9]+)\/([0-9]+)\/([^/?]+))(\?[^?]+)?$/.exec(value);
  if (!parts || parts[3] !== channelId || parts[4] !== id) return;
  try {
    const parsed = new URL(value);
    if (!origins.includes(parsed.origin) || parsed.protocol !== "https:" || parsed.username || parsed.password ||
        parsed.pathname !== parts[2] || decodeURIComponent(parts[5]) !== fileName) return;
    if (parts[6]) {
      // Standard signed CDN URLs only. Never rewrite the signed query or accept
      // attachment tokens, data-package URLs, or caller-supplied transformations.
      const fields = [...parsed.searchParams];
      const signature = /^\?(?:(?:ex|is)=[a-fA-F0-9]{8}|hm=[a-fA-F0-9]{64})(?:&(?:(?:ex|is)=[a-fA-F0-9]{8}|hm=[a-fA-F0-9]{64})){2}$/;
      if (!signature.test(parts[6]) || new Set(fields.map(([name]) => name)).size !== 3 ||
          Number.parseInt(parsed.searchParams.get("ex")!, 16) * 1000 <= Date.now()) return;
    }
    return value;
  } catch { /* A malformed URL is not a candidate. */ }
}

// Null means invalid/expired; undefined means the event has no expiry field.
export function attachmentExpiry(raw: unknown): number | null | undefined {
  if (raw == null) return;
  if (typeof raw !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(raw)) return null;
  const value = Date.parse(raw);
  return Number.isFinite(value) && value > Date.now() ? value : null;
}
