import { defineChannelPluginEntry } from "openclaw/plugin-sdk/channel-core";
import { createBotLoopGuard } from "./bot-loop.ts";
import { createTransport } from "./transport.ts";
import type { Transport } from "./transport.ts";
import {
  acceptsChannel, accountId, channel, configurationError, createLogger, createQueue, dispatchInbound,
  inboundTrigger, isId, normalizeTarget, resolveAccount, resolveChannelAccount, textChunkLimit,
} from "./channel.ts";

const liveAccounts = new Map<string, Transport>();
let starting = false;

export const plugin = {
  id: channel,
  meta: {
    id: channel, label: "Fluxer", selectionLabel: "Fluxer", docsPath: "/channels/fluxer",
    blurb: "Fluxer community text messages.",
  },
  capabilities: { chatTypes: ["channel"], media: false, blockStreaming: false } as const,
  config: {
    listAccountIds: () => [accountId],
    defaultAccountId: () => accountId,
    resolveAccount: resolveChannelAccount,
    isEnabled: (account: ReturnType<typeof resolveAccount>) => account.enabled,
    isConfigured: (account: ReturnType<typeof resolveAccount>) => !configurationError(account),
    describeAccount: (account: ReturnType<typeof resolveAccount>) => ({
      accountId, enabled: account.enabled, configured: !configurationError(account),
    }),
  },
  messaging: {
    normalizeTarget,
    targetResolver: { looksLikeId: (to: string) => !!normalizeTarget(to), hint: "fluxer:<channel-id>" },
  },
  status: {
    defaultRuntime: { accountId, running: false, connected: false },
    buildAccountSnapshot: ({ account, runtime }: any) => ({
      ...runtime, accountId, enabled: account.enabled, configured: !configurationError(account),
    }),
  },
  gateway: {
    async startAccount(ctx: any) {
      const problem = configurationError(ctx.account);
      if (problem || !ctx.account.enabled) throw new Error(`Fluxer: ${problem ?? "disabled"}`);
      if (ctx.abortSignal.aborted) return;
      if (starting || liveAccounts.has(accountId)) throw new Error("Fluxer account already running");
      const sdk = ctx.channelRuntime;
      if (!sdk?.inbound?.buildContext || !sdk.inbound.dispatch || !sdk?.routing?.resolveAgentRoute ||
          !sdk?.text?.chunkText || !sdk?.media?.saveMediaBuffer) {
        throw new Error("Fluxer: incompatible OpenClaw channel runtime");
      }
      const log = createLogger(ctx);
      const setConnected = (connected: boolean) =>
        ctx.setStatus({ ...ctx.getStatus(), accountId, connected });
      let transport: Transport | undefined;
      let ready = false;
      let finish!: (failure: boolean) => void;
      const finished = new Promise<boolean>((resolve) => { finish = resolve; });
      const onAbort = () => finish(false);
      ctx.abortSignal.addEventListener("abort", onAbort, { once: true });
      const allowBot = createBotLoopGuard(ctx.account.botLoop);
      let enqueue: ReturnType<typeof createQueue> | undefined;
      starting = true;
      log("info", "channel_starting");
      try {
        transport = await createTransport({
          origin: ctx.account.origin, token: ctx.account.token, signal: ctx.abortSignal,
          onReady: () => {
            if (ctx.abortSignal.aborted) return;
            ready = true;
            if (transport) setConnected(true);
            log("info", "gateway_ready");
          },
          onError: (event) => {
            if (ctx.abortSignal.aborted) return;
            if (["fluxer_gateway_disconnected", "fluxer_gateway_closed",
              "fluxer_gateway_auth_failed", "fluxer_gateway_identity_invalid"].includes(event)) {
              ready = false;
              setConnected(false);
              log("warn", event);
              if (event !== "fluxer_gateway_disconnected") finish(true);
              return;
            }
            log("warn", "transport_event_failed");
          },
          onMessage: (msg) => {
            if (transport && inboundTrigger(msg, ctx.account, transport.botId)) enqueue?.(msg);
          },
        });
        if (ctx.abortSignal.aborted) return;
        const run = transport;
        enqueue = createQueue(run.signal, (msg) => dispatchInbound(ctx, run, msg, log, allowBot), log);
        liveAccounts.set(accountId, run);
        if (ready) setConnected(true);
        if (await finished) throw new Error("Fluxer gateway disconnected permanently");
      } catch {
        if (!ctx.abortSignal.aborted) {
          log("error", transport ? "channel_runtime_failed" : "channel_start_failed");
          throw new Error("Fluxer connection failed");
        }
      } finally {
        ctx.abortSignal.removeEventListener("abort", onAbort);
        liveAccounts.delete(accountId);
        try {
          await transport?.stop();
        } catch {
          log("warn", "channel_stop_failed");
        } finally {
          starting = false;
          setConnected(false);
          log("info", "channel_stopped");
        }
      }
    },
  },
  outbound: {
    deliveryMode: "direct",
    textChunkLimit,
    async sendText(ctx: any) {
      const account = resolveAccount(ctx.cfg);
      const target = normalizeTarget(ctx.to);
      if (!account.enabled || configurationError(account) || !target || !acceptsChannel(account, target) ||
          (ctx.accountId && ctx.accountId !== accountId)) {
        throw new Error("Fluxer target outside configured channel");
      }
      if (ctx.replyToId != null && !isId(ctx.replyToId)) throw new Error("Invalid Fluxer reply ID");
      const transport = liveAccounts.get(accountId);
      if (!transport) throw new Error("Fluxer account is not connected");
      if (!await transport.inGuild(target, account.guildId)) throw new Error("Fluxer target outside configured community or inaccessible");
      const messageId = await transport.send(target, ctx.text, ctx.replyToId);
      return { channel, messageId, chatId: target };
    },
  },
};

export default defineChannelPluginEntry({
  id: channel, name: "Fluxer", description: "Native Fluxer messaging channel for OpenClaw", plugin,
});
