import { randomUUID } from "node:crypto";
import type { ReplyPayload } from "openclaw/plugin-sdk/reply-payload";
import type { OpenClawConfig } from "openclaw/plugin-sdk/account-core";
import { channel } from "./identity.ts";
import { isId } from "./channel.ts";
import type { FluxerMessage, Transport } from "./transport.ts";
import type { ReactionEngine } from "./reaction-engine.ts";

type QuestionTarget = Pick<FluxerMessage, "channelId" | "guildId" | "scope"> & { senderId?: string };

// Only an unsubmitted standalone message may continue as ordinary input.
type AnswerResult = "dispatch" | void;
type DisplayReceipt = boolean | Promise<boolean>;
type Choice = { optionValue: string; senderId: string; standalone?: boolean } | { text: string };

export type QuestionTurn = {
  cfg: OpenClawConfig;
  accountId: string;
  senderId: string | undefined;
  message: QuestionTarget;
  resolveParticipant?(userId: string): Promise<string | undefined>;
  sessionKey: string;
  signal: AbortSignal;
  authorize(): Promise<boolean>;
  onWaiting?(): ((label: string) => DisplayReceipt) | undefined;
  onClosed?(label: string): void;
  onAnswered?(onCard: DisplayReceipt): void;
};

// Only edit the bot's own interaction target, never copy the SDK status
// line (it can include answer labels). Use the same receipts for routed
// questions and direct delivery, including multi-part prompt cleanup.
export function questionFeedback(transport: Transport, target: string, ids: string[],
  warn: (event: "question_cleanup_failed" | "question_feedback_failed") => void) {
  async function edit(label: string) {
    const id = ids.at(-1);
    if (!isId(id) || transport.signal.aborted) return false;
    try {
      await transport.editText(target, id, label);
      return true;
    } catch { warn("question_feedback_failed"); return false; }
  }
  function remove() {
    if (transport.signal.aborted) return;
    for (const id of new Set(ids)) {
      if (isId(id)) void transport.deleteMessage(target, id).catch(() => warn("question_cleanup_failed"));
    }
  }
  return {
    onClosed(label: string) { void edit(label); },
    async onAnswered(onCard: DisplayReceipt) {
      // With no visible card, briefly turn the prompt itself into the
      // receipt. Do not delay the resolver, the agent or its final answer.
      if (!await onCard && await edit("✅ Answer received.")) setTimeout(remove, 2000).unref();
      else remove();
    },
  };
}

// The native caller contract first shipped in 2026.12.6-beta.3.
// Never retry a rejected native resolution with the older operator contract.
function resolverMode(version: string) {
  if (/^2026\.(?:11\.|12\.(?:[1-5](?:$|[-+])|6-beta\.[12](?:$|\+)))/.test(version)) return "legacy";
  return /^\d{4}\.\d+\.\d+(?:[-+].+)?$/.test(version) ? "native" : "unknown";
}

