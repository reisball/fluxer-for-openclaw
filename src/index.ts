import { defineChannelPluginEntry } from "openclaw/plugin-sdk/channel-core";
import { saveMediaStream } from "openclaw/plugin-sdk/media-store";
import { buildChannelProgressDraftLine } from "openclaw/plugin-sdk/channel-outbound";
import { channel, channelDocsPath, displayName, targetPrefix } from "./identity.ts";
import { createBotLoopGuard } from "./bot-loop.ts";
import { createTransport } from "./transport.ts";
import type { Transport } from "./transport.ts";
import { createFluxerReactionMenus } from "./reaction-menu-sdk.ts";
import { deliverVoicePayload, voiceMediaOptions } from "./outbound-voice.ts";
import { deliverAttachmentPayload, attachmentMediaOptions, attachmentSources } from "./outbound-attachments.ts";
import {
  acceptsChannel, acceptsCommunity, accountId, configurationError, createLogger, createInboundQueue,
  isId, normalizeTarget, resolveAccount, resolveChannelAccount, textChunkLimit,
} from "./channel.ts";

// The public SDK formatter can include sensitive argument-derived details.
// Pass only a tool identifier and take only the display label and glyph.
function statusToolPresentation(name: string) {
  if (!/^[a-zA-Z0-9_.:-]{1,128}$/.test(name)) return;
  const line = buildChannelProgressDraftLine({ event: "item", itemKind: "tool", name }, { toolIcons: true });
  if (line) return { label: line.label, icon: line.icon };
}

const liveAccounts = new Map<string, Transport>();
let starting = false;

export const plugin = {
  id: channel,
  meta: {
    id: channel, label: displayName, selectionLabel: displayName, docsPath: channelDocsPath,
    blurb: "Fluxer community messages and opt-in direct messages.",
  },
  capabilities: {
    chatTypes: ["channel", "direct"], media: true, blockStreaming: false,
    // The released host's audio-file target flags only the formats listed here.
    tts: { voice: { synthesisTarget: "audio-file", audioFileFormats: ["wav"], captionedFinalText: false } },
  } as const,
  pairing: { idLabel: "Fluxer user ID" },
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
    targetResolver: { looksLikeId: (to: string) => !!normalizeTarget(to), hint: `${targetPrefix}<channel-id>` },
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
          !sdk?.text?.chunkText ||
          (ctx.account.dmPolicy !== "disabled" && !sdk.inbound.ingress?.resolveStable) ||
          (ctx.account.dmPolicy === "pairing" && !sdk.pairing?.upsertPairingRequest)) {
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
      let enqueue: ReturnType<typeof createInboundQueue> | undefined;
      let menus: ReturnType<typeof createFluxerReactionMenus> | undefined;
      starting = true;
      log("info", "channel_starting");
      try {
        transport = await createTransport({
          origin: ctx.account.origin, token: ctx.account.token, signal: ctx.abortSignal,
          inboundAttachmentLimits: ctx.account.inboundAttachmentLimits,
          includeReplyContext: ctx.account.includeReplyContext, saveMediaStream,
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
          onReaction: (reaction) => menus?.react(reaction),
          onMessage: (msg) => enqueue?.(msg),
        });
        if (ctx.abortSignal.aborted) return;
        const run = transport;
        menus = createFluxerReactionMenus(ctx, run, log);
        enqueue = createInboundQueue(ctx, run, log, allowBot, statusToolPresentation, menus);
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
      const { transport, target } = await resolveOutboundTarget(ctx);
      await ctx.onPlatformSendDispatch?.();
      ctx.assertDirectAdapterHandoff?.();
      ctx.signal?.throwIfAborted();
      const messageId = await transport.send(target, ctx.text, ctx.replyToId ?? undefined,
        { signal: ctx.signal, silent: ctx.silent });
      return { channel, messageId, chatId: target };
    },
    async sendMedia(ctx: any) {
      return plugin.outbound.sendPayload({
        ...ctx, payload: { text: ctx.text, mediaUrl: ctx.mediaUrl },
      });
    },
    async sendPayload(ctx: any) {
      const payload = ctx.payload;
      const voice = payload.audioAsVoice === true;
      const sources = voice ? [] : attachmentSources(payload);
      if (!voice && !sources.length) {
        return plugin.outbound.sendText({ ...ctx, text: payload.text ?? "" });
      }
      const { transport, target, outboundAttachmentSettings } = await resolveOutboundTarget(ctx);
      const signal = ctx.signal ? AbortSignal.any([ctx.signal, transport.signal]) : transport.signal;
      const { chunkText } = await import("openclaw/plugin-sdk/reply-chunking");
      const result = (messageId: string) => ({ channel, messageId, chatId: target });
      const send = {
        transport, target, replyToId: ctx.replyToId ?? undefined, signal, silent: ctx.silent,
        textChunks: (text: string) => chunkText(text, textChunkLimit),
        beforeSend: ctx.onPlatformSendDispatch,
        assertSendAuthorized: ctx.assertDirectAdapterHandoff,
        afterSend: (id: string) => ctx.onDeliveryResult?.(result(id)),
      };
      const id = voice
        ? await deliverVoicePayload({ ...send, payload, media: await voiceMediaOptions(ctx.cfg, ctx) })
        : await deliverAttachmentPayload({ ...send, sources, text: payload.text, settings: outboundAttachmentSettings, loadMediaOptions: () => attachmentMediaOptions(ctx.cfg, ctx) });
      return result(id);
    },
  },
};

async function resolveOutboundTarget(ctx: any) {
  const account = resolveAccount(ctx.cfg);
  const target = normalizeTarget(ctx.to);
  if (!account.enabled || configurationError(account) || !target || !acceptsChannel(account, target) ||
      (ctx.accountId && ctx.accountId !== accountId)) {
    throw new Error("Fluxer target outside configured channel");
  }
  if (ctx.replyToId != null && !isId(ctx.replyToId)) throw new Error("Invalid Fluxer reply ID");
  const transport = liveAccounts.get(accountId);
  if (!transport) throw new Error("Fluxer account is not connected");
  ctx.signal?.throwIfAborted();
  if (!acceptsCommunity(account, await transport.resolveCommunityId(target))) {
    throw new Error("Fluxer target is not an accessible allowed community channel");
  }
  return { transport, target, outboundAttachmentSettings: account.outboundAttachmentSettings };
}

export default defineChannelPluginEntry({
  id: channel, name: displayName, description: "Native Fluxer messaging channel for OpenClaw", plugin,
});
