import type { MenuReply } from "./channel.ts";
import { createReactionMenus, reactionMenuPage, type MenuChoice, type MenuOwner } from "./reaction-menu.ts";
import type { FluxerReaction } from "./transport.ts";

export type MenuCommand = "model" | "think" | "reasoning" | "verbose";
export type MenuStage = { command: MenuCommand; provider?: string };
export type MenuSource = { menuReply?: MenuReply; timeoutSeconds?: number; channelId: string; userId: string; guildId?: string; messageId: string };
type ResolvedMenu = { owner: MenuOwner; title: string; notice?: string; choices: readonly MenuChoice<string>[]; assertAuthorizedCurrent?: () => void };
type MenuPage = { source: MenuSource; stage: MenuStage; index: number };

export function sameMenuSession(a: MenuOwner, b: MenuOwner) {
  return a.sessionKey === b.sessionKey && a.sessionId === b.sessionId &&
    a.lifecycleRevision === b.lifecycleRevision;
}

export function createReactionMenuController<Opening>(deps: {
  signal: AbortSignal;
  botId: string;
  addReaction(channelId: string, messageId: string, emoji: string): Promise<void>;
  resolve(source: MenuSource, stage: MenuStage, interaction: { opening: Opening } | { reaction: FluxerReaction; expected: MenuOwner }): Promise<ResolvedMenu | undefined>;
  send(source: MenuSource, text: string, notice?: string): Promise<string>;
  apply(reaction: FluxerReaction, stage: MenuStage, value: string, expected: MenuOwner, source: MenuSource): Promise<void>;
  onReactionError?(source: MenuSource, error: unknown): Promise<void>;
}) {
  const registry = createReactionMenus<string, MenuPage>();

  async function addPageReactions(channelId: string, messageId: string, emojis: Iterable<string>) {
    for (const emoji of emojis) {
      if (deps.signal.aborted || !registry.isActive(messageId)) return;
      try {
        await deps.addReaction(channelId, messageId, emoji);
      } catch {
        // A missing reaction can still be added manually by the requester.
      }
    }
  }

  async function show(page: MenuPage, menu: ResolvedMenu) {
    const { source } = page;
    const rendered = reactionMenuPage(menu.choices, page.index);
    if (!rendered || deps.signal.aborted) return false;
    menu.assertAuthorizedCurrent?.();
    const slot = registry.reserve(source.timeoutSeconds);
    if (!slot) {
      await deps.send(source, "Too many active menus. Try again in a moment.");
      return true;
    }
    try {
      const id = await deps.send(source, `${menu.title}\n\n${rendered.text}`, menu.notice);
      if (!deps.signal.aborted && slot.add(id, menu.owner, rendered.actions, page)) {
        // Register before the first click and keep REST latency off the inbound queue.
        void addPageReactions(source.channelId, id, rendered.actions.keys());
      }
    } finally {
      slot.release();
    }
    return true;
  }

  return {
    async open(source: MenuSource, command: MenuCommand, opening: Opening) {
      if (deps.signal.aborted) return false;
      const stage = { command };
      const menu = await deps.resolve(source, stage, { opening });
      return menu ? show({ source, stage, index: 0 }, menu) : false;
    },
    async react(reaction: FluxerReaction) {
      if (deps.signal.aborted || reaction.userId === deps.botId) return;
      const claimed = registry.claim(reaction.messageId, reaction, source =>
        reaction.guildId === undefined || reaction.guildId === source.source.guildId);
      if (!claimed?.context) return;
      const { selection, owner, context: page } = claimed;
      const { source, stage } = page;
      try {
        // The claimed menu records the originating community, including when
        // Fluxer omits it from a reaction event.
        const scopedReaction = { ...reaction, guildId: source.guildId };
        const menu = await deps.resolve(source, stage, { reaction: scopedReaction, expected: owner });
        if (!menu || deps.signal.aborted || !sameMenuSession(owner, menu.owner)) return;
        if (selection.kind === "page") {
          await show({ ...page, index: selection.index }, menu);
          return;
        }
        const value = selection.value;
        if (!menu.choices.some(item => item.value === value)) {
          await deps.send(source, "Available choices changed. Open the menu again.");
          return;
        }
        if (stage.command === "model" && !stage.provider) {
          const next = { command: "model", provider: value } as const;
          const models = await deps.resolve(source, next, { reaction: scopedReaction, expected: owner });
          if (models && sameMenuSession(owner, models.owner)) await show({ source, stage: next, index: 0 }, models);
          return;
        }
        await deps.apply(scopedReaction, stage, value, owner, source);
      } catch (error) {
        if (!deps.onReactionError) throw error;
        await deps.onReactionError(source, error);
      }
    },
  };
}
