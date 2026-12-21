import { randomUUID } from "node:crypto";
import { copyReplyPayloadMetadata, type ReplyPayload } from "openclaw/plugin-sdk/reply-payload";
import { getRuntimeConfigSnapshot } from "openclaw/plugin-sdk/runtime-config-snapshot";
import { buildApprovalReactionHint, listApprovalReactionBindings, resolveApprovalReactionDecision } from "openclaw/plugin-sdk/approval-reaction-runtime";
import { resolveApprovalOverGateway } from "openclaw/plugin-sdk/approval-gateway-runtime";
import { isId, prepareApprovalActor } from "./channel.ts";
import { channel, targetPrefix } from "./identity.ts";
import type { ReactionEngine, ReactionSlot } from "./reaction-engine.ts";
import type { FluxerReaction, Transport } from "./transport.ts";

import { createApprovalActivity, gatewayOutcome, type ApprovalState } from "./approval-activity.ts";

const marker = "fluxerApprovalPrompt";
type Decision = "allow-once" | "allow-always" | "deny";
export type ApprovalKind = "exec" | "plugin" | "system-agent";
type Request = {
  kind: ApprovalKind;
  agentId?: string | null;
  createdAtMs?: number; approvalId: string; expiresAtMs: number; allowedDecisions: readonly Decision[];
  target: string; sessionKey: string; direct: boolean;
};
type Prompt = Request & {
  activity: ReturnType<ReturnType<typeof createApprovalActivity>["track"]>;
  slot: ReactionSlot; text?: string; resolving?: boolean; submitted?: boolean;
};

function systemReactionHint(request: Request) {
  const choices = listApprovalReactionBindings(request).map(({ emoji, label }) => emoji + " **" + label + "**");
  return choices.length ? "\n**Or react with:**\n" + choices.join("　│　") : "";
}

// Earlier hosts omit the reviewer's conversation from the Gateway request.
export function supportsApprovalReactions(version?: string) {
  const match = /^(\d{4})\.(\d{1,2})\.(\d{1,2})(?:[-+].+)?$/.exec(version ?? "");
  if (!match) return false;
  const date = Number(match[1]) * 10000 + Number(match[2]) * 100 + Number(match[3]);
  return date > 20261207 || (date === 20261207 && !version?.includes("-"));
}

