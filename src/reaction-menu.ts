const numbers = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣", "9️⃣", "🔟"] as const;
const pageSize = 8;

export type MenuOwner = { channelId: string; userId: string; sessionKey: string; sessionId: string; lifecycleRevision?: string };
export type MenuChoice<T> = { label: string; value: T };
type Selection<T> = { kind: "choose"; value: T } | { kind: "page"; index: number };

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

export function createReactionMenus<T, Context = undefined>(ttlMs = 120_000, now = Date.now) {
  const active = new Map<string, { owner: MenuOwner; actions: ReadonlyMap<string, Selection<T>>; context?: Context; expiresAt: number }>();
  return {
    add(messageId: string, owner: MenuOwner, actions: ReadonlyMap<string, Selection<T>>, context?: Context) {
      const t = now();
      for (const [id, menu] of active) if (menu.expiresAt <= t) active.delete(id);
      if (active.size >= 256) return false;
      active.set(messageId, { owner: { ...owner }, actions, context, expiresAt: t + ttlMs });
      return true;
    },
    claim(messageId: string, actor: { channelId: string; userId: string; emoji: string }, accept?: (context: Context) => boolean) {
      const menu = active.get(messageId);
      if (!menu) return;
      if (menu.expiresAt <= now()) {
        active.delete(messageId);
        return;
      }
      if (menu.owner.channelId !== actor.channelId || menu.owner.userId !== actor.userId) return;
      const selection = menu.actions.get(numbers.find(n => n.replaceAll("\uFE0F", "") === actor.emoji.replaceAll("\uFE0F", "")) ?? "");
      if (!selection || (accept && (menu.context === undefined || !accept(menu.context)))) return;
      active.delete(messageId);
      return { owner: menu.owner, selection, ...(menu.context !== undefined ? { context: menu.context } : {}) };
    },
  };
}
