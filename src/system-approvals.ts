import type { ChannelPlugin } from "openclaw/plugin-sdk/channel-core";
import type { ReplyPayload } from "openclaw/plugin-sdk/reply-payload";
import { isId, normalizeTarget } from "./channel.ts";
import { matchesOrigin, type ApprovalRun } from "./approvals.ts";
import { type createDmReplyAuthority, systemExpiryNotice } from "./dm-reply-authority.ts";
import { approvalOutcome, type ApprovalState } from "./approval-activity.ts";
import { channel } from "./identity.ts";

type Capability = NonNullable<ChannelPlugin["approvalCapability"]>;
type Runtime = NonNullable<Capability["nativeRuntimeAsync"]>;
type Context = Parameters<Runtime["availability"]["shouldHandle"]>[0];
type Resolution = { outcome: ApprovalState; text: string; ts: number; applicationResult: boolean };
type Entry = { accountId: string; to: string; sessionKey: string; id: string; direct: boolean;
  settle?: (resolution?: Resolution) => ReplyPayload | null; closed?: boolean;
};
export type ApprovalSend = (input: Pick<Context, "cfg"> & {
  accountId: string; to: string; payload: ReplyPayload;
}) => Promise<void>;

// The SDK's operation summary belongs only in the pending prompt.
function resultText(outcome: ApprovalState, applicationStatus?: string) {
  if (outcome === "denied") return "❌ OpenClaw change denied.";
  if (outcome === "expired") return systemExpiryNotice;
  if (outcome !== "approved") return "⚠️ OpenClaw change cancelled. Retry if needed.";
  if (applicationStatus === "applied") return "✅ OpenClaw change approved and applied.";
  if (applicationStatus === "not-applied") {
    return "⚠️ OpenClaw change approved, but completion could not be confirmed. Check settings before retrying.";
  }
  return "⏳ OpenClaw change approved. Applying…";
}

