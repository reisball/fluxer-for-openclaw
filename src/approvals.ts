import type { ReplyPayload } from "openclaw/plugin-sdk/reply-payload";
import { systemApprovals, type ApprovalSend } from "./system-approvals.ts";
import { buildApprovalResolvedReplyPayload, buildPluginApprovalPendingReplyPayload, formatApprovalDecisionLabel } from "openclaw/plugin-sdk/approval-runtime";
import type { ChannelPlugin } from "openclaw/plugin-sdk/channel-core";
import { markImplicitSameChatApprovalAuthorization } from "openclaw/plugin-sdk/approval-auth-runtime";
import {
  getExecApprovalReplyMetadata, buildExecApprovalPendingReplyPayload, resolveExecApprovalCommandDisplay, resolveExecApprovalRequestAllowedDecisions,
} from "openclaw/plugin-sdk/approval-reply-runtime";
import { accountCommandScope, isId, normalizeTarget, resolveChannelAccount } from "./channel.ts";
import type { createDmReplyAuthority } from "./dm-reply-authority.ts";
import { channel, targetPrefix } from "./identity.ts";

import { approvalOutcome } from "./approval-activity.ts";
import type { createApprovalReactions } from "./approval-reactions.ts";

type Capability = NonNullable<ChannelPlugin["approvalCapability"]>;
type DmReplies = ReturnType<typeof createDmReplyAuthority>;

export function matchesOrigin(origin: {
  turnSourceChannel?: string | null; turnSourceAccountId?: string | null;
  turnSourceTo?: string | null; turnSourceThreadId?: string | number | null;
}, accountId: string, target: string) {
  return origin.turnSourceChannel === channel && origin.turnSourceAccountId === accountId &&
    origin.turnSourceThreadId == null && normalizeTarget(origin.turnSourceTo) === target;
}

export type ApprovalRun = {
  reactions?: ReturnType<typeof createApprovalReactions>;
  communityTurns: ReadonlyMap<string, { senderIsBot: boolean; sessionKey: string }>;
};

