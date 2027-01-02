import { buildAgentSessionKey, parseAgentSessionKey } from "openclaw/plugin-sdk/routing";
import { randomBytes } from "node:crypto";
import { getRuntimeConfigSnapshot } from "openclaw/plugin-sdk/runtime-config-snapshot";
import { copyReplyPayloadMetadata, isReplyPayloadTerminalContent } from "openclaw/plugin-sdk/reply-payload";
import type { ChannelMessageActionAdapter } from "openclaw/plugin-sdk/channel-contract";
import type { ReplyPayload } from "openclaw/plugin-sdk/reply-payload";
import type { resolveStableChannelMessageIngress } from "openclaw/plugin-sdk/channel-ingress-runtime";
import { PlatformMessageNotDispatchedError } from "openclaw/plugin-sdk/error-runtime";
import { accountCommandScope, boundDirectRoute, configurationError, isId, normalizeTarget, readFluxerCommandSession, resolveChannelAccount, type Account, type AdmittedFluxerTurn as Turn } from "./channel.ts";
import { channel } from "./identity.ts";

import type { establishedDms } from "./established-dms.ts";

type ResolveIngress = typeof resolveStableChannelMessageIngress;
export type PrepareSend = NonNullable<ChannelMessageActionAdapter["prepareSendPayload"]>;
type Config = Parameters<typeof boundDirectRoute>[0];
type Proof = Pick<Turn, "target" | "senderId" | "agentId" | "sessionKey"> & {
  turn?: Turn;
  runId?: string;
  final?: true;
  queuedAnchor?: string;
  sourceOnly?: true;
  linkAll?: boolean;
  pendingApprovalId?: string;
  approvalExpiresAt?: number;
  approvalDeadline?: number;
  requesterId?: string;
  replyToId?: string;
  expiresAt: number;
};
export const systemExpiryNotice = "⏱️ OpenClaw change expired. Check OpenClaw before retrying.";
const proofKey = "fluxerCurrentDmReply";
const proofLifetimeMs = 15 * 60_000;
const maxProofs = 256;
const dmReplyDeniedMessage = "Fluxer DM send requires an authorized reply to the current direct conversation";
export const dmSendDenied = () => new PlatformMessageNotDispatchedError(dmReplyDeniedMessage, { retryable: false, cause: undefined });

// A reserved marker is a DM intent, even if its value is unusable.
export function assertNoDmReplyMarker(payload?: ReplyPayload) {
  if (payload?.channelData && Object.hasOwn(payload.channelData, proofKey)) throw dmSendDenied();
}