// One account lifetime. An opaque payload marker survives host cloning, but
// neither an arbitrary outbound message nor matching prompt text is authority.
export function createApprovalReactions(ctx: any, transport: Transport, engine: ReactionEngine, current: () => boolean,
  warn = () => {}, interactive = true) {
  const activity = createApprovalActivity(transport, current, warn);
  // Before delivery only the opaque marker is known. Afterwards the engine
  // routes by message ID; text resolutions still cancel by approval ID.
  const pending = new Map<string, Prompt>();
  const byId = new Map<string, Prompt>();
  function clear(kind: ApprovalKind, approvalId: string, outcome: ApprovalState = "cancelled",
    target?: string, sessionKey?: string | null, at?: number) {
    const p = byId.get(kind + ":" + approvalId);
    if (!p || (target && p.target !== target) || (sessionKey && p.sessionKey !== sessionKey)) return;
    const expired = (outcome === "denied" || outcome === "not-approved") && at !== undefined && at >= p.expiresAtMs;
    p.activity.finish(expired ? "expired" : outcome, at);
    p.slot.release();
  }
  function prepare(payload: ReplyPayload, request: Request) {
    const { approvalId, expiresAtMs } = request;
    const binding = request.kind + ":" + approvalId;
    if (!payload.text || !Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) return payload;
    const deadline = "Deadline: <t:" + Math.ceil(expiresAtMs / 1000) + ":R>";
    const timed = request.kind === "system-agent" ? [
      "🛠️ **OpenClaw change requires approval**",
      (request.agentId ? "🤖 " + request.agentId + " · " : "") + "⏳ " + deadline,
      "", payload.text,
    ].join("\n") : payload.text + "\n\n⌛ " + deadline;
    // Only the native system renderer relies on us to supply the deadline.
    const fallback = () => request.kind === "system-agent"
      ? copyReplyPayloadMetadata(payload, { ...payload, text: timed }) : payload;
    if (!current() || byId.get(binding)?.slot.active()) return fallback();
    const hint = !interactive ? "" : request.kind === "system-agent"
      ? systemReactionHint(request) : buildApprovalReactionHint(request);
    const key = randomUUID();
    const slot = engine.reserve({
      kind: "approval", expiresAtMs, current,
      onRelease() {
        pending.delete(key);
        const prompt = byId.get(binding);
        if (prompt && prompt.slot === slot) {
          prompt.activity.finish(Date.now() >= expiresAtMs ? "expired" : undefined);
          byId.delete(binding);
        }
      },
    });
    if (!slot) return fallback();
    const text = timed + (hint ? "\n" + hint : "");
    const prompt = { ...request, slot, text, activity: activity.track(request, () => {
      if (byId.get(binding)?.slot === slot) clear(request.kind, approvalId, "expired");
    }) };
    byId.set(binding, prompt);
    pending.set(key, prompt);
    return copyReplyPayloadMetadata(payload, { ...payload, text, channelData: { ...payload.channelData, [marker]: key } });
  }
  function claim(payload: ReplyPayload, target: string, guildId: string | undefined) {
    const key = payload.channelData?.[marker];
    if (typeof key !== "string") return;
    const p = pending.get(key);
    if (!p || !p.slot.active() || p.text !== payload.text || p.target !== target ||
        p.direct !== (guildId === undefined) || !current()) return;
    pending.delete(key);
    let retryable = true;
    return {
      failed() {
        // Only the host may retry. Never reuse a marker after partial delivery.
        if (!retryable) return;
        retryable = false;
        if (p.slot.active() && current()) pending.set(key, p);
      },
      receipt(id: string) {
        retryable = false;
        delete p.text;
        if (isId(id)) p.activity.receipt(id);
      },
      async bind(messageId: string) {
        if (!interactive || !isId(messageId) || !p.slot.active() || !current()) return;
        await p.slot.bind({
          messageId, guildId, channelId: target,
          emojis: listApprovalReactionBindings(p).map(choice => choice.emoji),
          handle: event => decide(p, event),
        });
      },
    };
  }
  async function delivered(payload: ReplyPayload, target: string, guildId: string | undefined, messageId: string) {
    if (!isId(messageId)) return;
    const prompt = claim(payload, target, guildId);
    prompt?.receipt(messageId);
    await prompt?.bind(messageId);
  }
  async function decide(p: Prompt, event: FluxerReaction) {
    if (!current() || p.submitted || p.resolving || !isId(event.userId)) return;
    const choice = resolveApprovalReactionDecision({ reactionKey: event.emoji, allowedDecisions: p.allowedDecisions });
    if (!choice) return;
    const cfg = getRuntimeConfigSnapshot() ?? ctx.cfg;
    const actor = await prepareApprovalActor(ctx, cfg, transport, event,
      p.sessionKey, "/approve " + p.approvalId + " " + choice.decision);
    if (!actor || p.submitted || p.resolving || !p.slot.active() || !current()) return;
    actor.assertAuthorizedCurrent();
    // Admission may yield, so claim only after authorization. Core serializes
    // this with text /approve and checks the pending request and origin again.
    p.resolving = true;
    try {
      const result = await resolveApprovalOverGateway({
        cfg, approvalKind: p.kind, approvalId: p.approvalId, decision: choice.decision,
        channel, accountId: ctx.account.accountId, senderId: actor.sender.id, conversationId: targetPrefix + p.target,
      });
      const outcome = gatewayOutcome(result, choice.decision);
      if (outcome) {
        p.activity.finish(outcome);
        p.slot.release();
      } else {
        // Older hosts can acknowledge submission without an outcome. Leave
        // cleanup to the resolved renderer or deadline, but reject repeats.
        p.submitted = true;
      }
    } finally { p.resolving = false; }
  }
  return { prepare, delivered, claim, clear, watch: activity.watch, interactive };
}
