// Fluxer SnowflakeStringType: canonical decimal, signed 64-bit nonnegative range.
// Never pass a snowflake through Number; ordinary IDs exceed its safe precision.
const maxId = "9223372036854775807";
function isStickerId(value: unknown): value is string {
  return typeof value === "string" && value.length <= maxId.length &&
    /^(0|[1-9][0-9]*)$/.test(value) && (value.length < maxId.length || value <= maxId);
}

export function requireStickerIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 3) {
    throw new Error("Provide one to three Fluxer sticker IDs in stickerId");
  }
  const ids = [...value];
  if (!ids.every(isStickerId)) throw new Error("Invalid Fluxer sticker ID string");
  return ids;
}

type Sticker = { id: string; name: string; animated?: boolean };

export function inboundStickers(value: unknown): Sticker[] {
  if (!Array.isArray(value) || value.length > 3) return [];
  return value.flatMap((item): Sticker[] => {
    if (!isStickerId(item?.id) || typeof item.name !== "string" || !item.name.trim() ||
        item.name.length > 128 || (item.animated !== undefined && typeof item.animated !== "boolean")) return [];
    return [{ id: item.id, name: item.name, ...(item.animated === undefined ? {} : { animated: item.animated }) }];
  });
}