export function createQuestionReactions(engine: ReactionEngine, runtimeVersion: () => string, current: () => boolean) {
  // One prompt per active turn. Finishing another chat must not release its slot.
  const pending = new Map<QuestionTarget, {
    matches(message: FluxerMessage): boolean;
    standalone?: (text: string, sessionKey: string) => Promise<AnswerResult>;
    reply(message: FluxerMessage, body: string): Promise<AnswerResult> | undefined;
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

  async function deliver(payload: ReplyPayload, turn: QuestionTurn, send: (text: string) => Promise<string | undefined>) {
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
    // Only an explicit custom-input action on this single-choice question
    // permits an unreferenced answer. Never infer it from the prompt text.
    const custom = binding?.questionId === questionId && payload.presentation?.blocks.some(block =>
      block.type === "buttons" && block.buttons.some(({ action }) => action?.type === "question" &&
        action.questionId === questionId && "intent" in action && action.intent === "custom-input"));
    // Replace only the SDK's standard single-choice footer. Keep option
    // descriptions, unfamiliar formats and multi-question instructions.
    const options = original.replace(/(?:\nOther: reply with your own answer\.)?\n\nReply with the number, the option text, or your own answer\.$/, "");
    const hint = !requester ? "use Reply with the option number. Only numbered choices work here."
      : custom ? "type your answer here. Mention me if required."
      : "use Reply on this question to answer in text.";
    const text = binding ? options + "\n\nTap " + emojis.join(" ") + " below or " + hint
      : requester ? original + "\n\nUse Reply on this question to type your answer." : original;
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
    let finishCard: ReturnType<NonNullable<QuestionTurn["onWaiting"]>>;
    let delivered = false;
    let finished = false;
    function close() {
      // Dispatch teardown alone says nothing about the remote question.
      // Keep the registered SDK finalizer available for its actual outcome.
      if (signal.aborted) finalize();
      else slot?.release();
    }
    function finalize(line?: string) {
      slot?.release();
      if (!delivered || finished) return;
      const label = line === "Cancelled" ? "🚫 Question cancelled."
        : line === "Expired" ? "⌛ Question expired."
        : line === "Answered" || line?.startsWith("Answered: ") ? "✅ Question answered."
        : "Question closed here.";
      // The exact delivery can finalize before its local resolution
      // returns. Let a confirmed local answer own cleanup in either order.
      const markClosed = () => {
        if (finished || !current()) return;
        finished = true;
        finishCard?.(label);
        turn.onClosed?.(label);
      };
      if (resolving && line !== "Cancelled" && line !== "Expired") void resolving.then(markClosed, markClosed);
      else markClosed();
    }
    if (!slot) return;
    signal.addEventListener("abort", close, { once: true });
    const active = () => slot.active() && current() && !signal.aborted;
    const authorize = async () => active() && await turn.authorize() && active();
    // The SDK finalizer also runs on expiry and may precede the answer
    // receipt. Only a successful local resolution owns prompt cleanup.
    function answered() {
      slot?.release();
      if (finished || !current() || signal.aborted) return;
      finished = true;
      turn.onAnswered?.(finishCard?.("✅ Answer received") ?? false);
    }
    let resolving: Promise<AnswerResult> | undefined;
    function answer(choice: Choice) {
      if (resolving || !active()) return Promise.resolve();
      resolving = resolve(choice).finally(() => { resolving = undefined; });
      return resolving;
    }
    async function resolve(choice: Choice): Promise<AnswerResult> {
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
      // A stale asking turn can fail its local check (e.g. after a config
      // reload). A failed Gateway write, in contrast, may have committed.
      const check = choice.standalone ? () => authorize().catch(() => false) : authorize;
      if (!await check()) return choice.standalone && active() ? "dispatch" : undefined;
      const { senderId } = choice;
      const params = { cfg, questionId, optionValue: choice.optionValue, authorize: check };
      const native = { ...params, version: 2 as const, caller: { channelId: channel, accountId, senderId } };
      const result = await (mode === "legacy"
        ? sdk.resolveOption({ ...params, senderId })
        : sdk.resolveOption(native));
      if (result.status === "answered") answered();
      else if (result.status === "already-terminal") finalize();
      else if (result.status === "denied" && choice.standalone && active()) return "dispatch";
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
      if (!isId(messageId)) return;
      delivered = true;
      if (!active()) return;
      sdk.registerChannelDelivery({ questionId, deliveryId: [channel, accountId, channelId, messageId].join(":"), finalize });
      if (!active()) return;
      pending.get(message)?.close();
      finishCard = turn.onWaiting?.();
      pending.set(message, {
        close,
        matches: input => !!requester && input.senderId === message.senderId && input.channelId === channelId &&
          input.guildId === guildId && input.scope === message.scope && active(),
        // The Gateway validates custom values and resolves the exact question
        // ID. A session-only text claim could answer a replacement instead.
        standalone: custom && requester ? async (text, sessionKey) => {
          if (sessionKey !== turn.sessionKey) return "dispatch";
          // Another participant's tap may still be denied. Wait for its
          // receipt and let answer() recheck this exact prompt, never a new one.
          while (resolving) await resolving.catch(() => {});
          return answer({ optionValue: text, senderId: requester, standalone: true });
        } : undefined,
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
    standalone(message: FluxerMessage) {
      // Snapshot the sole prompt at ingress, before any async routing. Never
      // switch to a newer prompt if this one expires during authorization.
      let match;
      for (const prompt of pending.values()) {
        if (!prompt.matches(message)) continue;
        if (match) return;
        match = prompt;
      }
      return match?.standalone;
    },
    reply(message: FluxerMessage, body: string) {
      for (const prompt of pending.values()) {
        const answer = prompt.reply(message, body);
        if (answer) return answer;
      }
    },
    close: (message: FluxerMessage) => pending.get(message)?.close(),
  };
}
