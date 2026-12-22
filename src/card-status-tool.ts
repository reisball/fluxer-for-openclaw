import type { AnyAgentTool, OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import type { BehaviorConfig } from "./behavior.ts";
import { channel } from "./identity.ts";

export const statusTool = "fluxer_status";
export type CardScope = { accountId: string; agentId: string; sessionKey: string };
type Binding = CardScope & {
  target: string;
  runId: () => string | undefined;
  active: () => boolean;
  pending: Map<string, string | undefined>;
};

// No last-card fallback: more than one dispatch can be active in a conversation.
const cards = new Set<Binding>();

export function bindCard(scope: CardScope, target: string, runId: Binding["runId"], active: Binding["active"]) {
  const binding: Binding = { ...scope, target, runId, active, pending: new Map() };
  cards.add(binding);
  return {
    owns(id: string) { return binding.pending.has(id); },
    take(id: string) {
      const text = binding.pending.get(id);
      if (text) binding.pending.set(id, undefined);
      return text;
    },
    release() {
      cards.delete(binding);
      binding.pending.clear();
    },
  };
}

// Registration is only relevant for installations using the rolling list.
// Actual availability always depends on the resolved, active turn below.
export function usesStatusList(config: BehaviorConfig) {
  const list = (scope?: { behavior?: BehaviorConfig["account"] }) => scope?.behavior?.statusCard?.status?.mode === "list";
  return [config.defaults, config.account, config.dmDefaults, config.dm].some(behavior => list({ behavior })) ||
    list(config.channelTypes?.privateText) || Object.values(config.communities ?? {}).some(community =>
      list(community) || Object.values(community.channels ?? {}).some(list) ||
      Object.values(community.categories ?? {}).some(list) || Object.values(community.channelTypes ?? {}).some(list));
}

export function registerCardStatus(api: OpenClawPluginApi) {
  api.registerTool({
    contextVersion: 2,
    create(ctx) {
      if (ctx.messageChannel !== channel || !ctx.agentAccountId || !ctx.agentId || !ctx.sessionKey ||
          !ctx.nativeChannelId || !ctx.runId || typeof ctx.assertInvocationCurrent !== "function") return null;
      // OpenClaw builds the tool list before notifying the channel of the
      // run. Only discovery may consider a card still awaiting that signal.
      const runId = ctx.runId;
      const resolve = (phase: "discover" | "execute") => {
        const matches = [...cards].filter(card => {
          if (card.agentId !== ctx.agentId || card.sessionKey !== ctx.sessionKey ||
              card.accountId !== ctx.agentAccountId || card.target !== ctx.nativeChannelId || !card.active()) return false;
          const confirmed = card.runId();
          return confirmed === runId || (phase === "discover" && confirmed === undefined);
        });
        return matches.length === 1 ? matches[0] : undefined;
      };
      const card = resolve("discover");
      if (!card) return null;
      return {
        name: statusTool, label: "Fluxer card status",
        description: "For a brief, disposable progress note in this turn's Fluxer working card. " +
          "Use once per update instead of repeating it in chat. Not for questions, answers, or anything that must remain visible.",
        parameters: {
          type: "object", additionalProperties: false, required: ["text"],
          properties: { text: { type: "string", minLength: 1, maxLength: 500, description: "Short public status, plain text." } },
        } as AnyAgentTool["parameters"],
        async execute(id: string, args: unknown, signal?: AbortSignal) {
          const text = (args as { text?: unknown })?.text;
          if (!id || typeof text !== "string" || !text.trim() || text.length > 500) throw new Error("Invalid Fluxer status note");
          signal?.throwIfAborted();
          ctx.assertInvocationCurrent();
          if (resolve("execute") !== card) throw new Error("Fluxer card no longer available");
          // Never send from the tool. Only the matching visible SDK completion
          // can publish this note, after the host's normal progress checks.
          if (!card.pending.has(id)) card.pending.set(id, text.trim());
          return { content: [{ type: "text" as const, text: "Status staged for the working card." }], details: { staged: true } };
        },
      };
    },
  }, { name: statusTool });
}
