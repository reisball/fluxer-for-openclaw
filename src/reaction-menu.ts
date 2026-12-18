const numbers = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣", "9️⃣", "🔟"] as const;
const pageSize = 8;

export type MenuOwner = { scope?: "direct"; channelId: string; userId: string; sessionKey: string; sessionId: string; lifecycleRevision?: string };
export type MenuChoice<T> = { label: string; value: T };
export type Selection<T> = { kind: "choose"; value: T } | { kind: "page"; index: number };

export function reactionMenuPage<T>(choices: readonly MenuChoice<T>[], index = 0) {
  const count = Math.ceil(choices.length / pageSize);
  if (!Number.isInteger(index) || index < 0 || index >= count) return;
  const actions = new Map<string, Selection<T>>();
  const rows = choices.slice(index * pageSize, (index + 1) * pageSize).map(({ label, value }, i) => {
    actions.set(numbers[i], { kind: "choose", value });
    return `${numbers[i]} ${label.replace(/[\r\n]/g, " ").slice(0, 144)}`;
  });
  if (index > 0) {
    actions.set("9️⃣", { kind: "page", index: index - 1 });
    rows.push("9️⃣ Previous page");
  }
  if (index + 1 < count) {
    actions.set("🔟", { kind: "page", index: index + 1 });
    rows.push("🔟 Next page");
  }
  return { actions, text: [...rows, count > 1 ? `Page ${index + 1}/${count}` : "",
    "React to this message with the corresponding number."].filter(Boolean).join("\n") };
}

export function menuSelection<T>(actions: ReadonlyMap<string, Selection<T>>, emoji: string) {
  const key = numbers.find(n => n.replaceAll("\uFE0F", "") === emoji.replaceAll("\uFE0F", ""));
  return key && actions.get(key);
}
