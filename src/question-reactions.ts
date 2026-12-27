import { randomUUID } from "node:crypto";
import type { ReplyPayload } from "openclaw/plugin-sdk/reply-payload";
import type { OpenClawConfig } from "openclaw/plugin-sdk/account-core";
import { channel } from "./identity.ts";
import { isId } from "./channel.ts";
import type { FluxerMessage } from "./transport.ts";
import type { ReactionEngine } from "./reaction-engine.ts";

type QuestionTarget = Pick<FluxerMessage, "channelId" | "guildId" | "scope"> & { senderId?: string };

type Turn = {
  cfg: OpenClawConfig;
  accountId: string;
  senderId: string | undefined;
  message: QuestionTarget;
  resolveParticipant?(userId: string): Promise<string | undefined>;
  sessionKey: string;
  signal: AbortSignal;
  authorize(): Promise<boolean>;
  onAnswered?(): void;
};

// The native caller contract first shipped in 2026.12.6-beta.3.
// Never retry a rejected native resolution with the older operator contract.
function resolverMode(version: string) {
  if (/^2026\.(?:11\.|12\.(?:[1-5](?:$|[-+])|6-beta\.[12](?:$|\+)))/.test(version)) return "legacy";
  return /^\d{4}\.\d+\.\d+(?:[-+].+)?$/.test(version) ? "native" : "unknown";
}