export function fluxerApprovals(dmReplies: (id: string) => DmReplies | undefined,
  lookup?: (id: string) => ApprovalRun | undefined, send?: ApprovalSend): Capability {
  const system = send && lookup ? systemApprovals(dmReplies, lookup, send) : undefined;
  return {
    ...system,
    // Core asks once at command admission and again with the actual pending
    // request at resolution. Older hosts lack the conversation binding.
    async authorizeActorActionAsync({ cfg, accountId, senderId, conversationId, request }) {
      const target = normalizeTarget(conversationId);
      const denied = { authorized: false, reason: "This approval cannot be decided here. Review it in OpenClaw." };
      if (!accountId || !senderId || !isId(target) || cfg.commands?.text === false ||
          (request && !matchesOrigin(request.request, accountId, target))) return denied;
      const account = resolveChannelAccount(cfg, accountId);
      const scope = accountCommandScope(cfg, account);
      if (!account.enabled || !scope || (scope === "qualified"
        ? !senderId.startsWith(accountId + ":") || !isId(senderId.slice(accountId.length + 1))
        : !isId(senderId))) return denied;
      const { resolveCommandAuthorizationAsync } = await import("openclaw/plugin-sdk/command-auth-native");
      const address = targetPrefix + target;
      const auth = await resolveCommandAuthorizationAsync({
        cfg, commandAuthorized: false,
        ctx: {
          Provider: channel, Surface: channel, OriginatingChannel: channel, AccountId: accountId,
          From: address, To: address, SenderId: senderId, CommandBody: "/approve",
        },
      });
      if (auth.providerId !== channel || !auth.isAuthorizedSender || !auth.senderIsOwner) return denied;
      return markImplicitSameChatApprovalAuthorization({ authorized: true });
    },
    render: { exec: {
      buildResolvedPayload({ resolved, target }) {
        const to = normalizeTarget(target.to);
        const id = target.accountId;
        if (target.channel !== channel || target.source !== "session" || !id || !isId(to) || target.threadId != null ||
            (resolved.request && !matchesOrigin(resolved.request, id, to))) return null;
        lookup?.(id)?.reactions?.clear("exec", resolved.id, approvalOutcome(resolved.decision,
          "terminalStatus" in resolved ? String(resolved.terminalStatus) : undefined), to, resolved.request?.sessionKey, resolved.ts);
        const label = formatApprovalDecisionLabel(resolved.decision);
        return dmReplies(id)?.prepareApprovalResult(resolved.id, to, resolved.request?.sessionKey,
          buildApprovalResolvedReplyPayload({
            approvalId: resolved.id, approvalSlug: resolved.id.slice(0, 8),
            text: "Exec approval: " + label + ". ID: " + resolved.id,
          })) ?? null;
      },
      buildPendingPayload({ request, target, nowMs }) {
        const to = normalizeTarget(target.to);
        const id = target.accountId;
        if (target.channel !== channel || target.source !== "session" || !id || !isId(to) || target.threadId != null) return null;
        const replies = dmReplies(id);
        const origin = request.request;
        const { host, sessionKey } = origin;
        if (!replies || !sessionKey || !matchesOrigin(origin, id, to) ||
            (host !== "gateway" && host !== "node" && host !== "sandbox")) return null;
        const run = lookup?.(id);
        const turn = run?.communityTurns.get(to);
        const community = turn && !turn.senderIsBot && turn.sessionKey === sessionKey;
        const render = () => {
          // The SDK helper applies ask/unavailableDecisions. A request can
          // further narrow those choices with an explicit allowed list.
          const allowedDecisions = resolveExecApprovalRequestAllowedDecisions(origin)
            .filter(decision => !origin.allowedDecisions || origin.allowedDecisions.includes(decision));
          const payload = buildExecApprovalPendingReplyPayload({
            approvalId: request.id, approvalSlug: request.id.slice(0, 8), approvalCommandId: request.id,
            command: resolveExecApprovalCommandDisplay(origin).commandText,
            allowedDecisions,
            host, cwd: origin.cwd ?? undefined, nodeId: origin.nodeId ?? undefined, scope: origin.scope,
            warningText: [origin.warningText, ...origin.commandAnalysis?.warningLines ?? []].filter(Boolean).join("\n"),
            agentId: origin.agentId, sessionKey, expiresAtMs: request.expiresAtMs, nowMs,
          });
          // The SDK text already includes the commands for each offered decision.
          const plain = { ...payload, presentation: undefined };
          return run?.reactions?.prepare(plain, {
            kind: "exec", approvalId: request.id, target: to, sessionKey, direct: !community,
            allowedDecisions, createdAtMs: request.createdAtMs, expiresAtMs: request.expiresAtMs,
          }) ?? plain;
        };
        return community ? render() : replies.prepareApproval(request.id, to, sessionKey, request.expiresAtMs, render);
      },
    }, plugin: {
      buildPendingPayload({ request, target, nowMs }) {
        const to = normalizeTarget(target.to);
        const id = target.accountId;
        const { sessionKey } = request.request;
        if (target.channel !== channel || target.source !== "session" || !id || !isId(to) ||
            target.threadId != null || !sessionKey || !matchesOrigin(request.request, id, to)) return null;
        const run = lookup?.(id);
        const turn = run?.communityTurns.get(to);
        const community = turn && !turn.senderIsBot && turn.sessionKey === sessionKey;
        const render = (): ReplyPayload => {
          const payload = buildPluginApprovalPendingReplyPayload({ request, nowMs });
          const plain = { ...payload, presentation: undefined };
          const allowedDecisions = getExecApprovalReplyMetadata(payload)?.allowedDecisions;
          if (!allowedDecisions?.length) return plain;
          return run?.reactions?.prepare(plain, {
            kind: "plugin", approvalId: request.id, target: to, sessionKey, direct: !community,
            allowedDecisions, createdAtMs: request.createdAtMs, expiresAtMs: request.expiresAtMs,
          }) ?? plain;
        };
        return community ? render() : dmReplies(id)?.prepareApproval("plugin:" + request.id, to,
          sessionKey, request.expiresAtMs, render) ?? null;
      },
      buildResolvedPayload({ resolved, target }) {
        const to = normalizeTarget(target.to);
        const id = target.accountId;
        if (target.channel !== channel || target.source !== "session" || !id || !isId(to) || target.threadId != null ||
            (resolved.request && !matchesOrigin(resolved.request, id, to))) return null;
        lookup?.(id)?.reactions?.clear("plugin", resolved.id, approvalOutcome(resolved.decision,
          "terminalStatus" in resolved ? String(resolved.terminalStatus) : undefined), to, resolved.request?.sessionKey, resolved.ts);
        return dmReplies(id)?.prepareApprovalResult("plugin:" + resolved.id, to, resolved.request?.sessionKey,
          buildApprovalResolvedReplyPayload({
            approvalId: resolved.id, approvalSlug: resolved.id.slice(0, 8),
            text: "Plugin approval: " + formatApprovalDecisionLabel(resolved.decision) + ". ID: " + resolved.id,
          })) ?? null;
      },
    } },
  };
}