// Account-run-local authority. The opaque capability survives host payload clones
// and local outbound queue serialization, but has no authority after a restart.
export function createDmReplyAuthority(account: Account, signal: AbortSignal, resolveIngress: ResolveIngress | undefined,
  established: ReturnType<typeof establishedDms>, onStoreFailure: () => void) {
  const active = new Map<string, Turn>();
  const proofs = new Map<string, Proof>();
  // The host applies implicit links *after* the final producer hook. Carry
  // source identity through that hook, never a caller-supplied reply ID.
  function prepareQueued(source: Pick<Turn, "target" | "senderId" | "sessionKey" | "anchor" | "agentId"> & { linkAll: boolean }, payload: ReplyPayload) {
    if (signal.aborted || payload.replyToId || !isReplyPayloadTerminalContent(payload) || !isId(source.anchor) ||
        (payload.channelData && Object.hasOwn(payload.channelData, proofKey))) return payload;
    const { anchor, ...binding } = source;
    return attachProof(payload, { ...binding, sourceOnly: true, queuedAnchor: anchor });
  }

  // The channel opens this scope only when handing an admitted wire DM to Core.
  function beginTurn(turn: Turn) {
    if (signal.aborted || !resolveIngress) return;
    active.set(turn.anchor, turn);
    if (!turn.senderIsBot) {
      try { established.remember(turn.target, turn.senderId); } catch { onStoreFailure(); }
    }
    return () => {
      if (active.get(turn.anchor) === turn) active.delete(turn.anchor);
    };
  }

  const activeFor = (target: string, anchor?: string | number) => {
    const exact = typeof anchor === "string" ? active.get(anchor) : undefined;
    return exact?.target === target ? exact : [...active.values()].find(turn => turn.target === target);
  };
  const prepareSendPayload: PrepareSend = async ({ ctx, to, payload, replyToId, threadId }) => {
    const target = normalizeTarget(to);
    if (!target) return;
    const ongoing = activeFor(target);
    const senderId = ongoing?.senderId ?? established.participant(target);
    if (!senderId) return;
    if (signal.aborted || !resolveIngress || ctx.channel !== channel || ctx.accountId !== account.accountId ||
        threadId != null) throw dmSendDenied();
    // Bind to the snapshot used to plan the transcript. The send path
    // independently re-resolves this route against the current snapshot.
    const cfg = ctx.cfg;
    const current = resolveChannelAccount(cfg, account.accountId);
    const route = await boundDirectRoute(cfg, current, senderId, ctx.agentId ?? undefined);
    if (!route || (ctx.agentId != null && ctx.agentId !== route.agentId)) throw dmSendDenied();

    const source = ctx.toolContext;
    const anchor = source?.currentMessageId;
    const turn = isId(anchor) ? active.get(anchor) : undefined;
    // The host sets deliveryRetryOwner for message-tool calls, even when no
    // threading context is available. Neither model params nor an adapter's
    // destination session identify the originating conversation.
    if (source || ctx.deliveryRetryOwner || ctx.sessionKey != null || ctx.sessionId != null ||
        ctx.requesterAccountId != null || ctx.requesterSenderId != null) {
      const scope = accountCommandScope(cfg, current);
      // A subagent return may lack the inbound turn's chat type and requester
      // account. Never override a conflicting origin, even on a verified resume.
      const resumed = ctx.requesterSenderId == null && anchor == null;
      if (!scope || !source || source.currentChannelProvider !== channel ||
          ((!resumed || source.currentChatType != null) && source.currentChatType !== "direct") ||
          ((!resumed || ctx.requesterAccountId != null) && ctx.requesterAccountId !== account.accountId) ||
          normalizeTarget(source.currentChannelId) !== target ||
          (source.currentMessagingTarget != null && normalizeTarget(source.currentMessagingTarget) !== target) ||
          ctx.sessionKey !== route.sessionKey || ctx.agentId !== route.agentId ||
          (ongoing && !turn) || (turn && (turn.target !== target || turn.agentId !== route.agentId ||
            turn.sessionKey !== route.sessionKey || turn.requesterId !== ctx.requesterSenderId)) ||
          (replyToId != null && (!isId(anchor) || replyToId !== anchor))) throw dmSendDenied();
      // A resumed turn has no new inbound sender or message. The tool's policy
      // key alone can also belong to a different run. Ask OpenClaw which
      // session owns this DM before using the existing deferred reply path.
      if (resumed) {
        if (!ctx.sessionId || (await readFluxerCommandSession(ctx, route))?.sessionId !== ctx.sessionId) throw dmSendDenied();
        const prepared = await prepareFinal(cfg, target, route.sessionKey, payload);
        if (!prepared) throw dmSendDenied();
        return prepared;
      }
      if (ctx.requesterSenderId !== (scope === "qualified" ? account.accountId + ":" + senderId : senderId)) throw dmSendDenied();
    } else if (ongoing) throw dmSendDenied();

    return attachProof(payload, { turn, target, senderId, agentId: route.agentId, sessionKey: route.sessionKey,
      requesterId: ctx.requesterSenderId ?? undefined, replyToId: replyToId ?? undefined });
  };

  // Keep the request binding until the host deadline, not the authority to
  // send the prompt. A result still needs its own fresh delivery proof.
  function pending(proof: Proof, now: number) {
    return proof.pendingApprovalId && proof.approvalExpiresAt != null && proof.approvalDeadline != null &&
      now < proof.approvalDeadline && Date.now() < proof.approvalExpiresAt;
  }

  function attachProof(payload: ReplyPayload, proof: Omit<Proof, "expiresAt">) {
    const now = performance.now();
    for (const [key, proof] of proofs) if (now >= proof.expiresAt && !pending(proof, now)) proofs.delete(key);
    if (proofs.size >= maxProofs) proofs.delete(proofs.keys().next().value!);
    const key = randomBytes(32).toString("base64url");
    proofs.set(key, { ...proof, expiresAt: now + proofLifetimeMs });
    return copyReplyPayloadMetadata(payload, { ...payload, channelData: { ...payload.channelData, [proofKey]: key } });
  }

  // Only the SDK approval renderer can bind a forwarded session prompt to
  // the admitted turn. An arbitrary outbound payload cannot claim this grant.
  function prepareApproval(id: string, target: string, sessionKey: string, expiresAt: number, render: () => ReplyPayload) {
    const turn = activeFor(target);
    if (!turn || turn.senderIsBot || turn.sessionKey !== sessionKey || signal.aborted ||
        !Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
    return attachProof(render(), { turn, target, sessionKey, agentId: turn.agentId,
      senderId: turn.senderId, requesterId: turn.requesterId, pendingApprovalId: id, approvalExpiresAt: expiresAt,
      approvalDeadline: performance.now() + (expiresAt - Date.now()) });
  }

  // The host can settle after the originating turn ends. Only a previously
  // rendered session prompt can grant a single result, never a bare DM target.
  // Rendering binds the request, not a delivery receipt: the decision may
  // have been made elsewhere and still needs its own outbound admission.
  function prepareApprovalResult(id: string, target: string, sessionKey: string | null | undefined, payload: ReplyPayload) {
    if (!id || signal.aborted) return null;
    for (const proof of proofs.values()) {
      if (proof.pendingApprovalId !== id || proof.target !== target) continue;
      const turn = proof.turn;
      if (!turn || (sessionKey != null && turn.sessionKey !== sessionKey) ||
          !pending(proof, performance.now())) return null;
      const result = resultForTurn(turn, payload);
      if (result) delete proof.pendingApprovalId;
      return result;
    }
    return null;
  }

  function resultForTurn(turn: Turn, payload: ReplyPayload) {
    const { target } = turn;
    const current = activeFor(target);
    // A regular follow-up can already be active by the time the host
    // forwards the decision. Bind only to the same admitted human and route.
    if (current ? current.senderIsBot || current.senderId !== turn.senderId ||
        current.requesterId !== turn.requesterId || current.agentId !== turn.agentId ||
        current.sessionKey !== turn.sessionKey : established.participant(target) !== turn.senderId) return null;
    return attachProof(payload, { turn: current, target, senderId: turn.senderId,
      requesterId: turn.requesterId, agentId: turn.agentId, sessionKey: turn.sessionKey });
  }

  // Native system approvals return the delivered entry on settlement. Keep
  // its single terminal callback separate from the prompt's send proof.
  // Expiry can report only a fixed notice; it never extends decision time.
  function prepareSystemApproval(target: string, sessionKey: string, expiresAt: number, render: () => ReplyPayload) {
    const turn = activeFor(target);
    if (!turn || turn.senderIsBot || turn.sessionKey !== sessionKey || signal.aborted ||
        !Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
    const deadline = performance.now() + (expiresAt - Date.now());
    const payload = attachProof(render(), { turn, target, sessionKey, agentId: turn.agentId,
      senderId: turn.senderId, requesterId: turn.requesterId, approvalExpiresAt: expiresAt });
    let settled = false;
    const settle = (resolution?: { text: string; ts: number; applicationResult?: boolean }) => {
      if (settled || signal.aborted) return null;
      settled = true;
      const elapsed = Math.max(Date.now() - expiresAt, performance.now() - deadline);
      if (elapsed >= proofLifetimeMs) return null;
      // Application results are stamped after the change, not at approval.
      // Only the native expiry callback can request the fixed notice; its
      // timer may fire just before this process observes the wall deadline.
      if (resolution) return Number.isFinite(resolution.ts) && (resolution.applicationResult || resolution.ts < expiresAt)
        ? resultForTurn(turn, { text: resolution.text }) : null;
      return resultForTurn(turn, { text: systemExpiryNotice });
    };
    return { payload, settle };
  }

  // The host hook knows the producing run; the outbound adapter does not.
  // Non-final replies are valid only during that exact human turn.
  function prepareRunReply(target: string, sessionKey: string, runId: string | undefined, senderId: unknown, payload: ReplyPayload) {
    if (!runId || signal.aborted || payload.replyToId || Object.hasOwn(payload.channelData ?? {}, proofKey)) return;
    for (const turn of active.values()) {
      if (turn.runId !== runId || turn.target !== target || turn.sessionKey !== sessionKey || turn.senderIsBot ||
          (senderId != null && senderId !== turn.requesterId)) continue;
      return attachProof(payload, { turn, target, sessionKey, runId, senderId: turn.senderId,
        agentId: turn.agentId, requesterId: turn.requesterId });
    }
  }

  // Core can route a follow-up final while its own run or a side question
  // is active. Only an exact final from the same human and route may overlap.
  function conflictsWithFinal(proof: Pick<Proof, "target" | "senderId" | "agentId" | "sessionKey">) {
    for (const turn of active.values()) {
      if (turn.target === proof.target && (turn.senderIsBot || turn.senderId !== proof.senderId ||
          turn.agentId !== proof.agentId || turn.sessionKey !== proof.sessionKey)) return true;
    }
    return false;
  }

  // A routed final carries its producing session and can also bind queued reply links.
  async function prepareFinal(cfg: Config, target: string, sessionKey: string, payload: ReplyPayload) {
    const senderId = established.participant(target);
    if (!resolveIngress || signal.aborted || !senderId || payload.replyToId) return;
    let queuedAnchor: string | undefined;
    let linkAll = false;
    if (payload.channelData && Object.hasOwn(payload.channelData, proofKey)) {
      const marker = payload.channelData[proofKey];
      if (typeof marker !== "string") return;
      const source = proofs.get(marker);
      if (!source?.sourceOnly || source.target !== target || source.sessionKey !== sessionKey ||
          source.senderId !== senderId || performance.now() >= source.expiresAt) return;
      proofs.delete(marker);
      queuedAnchor = source.queuedAnchor;
      linkAll = source.linkAll === true;
    }
    const current = resolveChannelAccount(cfg, account.accountId);
    const route = await boundDirectRoute(cfg, current, senderId);
    if (!route || route.sessionKey !== sessionKey) return;
    // Shared or identity-linked keys do not uniquely identify this account and person.
    if (!isExactFinalSession(cfg, senderId, route.agentId, sessionKey)) return;
    const binding = { target, senderId, agentId: route.agentId, sessionKey };
    if (conflictsWithFinal(binding)) return;
    return attachProof(payload, { final: true, ...binding, queuedAnchor, linkAll });
  }

  function isExactFinalSession(cfg: Config, senderId: string, agentId: string, sessionKey: string) {
    if (Object.keys(cfg.session?.identityLinks ?? {}).some(alias => alias.trim() === senderId)) return false;
    const rawPeer = { agentId, accountId: account.accountId, channel, peer: { kind: "direct" as const, id: senderId } };
    return sessionKey === buildAgentSessionKey({ ...rawPeer, dmScope: "per-account-channel-peer" });
  }

  function resolveSend(config: Config, target: string, replyToId: string | null | undefined, payload?: ReplyPayload, implicit = false,
    coreSession?: string) {
    const key = payload?.channelData?.[proofKey];
    if (!resolveIngress) return;
    const resolve = resolveIngress;
    const marked = !!payload?.channelData && Object.hasOwn(payload.channelData, proofKey);
    const proof = typeof key === "string" ? proofs.get(key) : undefined;
    if (marked && (!proof || proof.sourceOnly)) throw dmSendDenied();
    if (!proof) {
      // Core owns the send, including background batches without a final
      // hook. Match the destination, not a purported job ID or file path.
      const senderId = established.participant(target);
      if (!senderId && !activeFor(target)) return;
      const agentId = coreSession && parseAgentSessionKey(coreSession)?.agentId;
      if (!senderId || !agentId || !coreSession || replyToId != null) throw dmSendDenied();
      // Keep the existing turn-specific action checks while a DM is active.
      return {
        ...policyGuard(config, { target, senderId, agentId, sessionKey: coreSession, final: true }, () => {
          if (signal.aborted || activeFor(target)) throw dmSendDenied();
        }, resolve),
        prepareQuestion: undefined,
        continuationReplyToId: undefined,
      };
    }
    const { turn } = proof;
    const assertProof = () => {
      if (signal.aborted || proofs.get(key as string) !== proof || performance.now() >= proof.expiresAt ||
          target !== proof.target ||
          // With "first", only the first part carries the source reference.
          ((replyToId ?? undefined) !== proof.replyToId && !(implicit && replyToId && replyToId === proof.queuedAnchor)) ||
          (proof.approvalExpiresAt != null && Date.now() >= proof.approvalExpiresAt) ||
          (proof.runId && (coreSession !== proof.sessionKey || turn?.runId !== proof.runId)) ||
          (turn && (proof.runId || turn.senderIsBot || proof.approvalExpiresAt != null) && active.get(turn.anchor) !== turn) ||
          (!turn && (proof.final ? conflictsWithFinal(proof) : activeFor(target)))) throw dmSendDenied();
    };
    return {
      ...policyGuard(config, proof, assertProof, resolve),
      prepareQuestion: proof.runId ? turn?.prepareQuestion : undefined,
      continuationReplyToId: proof.linkAll && replyToId ? () => proof.queuedAnchor : undefined,
    };
  }

  // A read needs an active human turn, never an established contact or send grant.
  function searchGuard(config: Config, target: string, anchor: string, requesterId: string, agentId: string) {
    const turn = active.get(anchor);
    if (!resolveIngress || !turn || turn.senderIsBot || turn.target !== target || turn.agentId !== agentId ||
        turn.requesterId !== requesterId) return;
    return policyGuard(config, { ...turn, turn }, () => {
      if (signal.aborted || active.get(anchor) !== turn) throw dmSendDenied();
    }, resolveIngress);
  }

  function policyGuard(config: Config, proof: Omit<Proof, "expiresAt">, assertProof: () => void, resolve: ResolveIngress) {
    const { turn, senderId, target } = proof;
    assertProof();
    const readConfig = () => getRuntimeConfigSnapshot() ?? config;
    let checked: Config | undefined;
    function assertCurrent() {
      assertProof();
      if (!checked || checked !== readConfig()) throw dmSendDenied();
    }
    return {
      senderId, established: !turn, assertCurrent,
      async checkPolicy() {
        checked = undefined;
        assertProof();
        if (!turn && established.participant(target) !== senderId) throw dmSendDenied();
        const cfg = readConfig();
        const current = resolveChannelAccount(cfg, account.accountId);
        if (!current.enabled || configurationError(current) || current.dmPolicy === "disabled" ||
            (turn?.senderIsBot && !current.botAllowFrom.includes(senderId)) ||
            current.origin !== account.origin || current.token !== account.token) throw dmSendDenied();
        if (proof.final && !isExactFinalSession(cfg, senderId, proof.agentId, proof.sessionKey)) throw dmSendDenied();
        if (proof.requesterId != null) {
          const scope = accountCommandScope(cfg, current);
          if (!scope || proof.requesterId !== (scope === "qualified" ? account.accountId + ":" + senderId : senderId)) throw dmSendDenied();
        }
        const route = await boundDirectRoute(cfg, current, senderId, proof.agentId);
        if (!route || route.agentId !== proof.agentId || route.sessionKey !== proof.sessionKey) throw dmSendDenied();
        const result = await resolve({
          cfg, channelId: channel, accountId: account.accountId,
          dmPolicy: current.dmPolicy, allowFrom: current.allowFrom, useDefaultPairingStore: true,
          subject: { stableId: senderId },
          conversation: { kind: "direct", id: target },
          contextBinding: turn ? {
            agentId: turn.agentId, sessionKey: turn.sessionKey, messageId: turn.anchor,
            nativeChannelId: target, inboundEventKind: "user_request",
          } : undefined,
        });
        if (result.ingress.admission !== "dispatch") throw dmSendDenied();
        checked = cfg;
        assertCurrent();
      },
    };
  }
  function hasApprovalTurn(target: string, sessionKey: string) {
    const turn = activeFor(target);
    return !!turn && !turn.senderIsBot && turn.sessionKey === sessionKey && !signal.aborted;
  }
  return { beginTurn, activeFor, searchGuard, hasApprovalTurn, participant: (target: string) => activeFor(target)?.senderId ?? established.participant(target),
    prepareQueued, prepareRunReply, prepareFinal, prepareSystemApproval, prepareApproval, prepareApprovalResult, prepareSendPayload, resolveSend };
}
