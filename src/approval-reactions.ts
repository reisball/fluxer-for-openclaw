import { randomUUID } from "node:crypto";
import { copyReplyPayloadMetadata, type ReplyPayload } from "openclaw/plugin-sdk/reply-payload";
import { getRuntimeConfigSnapshot } from "openclaw/plugin-sdk/runtime-config-snapshot";
import { buildApprovalReactionHint, listApprovalReactionBindings, resolveApprovalReactionDecision } from "openclaw/plugin-sdk/approval-reaction-runtime";
import { resolveApprovalOverGateway } from "openclaw/plugin-sdk/approval-gateway-runtime";
import { isId, prepareApprovalActor } from "./channel.ts";
import { channel, targetPrefix } from "./identity.ts";
import type { FluxerReaction, Transport } from "./transport.ts";

const marker = "fluxerExecPrompt";
type Decision = "allow-once" | "allow-always" | "deny";
type Request = {
  approvalId: string; expiresAtMs: number; allowedDecisions: readonly Decision[];
  target: string; sessionKey: string; direct: boolean;
};
type Prompt = Request & {
  deadline: number; text?: string; guildId?: string; messageId?: string; resolving?: boolean;
};

// Earlier hosts omit the reviewer's conversation from the Gateway request.
export function supportsApprovalReactions(version?: string) {
  const match = /^(\d{4})\.(\d{1,2})\.(\d{1,2})(?:[-+].+)?$/.exec(version ?? "");
  if (!match) return false;
  const date = Number(match[1]) * 10000 + Number(match[2]) * 100 + Number(match[3]);
  return date > 20261207 || (date === 20261207 && !version?.includes("-"));
}

// One account lifetime. An opaque payload marker survives host cloning, but
// neither an arbitrary outbound message nor matching prompt text is authority.
export function createApprovalReactions(ctx: any, transport: Transport, current: () => boolean) {
  const prompts = new Map<string, Prompt>();
  const live = (p: Prompt) => !transport.signal.aborted && Date.now() < p.expiresAtMs && performance.now() < p.deadline;
  function clear(approvalId: string) {
    for (const [key, p] of prompts) if (p.approvalId === approvalId) prompts.delete(key);
  }
  transport.signal.addEventListener("abort", () => prompts.clear(), { once: true });
  function prepare(payload: ReplyPayload, request: Request) {
    const ttl = request.expiresAtMs - Date.now();
    if (!current() || !payload.text || !Number.isFinite(ttl) || ttl <= 0 || !request.allowedDecisions.length) return payload;
    for (const [key, p] of prompts) if (!live(p)) prompts.delete(key);
    if (prompts.size >= 256 || [...prompts.values()].some(p => p.approvalId === request.approvalId)) return payload;
    const hint = buildApprovalReactionHint(request);
    if (!hint) return payload;
    const key = randomUUID();
    const text = payload.text + "\n\n" + hint;
    prompts.set(key, { ...request, deadline: performance.now() + ttl, text });
    return copyReplyPayloadMetadata(payload, { ...payload, text, channelData: { ...payload.channelData, [marker]: key } });
  }
  async function delivered(payload: ReplyPayload, target: string, guildId: string | undefined, messageId: string) {
    const key = payload.channelData?.[marker];
    if (typeof key !== "string") return;
    const p = prompts.get(key);
    if (!p || p.messageId || !live(p) || p.text !== payload.text || p.target !== target ||
        p.direct !== (guildId === undefined) || !isId(messageId) || !current()) return;
    delete p.text;
    p.messageId = messageId;
    p.guildId = guildId;
    for (const { emoji } of listApprovalReactionBindings(p)) {
      if (!current() || !live(p) || prompts.get(key) !== p) return;
      try { await transport.setOwnReaction(target, messageId, emoji, false); }
      catch { /* The original /approve commands remain available. */ }
    }
  }
  async function react(event: FluxerReaction) {
    if (!current() || event.userId === transport.botId || !isId(event.userId)) return;
    const found = [...prompts].find(([, p]) => p.messageId === event.messageId);
    if (!found) return;
    const [key, p] = found;
    if (p.resolving || !live(p) || p.target !== event.channelId ||
        (event.guildId !== undefined && event.guildId !== p.guildId)) return;
    const choice = resolveApprovalReactionDecision({ reactionKey: event.emoji, allowedDecisions: p.allowedDecisions });
    if (!choice) return;
    const cfg = getRuntimeConfigSnapshot() ?? ctx.cfg;
    const actor = await prepareApprovalActor(ctx, cfg, transport, { ...event, guildId: p.guildId },
      p.sessionKey, "/approve " + p.approvalId + " " + choice.decision);
    if (!actor || p.resolving || !live(p) || !current() || prompts.get(key) !== p) return;
    actor.assertAuthorizedCurrent();
    // Admission may yield, so claim only after authorization. Core serializes
    // this with text /approve and checks the pending request and origin again.
    p.resolving = true;
    try {
      await resolveApprovalOverGateway({
        cfg, approvalKind: "exec", approvalId: p.approvalId, decision: choice.decision,
        channel, accountId: ctx.account.accountId, senderId: actor.sender.id, conversationId: targetPrefix + p.target,
      });
      clear(p.approvalId);
    } finally { p.resolving = false; }
  }
  return { prepare, delivered, react, clear };
}
