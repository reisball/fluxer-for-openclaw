import { randomUUID } from "node:crypto";
import { copyReplyPayloadMetadata, type ReplyPayload } from "openclaw/plugin-sdk/reply-payload";
import { getRuntimeConfigSnapshot } from "openclaw/plugin-sdk/runtime-config-snapshot";
import { buildApprovalReactionHint, listApprovalReactionBindings, resolveApprovalReactionDecision } from "openclaw/plugin-sdk/approval-reaction-runtime";
import { resolveApprovalOverGateway } from "openclaw/plugin-sdk/approval-gateway-runtime";
import { isId, prepareApprovalActor } from "./channel.ts";
import { channel, targetPrefix } from "./identity.ts";
import type { ReactionEngine, ReactionSlot } from "./reaction-engine.ts";
import type { FluxerReaction, Transport } from "./transport.ts";

const marker = "fluxerApprovalPrompt";
type Decision = "allow-once" | "allow-always" | "deny";
export type ApprovalKind = "exec" | "plugin" | "system-agent";
type Request = {
  kind: ApprovalKind;
  approvalId: string; expiresAtMs: number; allowedDecisions: readonly Decision[];
  target: string; sessionKey: string; direct: boolean;
};
type Prompt = Request & {
  slot: ReactionSlot; text?: string; resolving?: boolean;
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
export function createApprovalReactions(ctx: any, transport: Transport, engine: ReactionEngine, current: () => boolean) {
  // Before delivery only the opaque marker is known. Afterwards the engine
  // routes by message ID; text resolutions still cancel by approval ID.
  const pending = new Map<string, Prompt>();
  const byId = new Map<string, ReactionSlot>();
  function clear(kind: ApprovalKind, approvalId: string) {
    byId.get(kind + ":" + approvalId)?.release();
  }
  function prepare(payload: ReplyPayload, request: Request) {
    const { approvalId, expiresAtMs } = request;
    const binding = request.kind + ":" + approvalId;
    if (!current() || !payload.text || !Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now() ||
        byId.get(binding)?.active()) return payload;
    const hint = buildApprovalReactionHint(request);
    if (!hint) return payload;
    const key = randomUUID();
    const slot = engine.reserve({
      kind: "approval", expiresAtMs, current,
      onRelease() {
        pending.delete(key);
        byId.delete(binding);
      },
    });
    if (!slot) return payload;
    const text = payload.text + "\n\n" + hint;
    byId.set(binding, slot);
    pending.set(key, { ...request, slot, text });
    return copyReplyPayloadMetadata(payload, { ...payload, text, channelData: { ...payload.channelData, [marker]: key } });
  }
  async function delivered(payload: ReplyPayload, target: string, guildId: string | undefined, messageId: string) {
    const key = payload.channelData?.[marker];
    if (typeof key !== "string") return;
    const p = pending.get(key);
    if (!p || !p.slot.active() || p.text !== payload.text || p.target !== target ||
        p.direct !== (guildId === undefined) || !isId(messageId) || !current()) return;
    pending.delete(key);
    delete p.text;
    await p.slot.bind({
      messageId, guildId, channelId: target,
      emojis: listApprovalReactionBindings(p).map(choice => choice.emoji),
      handle: event => decide(p, event),
    });
  }
  async function decide(p: Prompt, event: FluxerReaction) {
    if (!current() || p.resolving || !isId(event.userId)) return;
    const choice = resolveApprovalReactionDecision({ reactionKey: event.emoji, allowedDecisions: p.allowedDecisions });
    if (!choice) return;
    const cfg = getRuntimeConfigSnapshot() ?? ctx.cfg;
    const actor = await prepareApprovalActor(ctx, cfg, transport, event,
      p.sessionKey, "/approve " + p.approvalId + " " + choice.decision);
    if (!actor || p.resolving || !p.slot.active() || !current()) return;
    actor.assertAuthorizedCurrent();
    // Admission may yield, so claim only after authorization. Core serializes
    // this with text /approve and checks the pending request and origin again.
    p.resolving = true;
    try {
      await resolveApprovalOverGateway({
        cfg, approvalKind: p.kind, approvalId: p.approvalId, decision: choice.decision,
        channel, accountId: ctx.account.accountId, senderId: actor.sender.id, conversationId: targetPrefix + p.target,
      });
      p.slot.release();
    } finally { p.resolving = false; }
  }
  return { prepare, delivered, clear };
}
