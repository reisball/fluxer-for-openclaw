import { randomBytes } from "node:crypto";
import { getRuntimeConfigSnapshot } from "openclaw/plugin-sdk/runtime-config-snapshot";
import { copyReplyPayloadMetadata } from "openclaw/plugin-sdk/reply-payload";
import type { ChannelMessageActionAdapter } from "openclaw/plugin-sdk/channel-contract";
import type { ReplyPayload } from "openclaw/plugin-sdk/reply-payload";
import type { resolveStableChannelMessageIngress } from "openclaw/plugin-sdk/channel-ingress-runtime";
import { configurationError, isId, normalizeTarget, resolveChannelAccount, type Account } from "./channel.ts";
import { channel } from "./identity.ts";

import type { establishedDms } from "./established-dms.ts";

type ResolveIngress = typeof resolveStableChannelMessageIngress;
export type PrepareSend = NonNullable<ChannelMessageActionAdapter["prepareSendPayload"]>;
type Config = Parameters<ResolveIngress>[0]["cfg"];
type Turn = {
  target: string;
  anchor: string;
  senderId: string;
  requesterId: string;
  agentId: string;
  sessionKey: string;
};
type Proof = { turn: Turn; replyToId?: string; expiresAt: number };
const proofKey = "fluxerCurrentDmReply";
const proofLifetimeMs = 15 * 60_000;
const maxProofs = 256;
export const dmReplyDeniedMessage = "Fluxer DM send requires an authorized reply to the current direct conversation";
const denied = () => new Error(dmReplyDeniedMessage);

// A reserved marker is a DM intent, even if its value is unusable.
export function assertNoDmReplyMarker(payload?: ReplyPayload) {
  if (payload?.channelData && Object.hasOwn(payload.channelData, proofKey)) throw denied();
}

// Account-run-local authority. The opaque capability survives host payload clones
// and local outbound queue serialization, but has no authority after a restart.
export function createDmReplyAuthority(account: Account, signal: AbortSignal, resolveIngress: ResolveIngress | undefined,
  established: ReturnType<typeof establishedDms>, onStoreFailure: () => void) {
  const active = new Map<string, Turn>();
  const proofs = new Map<string, Proof>();

  // The channel opens this scope only when handing an admitted wire DM to Core.
  function beginTurn(turn: Turn) {
    if (signal.aborted || !resolveIngress) return;
    active.set(turn.anchor, turn);
    try { established.remember(turn.target, turn.senderId); } catch { onStoreFailure(); }
    return () => {
      if (active.get(turn.anchor) === turn) active.delete(turn.anchor);
    };
  }

  const prepareSendPayload: PrepareSend = ({ ctx, to, payload, replyToId, threadId }) => {
    const source = ctx.toolContext;
    const anchor = source?.currentMessageId;
    if (signal.aborted || ctx.channel !== channel || ctx.accountId !== account.accountId ||
        ctx.requesterAccountId !== account.accountId || source?.currentChannelProvider !== channel ||
        source.currentChatType !== "direct" || !isId(anchor)) return;
    const turn = active.get(anchor);
    if (!turn && normalizeTarget(source.currentChannelId) === normalizeTarget(to) &&
        established.participant(normalizeTarget(to) ?? "")) throw denied();
    if (!turn || !resolveIngress || ctx.requesterSenderId !== turn.requesterId ||
        ctx.agentId !== turn.agentId || ctx.sessionKey !== turn.sessionKey ||
        normalizeTarget(to) !== turn.target || normalizeTarget(source.currentChannelId) !== turn.target ||
        (source.currentMessagingTarget != null && normalizeTarget(source.currentMessagingTarget) !== turn.target) ||
        (replyToId != null && replyToId !== turn.anchor) || threadId != null) return;
    const now = performance.now();
    for (const [key, proof] of proofs) if (now >= proof.expiresAt) proofs.delete(key);
    if (proofs.size >= maxProofs) proofs.delete(proofs.keys().next().value!);
    const key = randomBytes(32).toString("base64url");
    proofs.set(key, { turn, replyToId: replyToId ?? undefined, expiresAt: now + proofLifetimeMs });
    return copyReplyPayloadMetadata(payload, { ...payload, channelData: { ...payload.channelData, [proofKey]: key } });
  };

  function resolveSend(config: Config, target: string, replyToId: string | null | undefined, payload?: ReplyPayload) {
    const key = payload?.channelData?.[proofKey];
    if (!resolveIngress) return;
    const resolve = resolveIngress;
    const marked = !!payload?.channelData && Object.hasOwn(payload.channelData, proofKey);
    const proof = typeof key === "string" ? proofs.get(key) : undefined;
    if (marked && !proof) throw denied();
    // Do not downgrade an active DM's rejected reply intent to a later send.
    const activeTarget = () => [...active.values()].some(turn => turn.target === target);
    if (!proof && activeTarget()) throw denied();
    const turn = proof?.turn;
    const senderId = turn?.senderId ?? established.participant(target);
    if (!senderId) return;
    function assertProof() {
      if (signal.aborted || (proof && (proofs.get(key as string) !== proof || performance.now() >= proof.expiresAt ||
          target !== proof.turn.target || (replyToId ?? undefined) !== proof.replyToId)) ||
          (!proof && activeTarget())) throw denied();
    }
    assertProof();
    const readConfig = () => getRuntimeConfigSnapshot() ?? config;
    let checked: Config | undefined;
    function assertCurrent() {
      assertProof();
      if (!checked || checked !== readConfig()) throw denied();
    }
    return {
      senderId, established: !proof, assertCurrent,
      async checkPolicy() {
        checked = undefined;
        assertProof();
        if (!proof && established.participant(target) !== senderId) throw denied();
        const cfg = readConfig();
        const current = resolveChannelAccount(cfg, account.accountId);
        if (!current.enabled || configurationError(current) || current.dmPolicy === "disabled" ||
            current.origin !== account.origin || current.token !== account.token) throw denied();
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
        if (result.ingress.admission !== "dispatch") throw denied();
        checked = cfg;
        assertCurrent();
      },
    };
  }
  // Transcript routing is advisory, never authorization to send.
  function findActiveConversation(target: string, agentId: string) {
    if (signal.aborted) return;
    return [...active.values()].find(turn => turn.target === target && turn.agentId === agentId);
  }
  return { beginTurn, participant: established.participant, findActiveConversation, prepareSendPayload, resolveSend };
}