export function createQuestionReactions(engine: ReactionEngine, runtimeVersion: () => string, current: () => boolean) {
  // One prompt per active turn. Finishing another chat must not release its slot.
  const pending = new Map<QuestionTarget, {
    reply(message: FluxerMessage, body: string): Promise<void> | undefined;
    close(): void;
  }>();

  // The queued origin goes through reply_payload_sending, then through Core's
  // text fallback renderer. The latter drops the buttons and the adapter has
  // no requester. Keep that pairing local to this account and this delivery.
  const routes = new Map<string, {
    target: string; sessionKey: string; senderId: string | undefined; payload: ReplyPayload; questionId: string;
  }>();
  async function prepareRoute(payload: ReplyPayload, target: string, sessionKey: string, senderId: string | undefined) {
    // A channel can start before full registration supplies the host version.
    if (senderId === undefined && resolverMode(runtimeVersion()) !== "native") return;
    if (!current() || !payload.text?.trim() || payload.presentationTextMode !== "fallback" ||
        payload.isError || payload.channelData?.execApproval || payload.channelData?.execApprovalUnavailable) return;
    const { questionGatewayRuntime: sdk } = await import("openclaw/plugin-sdk/question-gateway-runtime");
    const { copyReplyPayloadMetadata } = await import("openclaw/plugin-sdk/reply-payload");
    const prepared = sdk.prepareReactionPayloadForDelivery({ payload });
    const binding = prepared && sdk.readReactionBinding(prepared);
    if (!binding || !/^ask_[a-f0-9]{32}$/.test(binding.questionId) || !current() || routes.size >= 256) return;
    const key = randomUUID();
    const { questionId } = binding;
    routes.set(key, { target, sessionKey, senderId, payload, questionId });
    sdk.registerChannelDelivery({ questionId, deliveryId: channel + ":route:" + key, finalize: () => { routes.delete(key); } });
    return copyReplyPayloadMetadata(payload, {
      ...payload, channelData: { ...payload.channelData, fluxerQuestionRoute: key },
    });
  }

  async function claimRoute(payload: ReplyPayload, target: string, sessionKey: string) {
    const key = payload.channelData?.fluxerQuestionRoute;
    if (typeof key !== "string" || !current()) return;
    const source = routes.get(key);
    if (!source || source.target !== target || source.sessionKey !== sessionKey ||
        source.payload.text !== payload.text || payload.isError || payload.channelData?.execApproval ||
        payload.channelData?.execApprovalUnavailable) return;
    const { questionGatewayRuntime: sdk } = await import("openclaw/plugin-sdk/question-gateway-runtime");
    if (sdk.readAskUserQuestionId(payload) !== source.questionId || !routes.delete(key)) return;
    return source;
  }

  async function deliver(payload: ReplyPayload, turn: Turn, send: (text: string) => Promise<string | undefined>) {
    const { questionGatewayRuntime: sdk } = await import("openclaw/plugin-sdk/question-gateway-runtime");
    const questionId = sdk.readAskUserQuestionId(payload) ?? "";
    if (!/^ask_[a-f0-9]{32}$/.test(questionId) || !current() || turn.signal.aborted) return;
    const prepared = sdk.prepareReactionPayloadForDelivery({ payload });
    const binding = prepared ? sdk.readReactionBinding(prepared) : undefined;
    const values = binding?.optionValues ?? [];
    const emojis = sdk.reactionEmojis.slice(0, values.length);
    // Keep Core's numbered option descriptions and custom-answer guidance.
    const original = payload.presentationTextMode === "fallback" && payload.text?.trim()
      ? payload.text : prepared?.text ?? payload.text;
    if (!original) return;
    const mode = resolverMode(runtimeVersion());
    const { message, accountId, senderId: requester, cfg, signal } = turn;
    const hint = requester ? "to answer in text." : "with the option number. Only numbered choices work here.";
    const text = binding ? original + "\n\nTap " + emojis.join(" ") + " below or use Reply " + hint : original;
    const { channelId, guildId } = message;
    // Core finalizes on answer, expiry or cancellation. The SDK's reaction
    // target retention is only an upper bound if a terminal callback is lost.
    const slot = engine.reserve({
      kind: "question", expiresAtMs: Date.now() + 86_400_000, current,
      onRelease() {
        signal.removeEventListener("abort", close);
        if (pending.get(message)?.close === close) pending.delete(message);
      },
    });
    function close() { slot?.release(); }
    if (!slot) return;
    signal.addEventListener("abort", close, { once: true });
    const active = () => slot.active() && current() && !signal.aborted;
    const authorize = async () => active() && await turn.authorize() && active();
    // The SDK finalizer also runs on expiry and may precede the answer
    // receipt. Only a successful local resolution owns prompt cleanup.
    function answered() {
      close();
      if (current() && !signal.aborted) turn.onAnswered?.();
    }
    let resolving = false;
    async function answer(choice: { optionValue: string; senderId: string } | { text: string }) {
      if (resolving || !active()) return;
      resolving = true;
      try {
        if ("text" in choice) {
          const { claimPendingAgentQuestionAnswer } = await import("openclaw/plugin-sdk/agent-harness-runtime");
          if (!await authorize()) return;
          const claimed = await claimPendingAgentQuestionAnswer({
            sessionKey: turn.sessionKey, text: choice.text,
            authority: { kind: "run", assertCurrent() {
              if (!active()) throw new Error("Fluxer question is no longer active");
            } },
          });
          if (claimed) answered();
          return;
        }
        if (!await authorize()) return;
        const { senderId } = choice;
        const params = { cfg, questionId, optionValue: choice.optionValue, authorize };
        const native = { ...params, version: 2 as const, caller: { channelId: channel, accountId, senderId } };
        const result = await (mode === "legacy"
          ? sdk.resolveOption({ ...params, senderId })
          : sdk.resolveOption(native));
        if (result.status === "answered") answered();
        else if (result.status === "already-terminal") close();
      } finally { resolving = false; }
    }

    // Only the native option resolver checks a caller. Never use run authority
    // for a different participant, or retry a denial as a text answer.
    function select(userId: string, optionValue: string) {
      if (requester && userId === message.senderId) return answer({ optionValue, senderId: requester });
      if (mode !== "native" || !turn.resolveParticipant || !active()) return;
      return turn.resolveParticipant(userId).then(senderId => {
        if (senderId) return answer({ optionValue, senderId });
      });
    }

    try {
      const messageId = await send(text);
      if (!isId(messageId) || !active()) return;
      sdk.registerChannelDelivery({ questionId, deliveryId: [channel, accountId, channelId, messageId].join(":"), finalize: close });
      if (!active()) return;
      pending.get(message)?.close();
      pending.set(message, {
        close,
        reply(reply, body) {
          if (reply.referenceId !== messageId || reply.channelId !== channelId || reply.guildId !== guildId ||
              reply.scope !== message.scope || !active()) return;
          const index = /^[1-4]$/.test(body) ? Number(body) - 1 : -1;
          if (values[index]) return select(reply.senderId, values[index]);
          if (requester && reply.senderId === message.senderId) return answer({ text: body });
        },
      });
      void slot.bind({
        channelId, guildId, messageId, emojis,
        async handle(event) {
          const index = sdk.resolveReactionIndex(event.emoji.replace(/^([1-4])\u20e3$/, "$1\uFE0F\u20e3"));
          if (index !== undefined && values[index]) await select(event.userId, values[index]);
        },
      });
    } finally {
      if (pending.get(message)?.close !== close) close();
    }
  }

  return {
    deliver, prepareRoute, claimRoute,
    reply(message: FluxerMessage, body: string) {
      for (const prompt of pending.values()) {
        const answer = prompt.reply(message, body);
        if (answer) return answer;
      }
    },
    close: (message: FluxerMessage) => pending.get(message)?.close(),
  };
}
