import type { MenuReply } from "./channel.ts";
import { menuSelection, reactionMenuPage, type MenuChoice, type MenuOwner, type Selection } from "./reaction-menu.ts";
import type { ReactionEngine } from "./reaction-engine.ts";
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
  engine: ReactionEngine;
  resolve(source: MenuSource, stage: MenuStage, interaction: { opening: Opening } | { reaction: FluxerReaction; expected: MenuOwner }): Promise<ResolvedMenu | undefined>;
  send(source: MenuSource, text: string, notice?: string): Promise<string>;
  apply(reaction: FluxerReaction, stage: MenuStage, value: string, expected: MenuOwner, source: MenuSource): Promise<void>;
  onReactionError?(source: MenuSource, error: unknown): Promise<void>;
}) {
  async function show(page: MenuPage, menu: ResolvedMenu) {
    const { source } = page;
    const rendered = reactionMenuPage(menu.choices, page.index);
    if (!rendered || deps.signal.aborted) return false;
    menu.assertAuthorizedCurrent?.();
    const slot = deps.engine.reserve({ kind: "menu", timeoutSeconds: source.timeoutSeconds });
    if (!slot) {
      await deps.send(source, "Too many active menus. Try again in a moment.");
      return true;
    }
    try {
      const id = await deps.send(source, `${menu.title}\n\n${rendered.text}`, menu.notice);
      const owner = { ...menu.owner };
      void slot.bind({
        channelId: owner.channelId, guildId: source.guildId, messageId: id, emojis: rendered.actions.keys(),
        async handle(reaction) {
          if (reaction.userId !== owner.userId) return;
          const selection = menuSelection(rendered.actions, reaction.emoji);
          if (!selection) return;
          slot.release();
          await select(page, owner, selection, reaction);
        },
      });
      return true;
    } catch (error) {
      slot.release();
      throw error;
    }
  }

  async function select(page: MenuPage, owner: MenuOwner,
    selection: Selection<string>, reaction: FluxerReaction) {
    const { source, stage } = page;
    try {
      const menu = await deps.resolve(source, stage, { reaction, expected: owner });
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
        const models = await deps.resolve(source, next, { reaction, expected: owner });
        if (models && sameMenuSession(owner, models.owner)) await show({ source, stage: next, index: 0 }, models);
        return;
      }
      await deps.apply(reaction, stage, value, owner, source);
    } catch (error) {
      if (!deps.onReactionError) throw error;
      await deps.onReactionError(source, error);
    }
  }

  return {
    async open(source: MenuSource, command: MenuCommand, opening: Opening) {
      if (deps.signal.aborted) return false;
      const stage = { command };
      const menu = await deps.resolve(source, stage, { opening });
      return menu ? show({ source, stage, index: 0 }, menu) : false;
    },
  };
}
