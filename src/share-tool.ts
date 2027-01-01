import { leaveNotice } from "./leave-notice.ts";
import { behaviorOverrides } from "./behavior.ts";
import { createHash } from "node:crypto";
import type { AnyAgentTool, OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { jsonResult } from "openclaw/plugin-sdk/channel-actions";
import { getRuntimeConfigSnapshot } from "openclaw/plugin-sdk/runtime-config-snapshot";
import { listAccountIds, resolveChannelAccount, type Account } from "./channel.ts";
import { channel } from "./identity.ts";
import type { Transport } from "./transport.ts";
import { callSettings, createCall, type ScreenOptions, type ShareConfig } from "./share-call.ts";
import { registerScreencast } from "./share-screencast.ts";
import { browserBridge } from "./share-media.ts";

export type ActiveShare = { sessionKey?: string; automatic?: boolean; call: ReturnType<typeof createCall> };
type Run = {
  autoJoin?: import("./auto-voice.ts").AutoJoin;
  voiceConnected?: (call: ActiveShare["call"]) => void;
  ready: boolean; account: Account; transport?: Transport; share?: ActiveShare;
};
const name = "fluxer_browser_share";

export type VoiceCallConfig = {
  autoJoin?: boolean;
  textSessionChannels?: string[];
  transcription?: { showTranscript?: boolean; showSpeaker?: boolean; showTimestamp?: boolean };
  transcriptionNotices?: { start?: boolean; stop?: boolean; warnings?: boolean; onJoin?: boolean };
  enabled?: boolean;
  agentId?: string;
  communityId?: string;
  channelId?: string;
  mediaOrigin?: string;
  maxDurationMinutes?: number;
  screenShare?: ScreenOptions & { enabled?: boolean };
  microphone?: { autoListenFrom?: string[]; enabled?: boolean; multiSpeaker?: boolean; allowFrom?: string[] };
};

// A command can cross a Gateway reload before tools.invoke reaches this factory.
// This is a precondition on the configured destination, never a routing override.
function destination(account: Account, policy: ShareConfig) {
  return createHash("sha256").update(JSON.stringify([account.origin, policy])).digest("hex");
}

export function registerBrowserShare(api: OpenClawPluginApi, lookup: (id: string) => Run | undefined,
  bridge = browserBridge) {
  registerShareCommands(api);
  const hold = typeof api.registerGatewayMethod === "function" && listAccountIds(api.config).some(id =>
    resolveChannelAccount(api.config, id).voiceCall?.screenShare?.enabled === true)
    ? registerScreencast(api) : undefined;
  api.registerTool({
    contextVersion: 2,
    create(ctx) {
      const { sessionKey, agentId } = ctx;
      if (!sessionKey || !agentId || ctx.senderIsOwner !== true || ctx.sandboxed ||
          ctx.browser?.allowHostControl === false || typeof ctx.assertInvocationCurrent !== "function") return null;
      const config = () => getRuntimeConfigSnapshot() ?? api.config;
      const cfg = config();
      const ids: string[] = [];
      const sharing: string[] = [];
      let invitations = false;
      for (const id of listAccountIds(cfg)) {
        if (ctx.messageChannel === channel && ctx.agentAccountId !== id) continue;
        const account = resolveChannelAccount(cfg, id);
        const settings = callSettings(account, agentId);
        if (!settings) continue;
        ids.push(id);
        if (account.voiceCall?.textSessionChannels?.length) invitations = true;
        if (settings.screenShare) sharing.push(id);
      }
      if (!ids.length) return null;
      return {
        name, label: sharing.length ? "Fluxer voice and screen sharing" : "Fluxer voice channel", ownerOnly: true,
        description: "Control the configured Fluxer voice channel (Sprachkanal) only on explicit owner request." +
          (invitations ? " Never guess a source chat or substitute another voice room." : "") +
          (sharing.length ? " Screen sharing accounts: " + sharing.join(", ") + ". Share only requested public pages in a new managed host tab. Navigate using the returned targetId, profile openclaw, host. Everyone sees subsequent navigation. Never show private pages." : ""),
        parameters: {
          type: "object", additionalProperties: false, required: ["action"],
          properties: { action: { type: "string", enum: sharing.length ? ["join", "start", "status", "stop", "leave"] : ["join", "status", "leave"],
              description: "join silently, status to check, leave to disconnect." +
                (sharing.length ? " For screen sharing: start video, stop video without leaving the call." : "") },
            accountId: { type: "string", enum: ids, description: "Choose the Fluxer bot if more than one is available." },
            ...(sharing.length ? { url: { type: "string", description: "Start only: requested public HTTP(S) page. Omit to share a blank tab." } } : {}),
            ...(invitations ? { textSession: { type: "string", description: "Join only, on explicit request: here from the source text chat, or its ID, mention or exact #name from the voice room chat. This does not grant microphone consent." } } : {}),
            expectedDestination: { type: "string", description: "Internal command precondition. Omit for agent calls." } },
        } as AnyAgentTool["parameters"],
        async execute(_id: string, args: unknown, abort?: AbortSignal) {
          ctx.assertInvocationCurrent();
          abort?.throwIfAborted();
          const { action, url, textSession, expectedDestination, accountId = ids.length === 1 ? ids[0] : undefined } =
            args as { action?: string; url?: string; textSession?: string; accountId?: string; expectedDestination?: string };
          if (textSession !== undefined && (!invitations || action !== "join" || typeof textSession !== "string")) {
            throw new Error("Invalid text session invitation");
          }
          if (url !== undefined) {
            const page = typeof url === "string" && URL.parse(url);
            if (action !== "start" || !page || !["http:", "https:"].includes(page.protocol) || page.username || page.password) {
              throw new Error("Provide an HTTP(S) page without credentials only when starting a share");
            }
          }
          if (!accountId || !ids.includes(accountId)) throw new Error("Choose a configured Fluxer share account");
          const run = lookup(accountId);
          const transport = run?.transport;
          const policy = run && callSettings(run.account, agentId);
          if (!run?.ready || !transport?.voiceGateway || !policy) throw new Error("Fluxer share unavailable");
          if (expectedDestination !== undefined && expectedDestination !== destination(run.account, policy)) {
            throw new Error("Fluxer voice destination changed");
          }
          const current = () => {
            const account = resolveChannelAccount(config(), accountId);
            if (lookup(accountId) !== run || !run.ready || transport.signal.aborted ||
                account.origin !== run.account.origin || account.token !== run.account.token ||
                JSON.stringify(callSettings(account, agentId)) !== JSON.stringify(policy)) {
              throw new Error("Fluxer share authorization changed");
            }
          };
          current();
          if (run.share && run.share.sessionKey !== sessionKey &&
              !(run.share.automatic && (action === "leave" || action === "status"))) {
            throw new Error("Another session owns this call");
          }
          const result = (state: object) => jsonResult({ accountId, guildId: policy.guildId, channelId: policy.channelId, ...state });
          if (action === "status") return result(run.share?.call.status() ?? { phase: "idle" });
          if (action === "leave") {
            run.autoJoin?.cancel();
            if (run.share && !await run.share.call.leave()) throw new Error("Fluxer departure unconfirmed");
            return result({ phase: "idle" });
          }
          if (action !== "join" && action !== "start" && action !== "stop") throw new Error("Unknown share action");
          if (action === "start" && !policy.screenShare) throw new Error("Screen sharing disabled");
          if (!run.share) {
            if (action === "stop") throw new Error("Not sharing");
            const info = await transport.resolveCommunityChannelMetadata?.(policy.channelId, policy.guildId);
            ctx.assertInvocationCurrent();
            abort?.throwIfAborted();
            current();
            if (info?.kind !== "voice" || lookup(accountId)?.share) throw new Error("Voice channel unavailable or busy");
            const linked = textSession === undefined ? undefined :
              await (await import("./voice-session.ts")).inviteVoiceSession(textSession, sessionKey, config, run.account, policy, transport);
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
              linked?.check();
              if (localPort() !== port) throw new Error("Gateway endpoint changed");
            };
            ctx.assertInvocationCurrent();
            abort?.throwIfAborted();
            checkEndpoint();
            if (lookup(accountId)?.share) throw new Error("Voice channel busy");
            const voice = behaviorOverrides(run.account.behaviorConfig, {
              guildId: policy.guildId, channelId: policy.channelId, metadata: info,
            }).voice;
            const call = createCall(transport.voiceGateway(), transport.botId, { ...policy, linked }, transport.signal,
              bridge(port, sessionKey, hold, policy.video), checkEndpoint, confirmed => {
                if (run.share?.call === call) run.share = undefined;
                if (!confirmed) api.logger.warn("fluxer_voice_cleanup_unconfirmed");
              }, undefined, voice, async (id, signal, display) => transport.voiceHuman?.(policy.guildId, id, signal, display));
            run.share = { sessionKey, call };
          }
          const { call } = run.share;
          const state = await call.run(action, () => ctx.assertInvocationCurrent(), abort, url);
          if (action !== "stop") run.voiceConnected?.(call);
          return result({ ...state, ...(call.linked && { textChannelId: call.linked.channelId }) });
        },
      };
    },
  }, { name, optional: true });
}

