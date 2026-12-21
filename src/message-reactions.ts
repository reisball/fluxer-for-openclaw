import type { GetReplyOptions } from "openclaw/plugin-sdk/reply-runtime";
import type { Behavior } from "./behavior.ts";
import type { FluxerMessage, Transport } from "./transport.ts";
import type { createStatusCard } from "./status-card.ts";

type OpenClawConfig = Parameters<typeof import("openclaw/plugin-sdk/channel-feedback").resolveAckReaction>[0];
type CardOptions = ReturnType<typeof createStatusCard>["options"];

// Prepare before the last admission check, but make no network request until
// handoff. The SDK owns scope, default emoji, scheduling and reaction cleanup.
export async function prepareMessageReactions(params: {
  cfg: OpenClawConfig;
  agentId: string;
  transport: Transport;
  message: FluxerMessage;
  behavior?: Behavior;
  mentioned: boolean;
  onError: () => void;
}) {
  const { cfg, agentId, transport, message, behavior, mentioned, onError } = params;
  if (!transport.setOwnReaction) return;
  // Feedback is optional: even an unavailable SDK helper must not drop a turn.
  const sdk = await import("openclaw/plugin-sdk/channel-feedback").catch(() => {
    onError();
    return undefined;
  });
  if (!sdk) return;
  const direct = message.scope === "direct";
  if (!sdk.shouldAckReaction({
    scope: behavior?.ackReactionScope ?? cfg.messages?.ackReactionScope,
    isDirect: direct, isGroup: !direct, isMentionableGroup: !direct,
    canDetectMention: true, effectiveWasMentioned: mentioned,
  })) return;
  const emoji = behavior?.ackReaction?.trim() ?? sdk.resolveAckReaction(cfg, agentId);
  if (!emoji) return;
  const setReaction = (value: string) => transport.setOwnReaction(message.channelId, message.id, value, false);
  const removeReaction = (value: string) => transport.setOwnReaction(message.channelId, message.id, value, true);
  const status = behavior?.statusReactions;
  if (!(status?.enabled ?? cfg.messages?.statusReactions?.enabled)) {
    return () => {
      sdk.createAckReactionHandle({
        ackReactionValue: emoji, send: () => setReaction(emoji), remove: () => removeReaction(emoji),
        onSendError: onError,
      });
      return undefined;
    };
  }

  return (card?: CardOptions) => {
    const controller = sdk.createStatusReactionController({
      enabled: true, initialEmoji: emoji, adapter: { setReaction, removeReaction }, onError,
      // Pass only explicit overrides so SDK tool-specific emoji mappings still apply.
      emojis: status?.emojis, timing: status?.timing,
    });
    controller.setQueued();
    let outcome: string | undefined;
    let runId: string | undefined;
    let detached = false;
    const options = {
      onPreparedAgentRunStart(start) {
        card?.onPreparedAgentRunStart(start);
        if (runId && runId !== start.runId) detached = true;
        runId ??= start.runId;
        if (!detached && !outcome) controller.setThinking();
      },
      // With verbose off and no card the SDK can filter tool item events.
      // Observe starts without requesting any standalone tool summaries.
      allowToolLifecycleWhenProgressHidden: true,
      onToolStart(payload) {
        if (!detached && !outcome) controller.setTool(payload.name ?? "");
        return card?.onToolStart(payload) ?? false;
      },
      onItemEvent(item) {
        if (!detached && !outcome && item.kind === "tool" && !item.hideFromChannelProgress && !item.suppressChannelProgress) {
          if (item.phase === "start") controller.setTool(item.name ?? "");
          else if (item.phase === "end") controller.setThinking();
        }
        return card?.onItemEvent(item) ?? false;
      },
      onCompactionStart() {
        if (!detached && !outcome) controller.setCompacting();
        return card?.onCompactionStart() ?? false;
      },
      onCompactionEnd(result?: { completed?: boolean }) {
        if (!detached && !outcome) controller.setThinking();
        return card?.onCompactionEnd(result) ?? false;
      },
      onAgentRunTerminalOutcome(value) {
        card?.onAgentRunTerminalOutcome(value);
        if (!detached) outcome = value;
      },
      onQueuedFollowupAdmitted() {
        detached = true;
        return card?.onQueuedFollowupAdmitted();
      },
    } satisfies Partial<GetReplyOptions>;
    return {
      options,
      // Do not wait for REST requests or the SDK terminal hold on the reply queue.
      finish(result: "failed" | "aborted" | "delivered" | "unknown") {
        const queued = detached;
        detached = true;
        const terminal = result === "aborted" || outcome === "aborted" ? controller.clear()
          : result === "failed" || outcome === "failed" ? controller.setError()
          : !queued && (outcome === "completed" || result === "delivered") ? controller.setDone()
          : controller.restoreInitial();
        void terminal.catch(onError);
      },
    };
  };
}