// Unlike exec and plugin forwarding, Core does not call a channel renderer
// for system changes. Claim only the live origin through its native adapter.
export function systemApprovals(
  dmReplies: (id: string) => ReturnType<typeof createDmReplyAuthority> | undefined,
  lookup: (id: string) => ApprovalRun | undefined,
  send: ApprovalSend,
): Capability {
  function origin({ approvalKind, accountId, request }: Pick<Context, "approvalKind" | "accountId" | "request">) {
    const source = request.request;
    const to = normalizeTarget(source.turnSourceTo);
    if (approvalKind !== "system-agent" || !accountId || !isId(to) || !source.sessionKey ||
        !matchesOrigin(source, accountId, to) || !("proposalHash" in source)) return;
    const run = lookup(accountId);
    if (!run?.reactions?.interactive) return;
    const turn = run.communityTurns.get(to);
    if (turn && (turn.senderIsBot || turn.sessionKey !== source.sessionKey)) return;
    if (!turn && !dmReplies(accountId)?.hasApprovalTurn(to, source.sessionKey)) return;
    return { accountId, to, sessionKey: source.sessionKey, id: request.id, direct: !turn };
  }
  async function finish(cfg: Context["cfg"], entry: Entry, resolution?: Resolution) {
    if (entry.closed) return { kind: "leave" as const };
    entry.closed = true;
    const { accountId, to, id, direct } = entry;
    lookup(accountId)?.reactions?.clear("system-agent", id, resolution?.outcome ?? "expired", to, entry.sessionKey, resolution?.ts);
    const payload = direct ? entry.settle?.(resolution) : { text: resolution?.text ?? systemExpiryNotice };
    if (payload) await send({ cfg, accountId, to, payload });
    return { kind: "leave" as const };
  }
  return {
    delivery: {
      shouldSuppressForwardingFallback({ approvalKind, target, request }) {
        const match = origin({ approvalKind, accountId: target.accountId, request });
        return !!match && target.source === "session" && target.channel === channel &&
          target.threadId == null && normalizeTarget(target.to) === match.to;
      },
    },
    nativeAsync: {
      async describeDeliveryCapabilities(ctx) {
        return { enabled: !!origin(ctx), preferredSurface: "origin", supportsOriginSurface: true, supportsApproverDmSurface: false };
      },
      resolveOriginTarget(ctx) {
        const entry = origin(ctx);
        return entry ? { to: entry.to } : null;
      },
    },
    nativeRuntimeAsync: {
      eventKinds: ["system-agent"],
      availability: {
        isConfigured: ({ accountId }) => !!accountId && !!lookup(accountId)?.reactions?.interactive,
        shouldHandle: ctx => !!origin(ctx),
      },
      presentation: {
        buildPendingPayload({ request }) {
          const source = request.request;
          if (!("proposalHash" in source)) return null;
          const choices = source.allowedDecisions.filter(d => d === "allow-once" || d === "deny");
          if (!choices.length) return null;
          return { choices, text: [
            "**Change**", ...source.description.split(/\r\n?|\n/).map(line => "> " + line),
            "", "**Reply with:**", "`/approve " + request.id + " " + choices.join("|") + "`",
          ].join("\n") };
        },
        async buildResolvedResult({ cfg, entry, view, resolved, request }) {
          if (view.approvalKind !== "system-agent") return { kind: "leave" };
          const applicationResult = view.applicationStatus === "applied" || view.applicationStatus === "not-applied";
          if (view.terminalStatus === "expired" || (!applicationResult && resolved.ts >= request.expiresAtMs)) {
            return finish(cfg, entry as Entry);
          }
          const outcome = approvalOutcome(view.decision, view.terminalStatus);
          return finish(cfg, entry as Entry, {
            outcome, text: resultText(outcome, view.applicationStatus), ts: resolved.ts, applicationResult,
          });
        },
        async buildExpiredResult({ cfg, entry }) {
          return finish(cfg, entry as Entry);
        },
      },
      transport: {
        prepareTarget(ctx) {
          const target = origin(ctx);
          if (!target || ctx.plannedTarget.surface !== "origin" || ctx.plannedTarget.target.threadId != null ||
              normalizeTarget(ctx.plannedTarget.target.to) !== target.to) return null;
          return { dedupeKey: target.accountId + ":" + target.to, target };
        },
        async deliverPending(ctx) {
          const entry = origin(ctx);
          if (!entry || entry.to !== (ctx.preparedTarget as Entry).to || !ctx.pendingPayload ||
              ctx.request.expiresAtMs <= Date.now()) return null;
          const { accountId, to, sessionKey, id, direct } = entry;
          const reactions = lookup(accountId)!.reactions!;
          const { choices, text } = ctx.pendingPayload as { choices: ("allow-once" | "deny")[]; text: string };
          const render = () => reactions.prepare({ text }, {
            kind: "system-agent", agentId: ctx.request.request.agentId, approvalId: id, allowedDecisions: choices, target: to,
            direct, sessionKey, createdAtMs: ctx.request.createdAtMs, expiresAtMs: ctx.request.expiresAtMs,
          });
          const dm = direct ? dmReplies(accountId)?.prepareSystemApproval(to, sessionKey, ctx.request.expiresAtMs, render) : null;
          const payload = direct ? dm?.payload : render();
          if (!payload) return null;
          try {
            await send({ cfg: ctx.cfg, accountId, to, payload });
            return { ...entry, settle: dm?.settle };
          } catch (error) {
            reactions.clear("system-agent", id);
            throw error;
          }
        },
      },
      interactions: {
        cancelDelivered({ entry }) {
          const delivered = entry as Entry;
          if (delivered.closed) return;
          delivered.closed = true;
          const { accountId, id } = delivered;
          lookup(accountId)?.reactions?.clear("system-agent", id);
        },
      },
    },
  };
}