const commands = [
  ["join", "join", "joined", "🔊 Joined <#ROOM>."],
  ["share", "start", "sharing", "🖥️ Screen sharing started in <#ROOM>. Everyone in the call can see subsequent navigation in the new browser tab."],
  ["unshare", "stop", "joined", "🖥️ Screen sharing stopped in <#ROOM>."],
  ["leave", "leave", "idle", "👋 Left <#ROOM>."],
] as const;

type Invoke = typeof import("openclaw/plugin-sdk/agent-harness-runtime").callGatewayTool;

export function registerShareCommands(api: OpenClawPluginApi, invoke?: Invoke) {
  if (!listAccountIds(api.config).some(id =>
    resolveChannelAccount(api.config, id).voiceCall?.enabled === true)) return;
  for (const [command, action, phase, confirmation] of commands) {
    api.registerCommand({
      name: command, channels: [channel], requireAuth: true, requiredScopes: ["operator.admin"],
      description: "Fluxer voice (owner): " + action + " in the configured channel",
      // Consume malformed invocations rather than forwarding them to a model.
      acceptsArgs: true,
      async handler(ctx) {
        const { accountId, sessionKey, agentId } = ctx;
        const assertOwnerCurrent = (ctx as { assertOwnerCurrent?: () => void }).assertOwnerCurrent;
        const unavailable = { text: "Fluxer voice action unavailable or unconfirmed." };
        if (ctx.channel !== channel || !ctx.isAuthorizedSender || ctx.senderIsOwner !== true ||
            typeof assertOwnerCurrent !== "function" || !accountId || !sessionKey || !agentId ||
            ctx.config.commands?.text === false) return unavailable;
        const args = ctx.args?.trim();
        const enabled = command === "join" && resolveChannelAccount(ctx.config, accountId).voiceCall?.textSessionChannels?.length;
        const textSession = enabled && args ? (args === "here" ? args : /^from[ \t]+(<#[1-9][0-9]{0,19}>|[1-9][0-9]{0,19}|#[^\s/]+)$/i.exec(args)?.[1]) : undefined;
        if (args && !textSession) return { text: enabled ? "Usage: /join, /join here or /join from #channel." :
          "Usage: /" + command + " (no arguments)." };
        let edit: ((text: string) => Promise<void>) | undefined;
        const finish = async (result: { text: string }) => {
          if (!edit) return result;
          try {
            assertOwnerCurrent();
            await edit(result.text);
            return { suppressReply: true as const };
          } catch { return result; }
        };
        try {
          const dispatch = invoke ?? (await import("openclaw/plugin-sdk/agent-harness-runtime")).callGatewayTool;
          const config = getRuntimeConfigSnapshot() ?? api.config;
          const account = resolveChannelAccount(ctx.config, accountId);
          const policy = callSettings(account, agentId);
          if (!policy || (action === "start" && !policy.screenShare) ||
              config.gateway?.mode === "remote" || process.env.OPENCLAW_GATEWAY_URL?.trim()) return unavailable;
          const expectedDestination = destination(account, policy);
          const active = resolveChannelAccount(config, accountId);
          const currentPolicy = callSettings(active, agentId);
          if (!currentPolicy || expectedDestination !== destination(active, currentPolicy)) return unavailable;
          assertOwnerCurrent();
          const progress = action === "leave" ? leaveNotice.getStore() : undefined;
          if (progress && progress.accountId === accountId && progress.sessionKey === sessionKey) {
            // A missing progress post must never prevent disconnection.
            try { edit = await progress.start(`👋 Leaving <#${policy.channelId}>.`); } catch { /* use normal reply */ }
            assertOwnerCurrent();
          }
          // Let the host build and authorize the same optional tool as for an agent turn.
          const reply = await dispatch("tools.invoke", { timeoutMs: 55000 }, {
            name, sessionKey, agentId, args: { accountId, action, expectedDestination, ...(textSession && { textSession }) },
          }, { scopes: ["operator.admin"], dispatchAuthority: { version: 2, kind: "source-bound", assertCurrent: assertOwnerCurrent } }) as {
            ok?: boolean; output?: { details?: { accountId?: string; channelId?: string; textChannelId?: string; phase?: string } };
          };
          assertOwnerCurrent();
          const state = reply?.output?.details;
          if (!reply?.ok || !state || state.accountId !== accountId || state.channelId !== policy.channelId ||
              state.phase !== phase || (textSession && !state.textChannelId)) return finish(unavailable);
          const linked = textSession ? ` Continuing <#${state.textChannelId}> in voice. Microphone consent still applies.` : "";
          return finish({ text: confirmation.replace("ROOM", policy.channelId) + linked });
        } catch { return finish(unavailable); }
      },
    });
  }
}
