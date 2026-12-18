import type { AnyAgentTool, OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { jsonResult } from "openclaw/plugin-sdk/channel-actions";
import { getRuntimeConfigSnapshot } from "openclaw/plugin-sdk/runtime-config-snapshot";
import { acceptsCommunity, configurationError, isId, listAccountIds, resolveChannelAccount, type Account } from "./channel.ts";
import { channel } from "./identity.ts";
import type { Transport } from "./transport.ts";
import { createCall, type ShareConfig } from "./share-call.ts";
import { browserBridge } from "./share-media.ts";

export type ActiveShare = { sessionKey: string; call: ReturnType<typeof createCall> };
type Run = { ready: boolean; account: Account; transport?: Transport; share?: ActiveShare };
const name = "fluxer_browser_share";

function settings(account: Account, agentId: string): ShareConfig | undefined {
  const value = account.browserShare as Partial<ShareConfig> | undefined;
  if (!account.enabled || configurationError(account) || value?.enabled !== true ||
      !agentId || value.agentId !== agentId || (account.agentId && account.agentId !== agentId) ||
      !isId(value.channelId) || !acceptsCommunity(account, value.guildId) ||
      typeof value.mediaOrigin !== "string" || !value.mediaOrigin.startsWith("wss://") ||
      !URL.canParse(value.mediaOrigin) || new URL(value.mediaOrigin).origin !== value.mediaOrigin) return;
  return { enabled: true, agentId, guildId: value.guildId!, channelId: value.channelId, mediaOrigin: value.mediaOrigin };
}

export function registerBrowserShare(api: OpenClawPluginApi, lookup: (id: string) => Run | undefined,
  bridge = browserBridge) {
  api.registerTool({
    contextVersion: 2,
    create(ctx) {
      const { sessionKey, agentId } = ctx;
      if (!sessionKey || !agentId || ctx.senderIsOwner !== true || ctx.sandboxed ||
          ctx.browser?.allowHostControl === false || typeof ctx.assertInvocationCurrent !== "function") return null;
      const config = () => getRuntimeConfigSnapshot() ?? api.config;
      const cfg = config();
      const ids = listAccountIds(cfg).filter(id =>
        (ctx.messageChannel !== channel || ctx.agentAccountId === id) &&
        settings(resolveChannelAccount(cfg, id), agentId));
      if (!ids.length) return null;
      return {
        name, label: "Fluxer browser share", ownerOnly: true,
        description: "On explicit owner request, join a configured Fluxer voice channel silently. Start shares a NEW blank managed host tab; use browser navigate on the returned targetId, profile openclaw, host. Everyone in the call can see subsequent navigation. Never show private pages. Stop keeps the call; leave ends it.",
        parameters: {
          type: "object", additionalProperties: false, required: ["action"],
          properties: { action: { type: "string", enum: ["join", "start", "status", "stop", "leave"] },
            accountId: { type: "string", enum: ids } },
        } as AnyAgentTool["parameters"],
        async execute(_id: string, args: unknown, abort?: AbortSignal) {
          ctx.assertInvocationCurrent();
          abort?.throwIfAborted();
          const { action, accountId = ids.length === 1 ? ids[0] : undefined } =
            args as { action?: string; accountId?: string };
          if (!accountId || !ids.includes(accountId)) throw new Error("Choose a configured Fluxer share account");
          const run = lookup(accountId);
          const transport = run?.transport;
          const policy = run && settings(run.account, agentId);
          if (!run?.ready || !transport?.voiceGateway || !policy) throw new Error("Fluxer share unavailable");
          const current = () => {
            const account = resolveChannelAccount(config(), accountId);
            if (lookup(accountId) !== run || !run.ready || transport.signal.aborted ||
                account.origin !== run.account.origin || account.token !== run.account.token ||
                JSON.stringify(settings(account, agentId)) !== JSON.stringify(policy)) {
              throw new Error("Fluxer share authorization changed");
            }
          };
          current();
          if (run.share && run.share.sessionKey !== sessionKey) throw new Error("Another session owns this call");
          const result = (state: object) => jsonResult({ accountId, guildId: policy.guildId, channelId: policy.channelId, ...state });
          if (action === "status") return result(run.share?.call.status() ?? { phase: "idle" });
          if (action === "leave") {
            if (run.share && !await run.share.call.leave()) throw new Error("Fluxer departure unconfirmed");
            return result({ phase: "idle" });
          }
          if (action !== "join" && action !== "start" && action !== "stop") throw new Error("Unknown share action");
          if (!run.share) {
            if (action === "stop") throw new Error("Not sharing");
            const info = await transport.resolveCommunityChannelMetadata?.(policy.channelId, policy.guildId);
            ctx.assertInvocationCurrent();
            abort?.throwIfAborted();
            current();
            if (info?.kind !== "voice" || lookup(accountId)?.share) throw new Error("Voice channel unavailable or busy");
            const { resolveGatewayPort } = await import("openclaw/plugin-sdk/gateway-config-runtime");
            const localPort = () => {
              const cfg = config();
              const port = resolveGatewayPort(cfg);
              if (cfg.gateway?.mode === "remote" || cfg.gateway?.tls?.enabled || process.env.OPENCLAW_GATEWAY_URL?.trim() ||
                  !Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Expected a local Gateway");
              return port;
            };
            const port = localPort();
            const checkEndpoint = () => {
              current();
              if (localPort() !== port) throw new Error("Gateway endpoint changed");
            };
            ctx.assertInvocationCurrent();
            abort?.throwIfAborted();
            checkEndpoint();
            if (lookup(accountId)?.share) throw new Error("Voice channel busy");
            const call = createCall(transport.voiceGateway(), transport.botId, policy, transport.signal,
              bridge(port, sessionKey), checkEndpoint, confirmed => {
                if (run.share?.call === call) run.share = undefined;
                if (!confirmed) api.logger.warn("fluxer_voice_cleanup_unconfirmed");
              });
            run.share = { sessionKey, call };
          }
          return result(await run.share.call.run(action, () => ctx.assertInvocationCurrent(), abort));
        },
      };
    },
  }, { name, optional: true });
}
