import { acceptsThreadParent, threadDelivery, threadPeerId } from "./threads.ts";
import { createDispatchBudget, type DispatchLease } from "./dispatch-budget.ts";
import { failureReason, failureSource, type FailureReason } from "./failure.ts";
import { bindingDigest, plainText, resolveRecovery, type IngressRecovery } from "./ingress-recovery.ts";
import type { VoiceCallConfig } from "./share-tool.ts";
import { interruptionSettings, SpeechDecision } from "./live-floor.ts";
import { liveWav } from "./live-output.ts";
import { leaveNotice } from "./leave-notice.ts";
import { InboundDiagnostic, type FailureFields } from "./inbound-diagnostics.ts";
import { createDeliveryObservations } from "./delivery-observations.ts";
import { prepareMessageReactions } from "./message-reactions.ts";
import { questionFeedback, type createQuestionReactions, type QuestionTurn } from "./question-reactions.ts";
import { behaviorCommunity, behaviorOverrides, mergeBehavior, type BehaviorConfig, type ChannelMetadata, type TranscriptStyle } from "./behavior.ts";
import { untilAborted } from "./abortable-wait.ts";
import { randomUUID } from "node:crypto";
import { chunkFluxerMarkdown } from "./markdown-chunks.ts";
import type { GetReplyOptions } from "openclaw/plugin-sdk/reply-runtime";
import type { ResolvedAgentRoute, RoutePeer } from "openclaw/plugin-sdk/routing";
import type { resolveStableChannelMessageIngress } from "openclaw/plugin-sdk/channel-ingress-runtime";
import { hasNativeHumanAuthor, messageTextLimit, type FluxerMessage, type FluxerReaction, type Transport } from "./transport.ts";
import { attachmentFailureNotice, attachmentLimitNotice, discardStoredAttachments, releaseStoredAttachments } from "./inbound-attachments.ts";
import { resolveAttachmentLimits, resolveOutboundAttachmentSettings } from "./attachment-limits.ts";
import type { StoredAttachment } from "./inbound-attachments.ts";
import { transcribeVoice, voiceNoteNotice, VoiceTranscriptionBusy } from "./inbound-voice.ts";
import type { VoiceTranscriber } from "./inbound-voice.ts";
import type { ReplyPayload } from "openclaw/plugin-sdk/reply-payload";
import { inspectVoiceWav, deliverVoicePayload, resolveVoiceMediaLoadTimeoutSeconds, voiceMediaOptions } from "./outbound-voice.ts";
import { deliverAttachmentPayload, attachmentMediaOptions, attachmentSources } from "./outbound-attachments.ts";
import { OutboundAttachmentError } from "./outbound-attachment-error.ts";
import { createStatusCard } from "./status-card.ts";
import type { AdoptDraft } from "./progress-draft.ts";
import { type ConfirmedFinalReply, type StatusToolPresentation } from "./status-summary.ts";
import { channel, targetPrefix, accountId, isNamedAccountId, requestedRoom } from "./identity.ts";
import { validPresence, type FluxerPresence } from "./presence.ts";
import { configurationProblems as errors } from "./account-errors.ts";

type CommandAuth = typeof import("openclaw/plugin-sdk/command-auth-native").resolveCommandAuthorizationAsync;
type ReadSessionEntry = typeof import("openclaw/plugin-sdk/session-store-runtime").getSessionEntryAsync;

export type FluxerMenuCommand = "model" | "think" | "reasoning" | "verbose";
export type MenuReply = {
  mode: "off" | "first" | "all";
  plan: ReturnType<typeof import("openclaw/plugin-sdk/reply-runtime").createReplyReferencePlanner>;
};
export type FluxerCommandSession = {
  menuReply?: MenuReply;
  scope?: "direct";
  channelId: string;
  userId: string;
  sessionKey: string;
  sessionId: string;
  lifecycleRevision?: string;
};
type CommandRoute = { agentId: string; sessionKey: string; matchedBy?: string };
type CommandCandidate = { name: FluxerMenuCommand | "status" | "stop" | "approve" | "btw"; body: string; hasArgs: boolean };
type CommandMessage = Pick<FluxerMessage, "channelId" | "guildId" | "senderId" | "id" | "senderIsBot">;
type CommandSender = { id: string; cfg: RoutingConfig; assertCurrent: () => void };
type CommandAdmission = { senderIsOwner?: boolean; sender: CommandSender; assertAuthorizedCurrent: () => void };
type CommandDeps = {
  authorize?: CommandAuth;
  readSession?: (ctx: any, route: CommandRoute) => ReturnType<ReadSessionEntry>;
  readConfig?: () => RoutingConfig | null | undefined;
};
export type FluxerMenuRequest = {
  replyToMode?: MenuReply["mode"];
  timeoutSeconds: number;
  name: FluxerMenuCommand;
  commandSenderId: string;
  message: FluxerMessage;
  route: CommandRoute;
  assertAuthorizedCurrent: () => void;
};
export type AdmittedFluxerTurn = {
  // Keep the literal input only for the active turn. Word boundaries of
  // unquoted community names are resolved against the live directory.
  roomRequest?: string | false;
  runId?: string;
  prepareQuestion?: () => Promise<QuestionTurn | undefined>;
  target: string; anchor: string; senderId: string; senderIsBot: boolean; requesterId: string;
  agentId: string; sessionKey: string;
};
export type FluxerCommandIngress = CommandDeps & {
  waiting?: Omit<import("./waiting-progress.ts").ProgressWait, "agentId" | "sessionKey">;
  questions?: ReturnType<typeof createQuestionReactions>;
  onMenu?: (request: FluxerMenuRequest) => Promise<boolean>;
  prepareQueuedDm?: (source: Pick<AdmittedFluxerTurn, "target" | "senderId" | "sessionKey" | "anchor" | "agentId"> & { linkAll: boolean }, payload: ReplyPayload) => ReplyPayload;
  watchApprovals?: ReturnType<typeof import("./approval-reactions.ts").createApprovalReactions>["watch"];
  onAdmittedDmDispatch?: (turn: AdmittedFluxerTurn) => (() => void) | undefined;
  onAdmittedCommunityDispatch?: (turn: AdmittedFluxerTurn) => (() => void) | undefined;
};

function isApprovalDecision(message: FluxerMessage, cfg: RoutingConfig, body: string) {
  if (message.senderIsBot || message.voiceMessage || message.inboundAttachments || message.stickers?.length ||
      cfg.commands?.text === false) return false;
  // The SDK's parseExecApprovalCommandText only recognizes ID-first prompt examples.
  // Classify standalone decisions for queueing; never rewrite or resolve them here.
  const pair = /^\/approve[ \t]+([a-z0-9][a-z0-9._:-]*)[ \t]+([a-z0-9][a-z0-9._:-]*)$/i.exec(body);
  const decision = /^(?:allow|once|allow-?once|always|allow-?always|deny|reject|block)$/i;
  return !!pair && (decision.test(pair[1]) || decision.test(pair[2]));
}

function parseMenuCommand(text: string): (CommandCandidate & { name: FluxerMenuCommand }) | undefined {
  // One bounded command, never concatenated native directives.
  const match = /^\/(model|think|reasoning|verbose)(?:[ \t]+([^\s/][^\s]*))?$/i.exec(text);
  if (!match) return;
  const name = match[1].toLowerCase() as FluxerMenuCommand;
  return { name, body: match[2] ? `/${name} ${match[2]}` : `/${name}`, hasArgs: !!match[2] };
}

function normalizedOrigin(origin: unknown) {
  return typeof origin === "string" ? URL.parse(origin)?.origin : undefined;
}

export function accountCommandScope(cfg: RoutingConfig, account: Account) {
  type AccountOrigin = { enabled?: boolean; origin?: unknown };
  const root = cfg.channels?.[channel] as (AccountOrigin & { accounts?: Record<string, AccountOrigin> }) | undefined;
  const configured = root?.accounts?.[account.accountId];
  const origin = normalizedOrigin(account.origin);
  // A stale event must not acquire a grant for an account whose origin changed.
  if (root?.enabled === false || normalizedOrigin(configured?.origin) !== origin ||
      (account.enabled && configured?.enabled !== true)) return;
  const accounts = Object.entries(root?.accounts ?? {})
    .filter(([id]) => isNamedAccountId(id)).map(([, config]) => config);
  // Disabling a configured bot must not silently restore bare grants on a different origin.
  const origins = new Set(accounts.map(config => normalizedOrigin(config?.origin)).filter(Boolean));
  return origins.size > 1 ? "qualified" : "raw";
}

// Only our live snapshot checks can identify this failure. SDK authorization
// and transport errors must retain their own handling.
class InboundConfigChangedError extends Error {
  reported = false;
}

function scopedSenderId(scope: "qualified" | "raw", account: Account, userId: string) {
  return scope === "qualified" ? `${account.accountId}:${userId}` : userId;
}

async function prepareInboundSender(
  ctx: any, senderId: string, deps?: CommandDeps, potentialCommand = true, preparedCfg?: RoutingConfig, launchCfg: RoutingConfig = ctx.cfg,
) {
  // Gateway account contexts retain their launch config. Read the published
  // snapshot even when it has already changed before this turn starts.
  let readConfig = () => launchCfg;
  if (deps?.readConfig) {
    const { readConfig: readSnapshot } = deps;
    readConfig = () => readSnapshot() ?? launchCfg;
  } else if (!deps?.authorize && (deps || potentialCommand)) {
    const { getRuntimeConfigSnapshot } = await import("openclaw/plugin-sdk/runtime-config-snapshot");
    readConfig = () => getRuntimeConfigSnapshot() ?? launchCfg;
  }
  const cfg = preparedCfg ?? readConfig();
  const scope = accountCommandScope(cfg, ctx.account);
  if (!scope) return;
  const textCommandsEnabled = cfg.commands?.text !== false;
  const sender: CommandSender = {
    cfg,
    id: scopedSenderId(scope, ctx.account, senderId),
    assertCurrent() {
      const current = readConfig();
      if (accountCommandScope(current, ctx.account) !== scope ||
          (potentialCommand && textCommandsEnabled && current.commands?.text === false)) {
        throw new InboundConfigChangedError("Fluxer command account scope changed; send a new request.");
      }
      // Core receives the prepared snapshot, including its command and owner
      // grants. Don't pass that snapshot through a reload at SDK handoff.
      if (current !== cfg) {
        throw new InboundConfigChangedError("Fluxer command configuration changed; send a new request.");
      }
    },
  };
  return sender;
}

type StopDetector = (
  text: string, cfg: RoutingConfig, route: CommandRoute | undefined, community: boolean,
  botUsername?: string,
) => boolean;

export async function loadFluxerStopDetector(): Promise<StopDetector> {
  const [{ isAbortRequestText }, { buildMentionRegexes }, { parseAgentSessionKey }, { normalizeCommandBody }] =
    await Promise.all([
      import("openclaw/plugin-sdk/command-primitives-runtime"),
      import("openclaw/plugin-sdk/channel-mention-gating"),
      import("openclaw/plugin-sdk/routing"),
      import("openclaw/plugin-sdk/command-auth-native"),
    ]);
  return (text, cfg, route, community, botUsername) => {
    const isStop = (body: string) => isAbortRequestText(body, { botUsername });
    const input = text.replace(/\r\n?/g, "\n");
    const agentId = (route?.sessionKey && parseAgentSessionKey(route.sessionKey)?.agentId) || route?.agentId;
    // The pinned SDKs expose the validated patterns, not Core's command
    // mention stripper. Command stripping is independent of mention gating.
    const mentions = community ? buildMentionRegexes(cfg, agentId).map(pattern =>
      new RegExp(pattern.source, pattern.flags + "g")) : undefined;
    const [fastAbortText, rawTriggerText, finalCommandText] = normalizeStopCommandText(input, mentions);
    if (isStop(fastAbortText)) return true;
    // Core's raw trigger handles phrases, not slash commands. The SDK's
    // abort predicate has the same phrase semantics for non-slash text.
    if (!rawTriggerText.startsWith("/") && isStop(rawTriggerText)) return true;
    return normalizeCommandBody(finalCommandText ?? rawTriggerText, { botUsername }) === "/stop";
  };
}

export function normalizeStopCommandText(text: string, mentions?: RegExp[]) {
  const stripMentions = (body: string) => {
    for (const mention of mentions ?? []) body = body.replace(mention, " ");
    const stripped = body.replace(/@[0-9+]{5,}/g, " ").trim();
    return stripped.startsWith("/") ? stripped : stripped.replace(/\s+/g, " ");
  };
  const stripped = mentions ? stripMentions(text) : text;
  const commandText = stripped.replaceAll("\\n", " ").trim();
  // Core fast abort keeps the original text for Fluxer's channel and
  // direct contexts. Only the later command stages strip mentions.
  return mentions ? [text, commandText, stripMentions(commandText)] as const : [text, commandText] as const;
}

async function authorizeTextCommand(
  ctx: any, message: CommandMessage, candidate: CommandCandidate, sender: CommandSender, authorize?: CommandAuth,
  chatType: "channel" | "direct" = "channel",
): Promise<CommandAdmission | undefined> {
  const { account } = ctx;
  const { cfg } = sender;
  if (message.senderIsBot !== false || cfg.commands?.text === false) return;
  const address = `${targetPrefix}${message.channelId}`;
  const resolve = authorize ?? (await import("openclaw/plugin-sdk/command-auth-native")).resolveCommandAuthorizationAsync;
  // Core owns grant selection (including its intentional wildcard and global fallback).
  const authority = await resolve({
    cfg, commandAuthorized: false,
    ctx: {
      Provider: channel, Surface: channel, OriginatingChannel: channel, AccountId: account.accountId,
      ChatType: chatType, From: address, To: address, SenderId: sender.id,
      CommandBody: candidate.body, CommandAuthorized: false,
    },
  });
  const assertAuthorizedCurrent = authority.assertAuthorizedCurrent;
  if (authority.providerId !== channel || !authority.isAuthorizedSender || typeof assertAuthorizedCurrent !== "function") return;
  return { sender, senderIsOwner: authority.senderIsOwner, assertAuthorizedCurrent() {
    sender.assertCurrent();
    assertAuthorizedCurrent();
  } };
}

async function couldBeNativeCommand(body: string, cfg: RoutingConfig) {
  if (body.startsWith("/")) return true;
  const { shouldComputeCommandAuthorized, normalizeCommandBody } = await import("openclaw/plugin-sdk/command-auth-native");
  if (shouldComputeCommandAuthorized(body, cfg)) return true;
  // Configured reset triggers need not start with a slash.
  const text = normalizeCommandBody(body.replaceAll("\n", " ")).toLowerCase();
  return cfg.session?.resetTriggers?.some(trigger => {
    const prefix = normalizeCommandBody(trigger).toLowerCase();
    return prefix && (text === prefix || (text.startsWith(prefix) && /\s/.test(text.charAt(prefix.length))));
  }) === true;
}

export async function readFluxerCommandSession(ctx: any, route: CommandRoute, read?: CommandDeps["readSession"]) {
  if (!route.sessionKey) return;
  if (read) return read(ctx, route);
  const sdk = await import("openclaw/plugin-sdk/session-store-runtime");
  return sdk.getSessionEntryAsync({
    agentId: route.agentId, sessionKey: route.sessionKey,
    storePath: sdk.resolveStorePath(ctx.cfg.session?.store, { agentId: route.agentId }),
    readConsistency: "latest",
  });
}

function sameCommandSession(found: Awaited<ReturnType<ReadSessionEntry>>, expected: FluxerCommandSession) {
  return found?.sessionId === expected.sessionId && found?.lifecycleRevision === expected.lifecycleRevision;
}

async function prepareMenuSelection(
  ctx: any, transport: Transport, reaction: FluxerReaction, expected: FluxerCommandSession,
  candidate: CommandCandidate, deps?: CommandDeps,
) {
  if (transport.signal.aborted || reaction.userId !== expected.userId || reaction.userId === transport.botId ||
      reaction.channelId !== expected.channelId || !isId(reaction.userId) || !isId(reaction.messageId) ||
      !expected.sessionId) return;
  // Only the stored menu can establish DM scope: a community reaction
  // can also arrive without a guild ID.
  const message: FluxerMessage = {
    id: reaction.messageId, scope: expected.scope, guildId: reaction.guildId, channelId: reaction.channelId,
    senderId: reaction.userId, senderIsBot: false, text: candidate.body, mentionedIds: [],
  };
  const peer = resolveInboundPeer(message);
  let direct: Awaited<ReturnType<typeof prepareDirectIngress>>;
  if (peer.kind === "direct") {
    if (reaction.guildId !== undefined) return;
    direct = await prepareDirectIngress(ctx, transport, message, () => {}, { issuePairingChallenge: false });
    if (!direct) return;
  } else if (!acceptsCommunitySender(ctx.account, reaction.channelId, reaction.userId) ||
      !acceptsCommunity(ctx.account, message.guildId) || !acceptsChannel(ctx.account, message.channelId)) return;
  const route = direct?.route ?? await resolveInboundRoute(ctx, peer, message, () => {});
  if (!route || route.sessionKey !== expected.sessionKey) return;
  const sender = await prepareInboundSender(ctx, message.senderId, deps);
  const admission = sender && await authorizeTextCommand(ctx, message, candidate, sender, deps?.authorize, peer.kind);
  if (!admission || transport.signal.aborted ||
      !sameCommandSession(await readFluxerCommandSession(ctx, route, deps?.readSession), expected) ||
      transport.signal.aborted) return;
  admission.assertAuthorizedCurrent();
  return { route, message, channelIngress: direct?.channelIngress, ...admission };
}

/** Authorize a reaction before showing another page or the model list. */
export async function recheckFluxerMenu(
  ctx: any, transport: Transport, reaction: FluxerReaction, expected: FluxerCommandSession,
  name: FluxerMenuCommand, deps?: CommandDeps,
) {
  const candidate = parseMenuCommand(`/${name}`);
  return candidate && prepareMenuSelection(ctx, transport, reaction, expected, candidate, deps);
}

/** Apply the selected native text command as the verified reactor, in the original conversation. */
export async function dispatchFluxerMenuSelection(
  ctx: any, transport: Transport, reaction: FluxerReaction, expected: FluxerCommandSession,
  body: string, log: ReturnType<typeof createLogger>, deps?: CommandDeps,
) {
  const candidate = parseMenuCommand(body);
  if (!candidate?.hasArgs) return false;
  const prepared = await prepareMenuSelection(ctx, transport, reaction, expected, candidate, deps);
  if (!prepared) return false;
  // Core owns the command transaction and reply. The lifecycle read is a
  // preflight, not a lock spanning core's independent session acquisition.
  const { route, message, sender, assertAuthorizedCurrent } = prepared;
  const isStop = deps?.authorize ? undefined : await loadFluxerStopDetector();
  const scoped = expected.menuReply
    ? { ...ctx, account: { ...ctx.account, replyToMode: expected.menuReply.mode } } : ctx;
  return await dispatchInboundTurn(scoped, transport, message, log, route,
    { body: candidate.body, mention: false, reply: false, requireMention: false },
    undefined, undefined, { sender, command: { candidate, assertAuthorizedCurrent }, isStop }, expected, deps, prepared.channelIngress) === true;
}

export { accountId };
export const textChunkLimit = messageTextLimit;
const levels = ["debug", "info", "warn", "error"] as const;
const maxPending = 32;
const recentLimit = 2048;
const dmPolicies = ["disabled", "pairing", "allowlist", "open"] as const;

export const isId = (value: unknown): value is string =>
  typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value);

export function listAccountIds(cfg: any) {
  const root = cfg?.channels?.[channel];
  return Object.keys(root?.accounts ?? {}).filter(isNamedAccountId).sort();
}

export function defaultAccountId(cfg: unknown) {
  const ids = listAccountIds(cfg);
  return ids.length === 1 ? ids[0] : accountId;
}

function transcriptStyle(value: unknown): TranscriptStyle {
  return value === "embed" || value === "text" ? value : "quote";
}

export function resolveAccount(cfg: any, _env = process.env, id = defaultAccountId(cfg)) {
  const root = cfg?.channels?.[channel];
  const raw = isNamedAccountId(id) && root?.accounts && Object.hasOwn(root.accounts, id)
    ? root.accounts[id] : undefined;
  const access = raw?.access;
  const dm = raw?.dm;
  const behaviorConfig: BehaviorConfig = {
    defaults: root?.behavior, account: raw?.behavior, channelTypes: raw?.channelTypes,
    dmDefaults: root?.dm?.behavior, dm: dm?.behavior, communities: raw?.communities,
  };
  const base = mergeBehavior(behaviorConfig.defaults, behaviorConfig.account);
  return {
    behaviorConfig,
    accountId: id,
    named: isNamedAccountId(id),
    enabled: root?.enabled !== false && raw?.enabled === true,
    origin: raw?.origin,
    guildIds: access?.communityIds as string[] | undefined,
    channelIds: access?.channelIds as string[] | undefined,
    channelAllowFrom: access?.channelAllowFrom as Record<string, string[]> | undefined,
    dmPolicy: dm?.policy === undefined ? "disabled" : dm.policy,
    allowFrom: dm?.allowFrom === undefined ? [] : dm.allowFrom,
    outboundDmRecipients: (dm?.outboundRecipients === undefined ? [] : dm.outboundRecipients) as string[],
    inboundRecovery: resolveRecovery(raw?.inboundRecovery),
    presence: raw?.presence as FluxerPresence | undefined,
    voiceCall: raw?.voiceCall as VoiceCallConfig | undefined,
    directory: {
      channels: raw?.directory?.channels === undefined || raw.directory.channels === true,
      dms: raw?.directory?.dms === undefined || raw.directory.dms === true,
      members: raw?.directory?.members === undefined || raw.directory.members === true,
    },
    requireMention: base.requireMention ?? true,
    botAllowFrom: (access?.bots?.allowFrom ?? []) as string[],
    botRequireMention: access?.bots?.requireMention ?? true,
    botLoop: access?.bots?.loopProtection,
    replyToMode: base.replyToMode,
    includeReplyContext: base.includeReplyContext ?? false,
    inboundAttachmentLimits: resolveAttachmentLimits(raw?.attachments?.inbound),
    outboundAttachmentSettings: resolveOutboundAttachmentSettings(raw?.attachments?.outbound),
    voiceMediaLoadTimeoutSeconds: resolveVoiceMediaLoadTimeoutSeconds(raw?.attachments?.voice?.loadTimeoutSeconds),
    captionedFinalText: base.captionedFinalText ?? false,
    showVoiceTranscript: base.showVoiceTranscript ?? (cfg?.tools?.media?.audio?.echoTranscript === true),
    showLiveTranscript: base.showLiveTranscript ?? false,
    voiceTranscriptReply: base.voiceTranscriptReply ?? false,
    liveVoiceOutput: base.liveVoiceOutput ?? "text",
    liveTranscriptStyle: transcriptStyle(base.liveTranscriptStyle),
    voiceTranscriptStyle: transcriptStyle(base.voiceTranscriptStyle),
    linkPreview: raw?.outbound?.linkPreview ?? false,
    // An explicit outbound veto wins over destination opt-ins. Omission does not.
    vetoLinkPreview: raw?.outbound?.linkPreview === false,
    agentId: raw?.agentId,
    logLevel: levels.includes(raw?.logLevel) ? raw.logLevel : "info",
    token: typeof raw?.token === "string" ? raw.token.trim() : undefined,
  };
}

export function resolveChannelAccount(cfg: unknown, id?: string | null) {
  return resolveAccount(cfg, process.env, id ?? undefined);
}

export type Account = ReturnType<typeof resolveAccount>;

const isIdList = (value: unknown): value is string[] => Array.isArray(value) && value.every(isId);

export function configurationError(account: Account) {
  if (account.origin == null || account.origin === "") return errors.missingOrigin.message;
  try {
    const parsed = new URL(account.origin);
    if (!/^https:\/\/[^/?#@]+\/?$/i.test(account.origin) ||
        parsed.protocol !== "https:" || parsed.username || parsed.password ||
        parsed.pathname !== "/" || parsed.search || parsed.hash) throw new Error();
  } catch {
    return errors.origin.message;
  }
  if (account.guildIds !== undefined && !isIdList(account.guildIds)) return errors.guildIds.message;
  if (account.channelIds !== undefined && !isIdList(account.channelIds)) return errors.channels.message;
  if (!dmPolicies.includes(account.dmPolicy) || !Array.isArray(account.allowFrom) ||
      !account.allowFrom.every((entry: unknown) => isId(entry) || (account.dmPolicy === "open" && entry === "*"))) {
    return errors.dmPolicy.message;
  }
  if (account.dmPolicy === "open" && !account.allowFrom.includes("*")) return errors.open.message;
  if (account.dmPolicy === "allowlist" && !account.allowFrom.length) return errors.allowlist.message;
  if (!isIdList(account.outboundDmRecipients)) return errors.outboundDmRecipients.message;
  if (account.channelAllowFrom !== undefined && (!account.channelAllowFrom ||
      Array.isArray(account.channelAllowFrom) || typeof account.channelAllowFrom !== "object" ||
      !Object.entries(account.channelAllowFrom).every(([id, senders]) => isId(id) && isIdList(senders)))) {
    return errors.channelAllowFrom.message;
  }
  if (!Array.isArray(account.botAllowFrom) || !account.botAllowFrom.every(isId) ||
      typeof account.botRequireMention !== "boolean" || typeof account.requireMention !== "boolean") {
    return errors.mention.message;
  }
  if (account.agentId !== undefined &&
      (typeof account.agentId !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(account.agentId))) {
    return errors.agentId.message;
  }
  if (!account.inboundRecovery) return errors.inboundRecovery.message;
  if (account.presence !== undefined && !validPresence(account.presence)) return errors.presence.message;
  if (typeof account.linkPreview !== "boolean") return errors.linkPreview.message;
  if (account.replyToMode !== undefined && !["off", "first", "all"].includes(account.replyToMode)) {
    return errors.replyToMode.message;
  }
  if (typeof account.includeReplyContext !== "boolean") return errors.includeReplyContext.message;
  if (!account.inboundAttachmentLimits) {
    return errors.inboundAttachments.message;
  }
  if (!account.outboundAttachmentSettings) {
    return errors.outboundAttachments.message;
  }
  if (account.voiceMediaLoadTimeoutSeconds === undefined) {
    return errors.voiceMediaLoadTimeoutSeconds.message;
  }
  if (typeof account.captionedFinalText !== "boolean") return errors.captionedFinalText.message;
  if (!account.token) return errors.namedToken.message;
}

export function createLogger(ctx: any) {
  return (level: typeof levels[number], event: string, details?: { correlation?: string; elapsedMs?: number } & Partial<FailureFields>) => {
    if (levels.indexOf(level) < levels.indexOf(ctx.account.logLevel)) return;
    const reason = event === "inbound_config_changed" ? "config_changed" : details?.reason;
    const line = JSON.stringify({ timestamp: new Date().toISOString(), level, service: channel, ...(details?.correlation
      ? { correlation: details.correlation, elapsedMs: details.elapsedMs } : { accountId: ctx.account.accountId }),
      inputKind: details?.inputKind, stage: details?.stage, reason,
      source: reason && failureSource(reason), event });
    ctx.log?.[level]?.(line);
  };
}

export function acceptsChannel(account: Account, id: string) {
  return isId(id) && (account.channelIds === undefined || account.channelIds.includes(id));
}

export function acceptsCommunity(account: Account, id: unknown) {
  return isId(id) && (account.guildIds === undefined || account.guildIds.includes(id));
}

export function acceptsCommunitySender(account: Account, channelId: string, senderId: string) {
  const allowedSenders = account.channelAllowFrom?.[channelId];
  return allowedSenders === undefined || allowedSenders.includes(senderId);
}

type BehaviorTarget = Pick<FluxerMessage, "scope" | "guildId" | "channelId" | "thread">;

export function inboundBehavior(account: Account, message: BehaviorTarget, metadata?: ChannelMetadata) {
  const direct = message.scope === "direct";
  return behaviorOverrides(account.behaviorConfig, {
    direct, guildId: direct ? undefined : message.guildId, channelId: message.channelId, parentId: message.thread?.parentId, metadata,
  });
}

export function inboundTrigger(message: FluxerMessage, account: Account, botId: string,
  privateVisibility: "pending" | "private" | "unknown" = "unknown",
  metadata?: ChannelMetadata, purpose?: "stop",
) {
  if (message.publicThread && !acceptsThreadParent(account, message)) return;
  return triggerCandidate(message, account, botId, privateVisibility, metadata, purpose);
}

function isBareCommunityStop(message: FluxerMessage) {
  return message.scope !== "direct" && plainText(message) && !message.mentionedIds.length &&
    message.text.trim().toLowerCase() === "/stop";
}

// For pre-admission only: a thread's parent may still be unknown. Never
// dispatch on this result without verifying the parent and its permissions.
function triggerCandidate(message: FluxerMessage, account: Account, botId: string,
  privateVisibility: "pending" | "private" | "unknown", metadata?: ChannelMetadata, purpose?: "stop",
) {
  const direct = message.scope === "direct";
  if (!isId(botId) || !isId(message.id) || !isId(message.senderId) ||
      !isId(message.channelId) || typeof message.senderIsBot !== "boolean" || message.senderId === botId) return;
  if (message.senderIsBot && !account.botAllowFrom.includes(message.senderId)) return;
  if (direct) {
    if (message.guildId !== undefined || account.dmPolicy === "disabled") return;
  } else if (!acceptsCommunity(account, message.guildId) ||
      (!message.publicThread && !acceptsChannel(account, message.channelId))) return;
  if (!direct && !acceptsCommunitySender(account, message.channelId, message.senderId)) return;
  const mention = message.mentionedIds.includes(botId);
  const reply = isId(message.referenceId) && message.referencedAuthorId === botId;
  const behavior = inboundBehavior(account, message, metadata);
  const community = direct ? undefined : behaviorCommunity(account.behaviorConfig, message.guildId);
  const pendingBehavior = privateVisibility === "pending" && !direct &&
    (account.behaviorConfig.channelTypes?.privateText?.behavior?.requireMention === false ||
      Object.values(community?.channelTypes ?? {}).some(value => value?.behavior?.requireMention === false) ||
      Object.values(community?.categories ?? {}).some(value => value?.behavior?.requireMention === false) ||
      (message.publicThread && !message.thread &&
        Object.values(community?.channels ?? {}).some(value => value?.behavior?.requireMention === false)));
  const requireMention = !direct && (message.senderIsBot ? account.botRequireMention :
    behavior.requireMention ?? account.requireMention);
  const needsPrivateVisibility = requireMention && !mention && !reply && !message.senderIsBot &&
    pendingBehavior;
  if (requireMention && !mention && !reply && !(needsPrivateVisibility && privateVisibility === "pending") &&
      !(purpose === "stop" && isBareCommunityStop(message))) return;
  const body = message.text.replaceAll(`<@${botId}>`, "").replaceAll(`<@!${botId}>`, "").trim();
  const inbound = message.inboundAttachments;
  return body || message.stickers?.length || inbound?.attachments.length || inbound?.failures.size || inbound?.limitViolation || message.voiceMessage
    ? { body, mention, reply, requireMention, ...(Object.keys(behavior).length ? { behavior } : {}), ...(needsPrivateVisibility ? { needsPrivateVisibility: true } : {}) } : undefined;
}

// Cheap filtering can run before enqueue. Admission and dispatch each check
// visibility, so queued messages cannot rely on stale permissions.
export async function resolveInboundTrigger(message: FluxerMessage, account: Account, transport: Transport,
  recheck?: { log: ReturnType<typeof createLogger>; diagnostic: InboundDiagnostic; handoff?: boolean },
  purpose?: "stop",
) {
  if (message.publicThread) {
    if (message.scope || !acceptsCommunity(account, message.guildId) || message.senderId === transport.botId ||
        (message.senderIsBot && !account.botAllowFrom.includes(message.senderId)) ||
        !acceptsCommunitySender(account, message.channelId, message.senderId)) return;
    const thread = await transport.inspectThread?.(message);
    if (!thread || transport.signal.aborted) return;
    message.thread ??= thread;
    if (!acceptsThreadParent(account, message)) return;
  }
  const candidate = inboundTrigger(message, account, transport.botId, "pending", undefined, purpose);
  if (!candidate || !message.guildId || message.scope === "direct") return candidate;
  const community = behaviorCommunity(account.behaviorConfig, message.guildId);
  const classifyText = !!(account.behaviorConfig.channelTypes?.privateText ||
    community?.channelTypes?.text || community?.channelTypes?.privateText);
  // Keep the text visibility recheck. An explicit mention does not need
  // a category or voice exemption to qualify at final handoff.
  if (!message.thread && !classifyText && (recheck?.handoff && candidate.mention ||
      (!community?.channelTypes?.voice && !community?.categories))) return candidate;
  if (transport.signal.aborted) return;
  const metadata = await transport.resolveCommunityChannelMetadata?.(message.thread?.parentId ?? message.channelId, message.guildId, classifyText);
  if (message.thread && (metadata?.kind !== "text" || (classifyText && !metadata.textVisibility))) return;
  if (transport.signal.aborted) return;
  const trigger = inboundTrigger(message, account, transport.botId, "unknown", metadata, purpose);
  // Only warn for an admitted turn that lost its mention exemption without
  // a conclusive lookup. Ordinary chatter and confirmed denials stay quiet.
  if (!trigger && candidate.needsPrivateVisibility && recheck &&
      (!metadata || (classifyText && metadata.kind === "text" && !metadata.textVisibility))) {
    recheck.log("warn", "inbound_channel_metadata_unavailable", recheck.diagnostic.fields("unavailable"));
  }
  return trigger;
}

// Private to the queue boundary; standalone callers still receive the original error.
class ReportedQueueDispatchError extends Error {}

export function createQueue<T extends { id: string } = FluxerMessage>(
  signal: AbortSignal,
  consume: (message: T, diagnostic: InboundDiagnostic) => Promise<void | "retry">,
  report: (level: "warn" | "error", event: string, details?: FailureFields) => void,
  { rememberDropped = false, mode = "serial", onQueued }: { rememberDropped?: boolean } & (
    { mode?: "serial" | "control"; onQueued?: never } |
    { mode: "dispatch"; onQueued: (message: T) => boolean }
  ) = {},
) {
  const waiting: T[] = [];
  const seen = new Set<string>();
  // Keep outstanding IDs protected even if unrelated chats cycle the recent window.
  const running = new Set<string>();
  async function run(message: T) {
    running.add(message.id);
    const diagnostic = new InboundDiagnostic();
    try {
      if (await consume(message, diagnostic) === "retry") seen.delete(message.id);
    } catch (error) {
      if (signal.aborted || error instanceof ReportedQueueDispatchError) return;
      if (error instanceof InboundConfigChangedError) {
        if (!error.reported) report("error", "inbound_config_changed");
      } else report("error", "inbound_dispatch_failed", diagnostic.fields(failureReason(error)));
    } finally {
      running.delete(message.id);
      if (signal.aborted) waiting.length = 0;
      else if (waiting.length) void run(waiting.shift()!);
    }
  }
  function remember(id: string) {
    seen.add(id);
    if (seen.size > recentLimit) seen.delete(seen.values().next().value!);
  }
  return (message: T) => {
    if (signal.aborted) return "aborted";
    if (running.has(message.id) || seen.has(message.id)) return "duplicate";
    // Ordinary dispatch reserves its two-phase budget after dedupe, before
    // remembering the ID or starting any asynchronous work.
    if (mode !== "dispatch" && running.size + waiting.length >= maxPending + 1) {
      if (rememberDropped) remember(message.id);
      report("warn", "inbound_queue_full");
      return "full";
    }
    if (onQueued && !onQueued(message)) return "full";
    remember(message.id);
    if (mode !== "serial" || !running.size) void run(message);
    else waiting.push(message);
    return "queued";
  };
}

function startTyping(
  sdk: typeof import("openclaw/plugin-sdk/channel-outbound"),
  transport: Transport, target: string, log: ReturnType<typeof createLogger>,
) {
  const loop = sdk.createTypingKeepaliveLoop({
    intervalMs: 7000,
    async onTick() {
      try {
        await transport.typing(target);
      } catch {
        log("debug", "typing_failed");
      }
    },
  });
  // start() only schedules renewals. Share the in-flight guard from the first signal.
  void loop.tick();
  loop.start();
  return loop.stop;
}

async function resolveAutomaticReplyPlan(account: Account, startId: string) {
  // Unset is not "all": legacy media continuations are ordinary posts.
  if (account.replyToMode === undefined) return;
  const { createReplyReferencePlanner } = await import("openclaw/plugin-sdk/reply-runtime");
  return createReplyReferencePlanner({ replyToMode: account.replyToMode, startId });
}

type RoutingConfig = Parameters<typeof import("openclaw/plugin-sdk/routing").resolveAgentRoute>[0]["cfg"];

export async function accountConversationSessionKey(cfg: RoutingConfig, account: Account, agentId: string, channelId: string) {
  const { buildAgentSessionKey } = await import("openclaw/plugin-sdk/routing");
  // Binding resolution always sees the real platform peer. Only the session
  // identity is qualified; otherwise Core can share history between two bots.
  return buildAgentSessionKey({
    agentId, mainKey: cfg.session?.mainKey, channel, accountId: account.accountId,
    peer: { kind: "channel", id: `${account.accountId}-${channelId}` },
    groupScope: "per-group",
  });
}

async function resolveReferencedText(message: FluxerMessage, account: Account, botId: string) {
  const { referenceId, referencedAuthorId, referencedText } = message;
  if (!account.includeReplyContext || !referencedText || !isId(referenceId) || !isId(referencedAuthorId)) return;
  // Same-conversation human messages are in scope. Do not let replies surface
  // otherwise unadmitted bots' text; our own bot's posts are also in scope.
  if (referencedText.authorIsBot && referencedAuthorId !== botId && !account.botAllowFrom.includes(referencedAuthorId)) return;
  const { truncateSanitizedExternalContent } = await import("openclaw/plugin-sdk/security-runtime");
  const { text } = truncateSanitizedExternalContent(referencedText.content.trim(), 2_000);
  if (text.trim()) return { id: referenceId, body: text };
}

function resolveInboundPeer(message: FluxerMessage): RoutePeer & { kind: "channel" | "direct" } {
  return message.scope === "direct"
    ? { kind: "direct", id: message.senderId }
    : { kind: "channel", id: message.channelId };
}

type RouteContext = Pick<FluxerMessage, "guildId" | "thread" | "voiceMessage">;

function resolveBaseInboundRoute(ctx: any, peer: RoutePeer, message: RouteContext): ResolvedAgentRoute {
  const { cfg, account, channelRuntime: runtime } = ctx;
  return runtime.routing.resolveAgentRoute({
    ...(message.thread ? { parentPeer: { kind: "channel", id: message.thread.parentId } } : {}),
    cfg, channel, accountId: account.accountId, peer, ...(peer.kind === "direct" ? {} : { guildId: message.guildId }),
  });
}

async function resolveInboundRoute(
  ctx: any, peer: RoutePeer, message: RouteContext, log: ReturnType<typeof createLogger>,
): Promise<ResolvedAgentRoute | undefined> {
  const { cfg, account } = ctx;
  const route = resolveBaseInboundRoute(ctx, peer, message);
  if (!acceptsAgentBinding(account, route) ||
      (message.voiceMessage?.live && account.voiceCall?.agentId !== route.agentId)) {
    log("warn", "agent_binding_missing_or_mismatched");
    return;
  }
  const link = message.voiceMessage?.live?.linked;
  if (link) {
    link.check();
    return { ...route, sessionKey: link.sessionKey };
  }
  if (peer.kind !== "direct") return { ...route,
    sessionKey: await accountConversationSessionKey(cfg, account, route.agentId,
      message.thread ? threadPeerId(peer.id, message.thread) : peer.id),
  };
  return scopeDirectRoute(cfg, account, route, peer);
}

// A fallback agent only makes an unbound lookup deterministic; it never
// grants delivery. Use the same binding and scoping rules as inbound dispatch.
export async function boundDirectRoute(cfg: RoutingConfig, account: Account, senderId: string, defaultAgentId?: string) {
  const { resolveAgentRoute } = await import("openclaw/plugin-sdk/routing");
  const peer = { kind: "direct" as const, id: senderId };
  const route = resolveAgentRoute({ cfg, channel, accountId: account.accountId, peer,
    defaultAgentId: defaultAgentId ?? account.agentId ?? "main" });
  if (!acceptsAgentBinding(account, route)) return;
  return scopeDirectRoute(cfg, account, route, peer);
}

export function acceptsAgentBinding(account: Account, route: ResolvedAgentRoute) {
  return route.matchedBy?.startsWith("binding.") && (account.agentId === undefined || account.agentId === route.agentId);
}

export async function scopeDirectRoute(cfg: RoutingConfig, account: Account, route: ResolvedAgentRoute, peer: RoutePeer) {
  // Keep the account and participant in the session key from admission onward.
  const { buildAgentSessionKey, deriveLastRoutePolicy } = await import("openclaw/plugin-sdk/routing");
  const dmScope = "per-account-channel-peer" as const;
  const sessionKey = buildAgentSessionKey({
    agentId: route.agentId, mainKey: cfg.session?.mainKey, channel,
    accountId: account.accountId, peer, dmScope, identityLinks: cfg.session?.identityLinks,
  });
  return { ...route, dmScope, sessionKey, lastRoutePolicy: deriveLastRoutePolicy({ sessionKey, mainSessionKey: route.mainSessionKey }) };
}

async function prepareDirectIngress(
  ctx: any, transport: Transport, message: FluxerMessage, log: ReturnType<typeof createLogger>,
  { issuePairingChallenge = true, abortSignal = transport.signal } = {},
) {
  const { account, channelRuntime: runtime, cfg } = ctx;
  const accountId = account.accountId;
  const route = await resolveInboundRoute(ctx, resolveInboundPeer(message), message, log);
  if (!route || abortSignal.aborted) return;
  // Resolve before any contact, media processing, or agent dispatch.
  const channelIngress: Awaited<ReturnType<typeof resolveStableChannelMessageIngress>> = await runtime.inbound.ingress.resolveStable({
    cfg, channelId: channel, accountId, dmPolicy: account.dmPolicy, allowFrom: account.allowFrom,
    useDefaultPairingStore: true,
    // DM admission always uses raw IDs. Never attest a bare ID when
    // OpenClaw receives an account-qualified command sender.
    ...(hasNativeHumanAuthor(message) && accountCommandScope(cfg, account) === "raw"
      ? { identity: { authentication: "verified" } } : {}),
    subject: { stableId: message.senderId },
    conversation: { kind: "direct", id: message.channelId },
    contextBinding: {
      agentId: route.agentId, sessionKey: route.sessionKey, messageId: message.id,
      nativeChannelId: message.channelId, inboundEventKind: "user_request",
    },
  });
  if (abortSignal.aborted) return;
  if (channelIngress.ingress.admission !== "dispatch") {
    if (!message.senderIsBot && issuePairingChallenge && channelIngress.ingress.admission === "pairing-required") {
      const { createChannelPairingChallengeIssuer } = await import("openclaw/plugin-sdk/channel-pairing");
      abortSignal.throwIfAborted();
      const issue = createChannelPairingChallengeIssuer({
        channel, accountId,
        upsertPairingRequest: input => runtime.pairing.upsertPairingRequest({ ...input, channel, accountId }),
      });
      await issue({
        senderId: message.senderId,
        senderIdLine: `Your Fluxer user ID: ${message.senderId}`,
        sendPairingReply: async text => { await transport.send(message.channelId, text, undefined, { signal: abortSignal }); },
        onReplyError: () => { if (!abortSignal.aborted) log("warn", "dm_pairing_reply_failed"); },
      });
    }
    return;
  }
  if (message.senderIsBot && (!account.botAllowFrom.includes(message.senderId) ||
      !await transport.isDirectConversation(message.channelId, message.senderId, abortSignal) || abortSignal.aborted)) return;
  return { route, channelIngress };
}

// Take a fresh snapshot at admission and again at dequeue. A reload must
// not mix launch-time filters, routes or DM proofs with live dispatch config.
function inboundSnapshotContext(ctx: any, cfg: RoutingConfig, recheckAccount = false) {
  if (!recheckAccount && cfg === ctx.cfg) return ctx;
  const account = resolveChannelAccount(cfg, ctx.account.accountId);
  if (!account.enabled || account.origin !== ctx.account.origin || account.token !== ctx.account.token ||
      configurationError(account)) return;
  return { ...ctx, cfg, account };
}

// Reactions do not pass through the inbound message queue. Apply the same
// account and community filters before passing an actual participant to Core.
function questionParticipants(cfg: RoutingConfig, account: Account, transport: Transport,
  channelId: string, guildId: string | undefined) {
  const scope = accountCommandScope(cfg, account);
  if (!scope || !guildId || !acceptsCommunity(account, guildId) || !acceptsChannel(account, channelId)) return;
  return async (userId: string) => {
    if (!isId(userId) || !acceptsCommunitySender(account, channelId, userId) ||
        !await transport.isHumanReviewer(channelId, guildId, userId)) return;
    return scopedSenderId(scope, account, userId);
  };
}

// A queued user turn has a requester; a background session event may not.
// Pin the verified channel and session generation without inventing a user.
export async function prepareRoutedQuestionTurn(ctx: any, transport: Transport, log: ReturnType<typeof createLogger>,
  channelId: string, guildId: string, senderId: string | undefined, sessionKey: string, signal: AbortSignal) {
  const { getRuntimeConfigSnapshot } = await import("openclaw/plugin-sdk/runtime-config-snapshot");
  const config = () => getRuntimeConfigSnapshot() ?? ctx.cfg;
  const cfg = config();
  const current = inboundSnapshotContext(ctx, cfg, true);
  if (!current || signal.aborted) return;
  const { account } = current;
  const resolveParticipant = questionParticipants(cfg, account, transport, channelId, guildId);
  if (!resolveParticipant) return;
  const route = await resolveInboundRoute(current, { kind: "channel", id: channelId }, { guildId }, () => {});
  if (!route || route.sessionKey !== sessionKey || signal.aborted) return;
  const entry = await readFluxerCommandSession(current, route);
  if (!entry?.sessionId) return;
  const userId = senderId?.split(":").at(-1);
  if (senderId !== undefined && (!userId || await resolveParticipant(userId) !== senderId)) return;
  if (signal.aborted || cfg !== config()) return;
  const message = { channelId, guildId, senderId: userId };
  const { sessionId, lifecycleRevision } = entry;
  return {
    cfg, accountId: account.accountId, senderId, sessionKey, message, signal, resolveParticipant,
    async authorize() {
      if (signal.aborted) return false;
      const latest = cfg === config() ? await readFluxerCommandSession(current, route) : undefined;
      if (signal.aborted) return false;
      if (latest?.sessionId !== sessionId || latest.lifecycleRevision !== lifecycleRevision || cfg !== config()) {
        log("warn", "question_session_changed");
        return false;
      }
      return true;
    },
  };
}

// Reuse text command admission without manufacturing an inbound chat turn.
// The delivery receipt fixes the conversation, never the reacting identity.
export async function prepareApprovalActor(ctx: any, cfg: RoutingConfig, transport: Transport,
  event: FluxerReaction, sessionKey: string, body: string) {
  const current = inboundSnapshotContext(ctx, cfg, true);
  if (!current || transport.signal.aborted || cfg.commands?.text === false) return;
  const { channelId, guildId, userId } = event;
  const message: FluxerMessage = {
    id: event.messageId, channelId, guildId, scope: guildId ? undefined : "direct",
    senderId: userId, senderIsBot: false, text: body, mentionedIds: [],
  };
  if (!isApprovalDecision(message, cfg, body)) return;
  const peer = resolveInboundPeer(message);
  const account = current.account;
  if (guildId && (!acceptsCommunity(account, guildId) || !acceptsChannel(account, channelId) ||
      !acceptsCommunitySender(account, channelId, userId))) return;
  const route = guildId ? await resolveInboundRoute(current, peer, message, () => {}) :
    (await prepareDirectIngress(current, transport, message, () => {}, { issuePairingChallenge: false }))?.route;
  if (!route || route.sessionKey !== sessionKey || transport.signal.aborted) return;
  const sender = await prepareInboundSender(current, userId, undefined, true, cfg, ctx.cfg);
  const admission = sender && await authorizeTextCommand(current, message,
    { name: "approve", body, hasArgs: true }, sender, undefined, peer.kind);
  if (!admission?.senderIsOwner || transport.signal.aborted) return;
  admission.assertAuthorizedCurrent();
  if (!await transport.isHumanReviewer(channelId, guildId, userId)) return;
  return admission;
}

type Admission = Parameters<typeof import("openclaw/plugin-sdk/channel-outbound").bindIngressLifecycleToReplyOptions>[0];

type StopTarget = {
  claim(): void; owns(): boolean; release(): void;
  bindRequest(turn: AdmittedFluxerTurn): () => void;
  watchCard(visible: () => boolean): void;
  hasVisibleCard(): boolean;
};

type TurnReservation = {
  admission: Admission;
  handoff: () => void;
  route: CommandRoute;
  tails: Map<string, Promise<void>>;
};

function conversationKey(message: FluxerMessage) {
  return (message.scope ?? "channel") + ":" + message.channelId;
}

function sameRoute(a: CommandRoute, b: CommandRoute) {
  return a.agentId === b.agentId && a.sessionKey === b.sessionKey;
}

export function createInboundQueue(
  ctx: any, transport: Transport, log: ReturnType<typeof createLogger>,
  isStop: StopDetector,
  allowBot?: (channelId: string, senderId: string) => boolean,
  toolPresentation?: (name: string) => StatusToolPresentation | undefined,
  commands?: FluxerCommandIngress,
  transcriber?: VoiceTranscriber,
  recovery?: IngressRecovery,
) {
  // Only an active turn from this bot and native conversation is a stop target.
  // Explicit DM scopes or identity links can still share a session key.
  type ActiveTurn = { request?: AdmittedFluxerTurn; message: FluxerMessage; route: CommandRoute; stop: () => boolean; cardVisible?: () => boolean };
  // These are stop handles, not scheduled work. An earlier run can finish
  // while the next input is still downloading media for this conversation.
  const active = new Map<string, ActiveTurn[]>();
  const currentTurn = (message: FluxerMessage) => active.get(conversationKey(message))?.[0];
  const tails = new Map<string, Promise<void>>();
  transport.signal.addEventListener("abort", () => {
    tails.clear();
    active.clear();
  }, { once: true });
  // A slow question can outlast the previous playout. A queued voice note
  // must wait for that read rather than fail the per-account busy check.
  const reading = new Set<Promise<unknown>>();
  const trackRead = (read: Promise<unknown>) => {
    reading.add(read);
    void read.then(() => reading.delete(read));
  };
  async function consume(message: FluxerMessage, diagnostic: InboundDiagnostic, approval = false, reserved?: TurnReservation, binding?: string) {
    diagnostic.begin(message, "admission");
    if (message.voiceMessage && !message.voiceMessage.live && reading.size) {
      await untilAborted(transport.signal, () => Promise.all(reading));
    }
    // Pairing approval may have been revoked while this DM waited to run.
    // Recheck with the SDK before media or dispatch; only admission can issue a challenge.
    const current = inboundSnapshotContext(ctx, commands?.readConfig?.() ?? ctx.cfg, approval || binding !== undefined);
    if (!current || (approval && current.cfg.commands?.text === false)) return;
    if (binding !== undefined && !current.account.inboundRecovery?.enabled) return;
    const direct = message.scope === "direct"
      ? await prepareDirectIngress(current, transport, message, log, { issuePairingChallenge: false })
      : undefined;
    if (approval) {
      // Don't install a new stop target, reply scope, or status card over the waiting turn.
      return dispatchPreparedInbound(current, transport, message, log, undefined, undefined, undefined,
        direct, { readConfig: commands?.readConfig, authorize: commands?.authorize }, undefined, isStop, ctx.cfg, diagnostic);
    }
    await dispatchPreparedInbound(current, transport, message, log, allowBot, transcriber, toolPresentation, direct, commands,
      (route, stop) => {
        const current: ActiveTurn = { message, route, stop };
        const key = conversationKey(message);
        const others = () => active.get(key)?.filter(turn => turn !== current) ?? [];
        active.set(key, [...(active.get(key) ?? []), current]);
        return {
          claim: () => active.set(key, [current, ...others()]),
          owns: () => currentTurn(message) === current,
          bindRequest(request) {
            current.request = request;
            const owner = currentTurn(message);
            // Only a confirmed steer may change the existing request, never
            // a queued follow-up or a later run in the same conversation.
            return () => {
              if (!owner?.request || owner === current || currentTurn(message) !== owner ||
                  !sameRoute(owner.route, route) || request.roomRequest === undefined) return;
              const original = owner.request;
              original.roomRequest = !request.senderIsBot && original.senderId === request.senderId &&
                original.requesterId === request.requesterId ? request.roomRequest : false;
            };
          },
          // Visibility only suppresses redundant feedback; it never grants ownership.
          watchCard(visible) { current.cardVisible = visible; },
          hasVisibleCard: () => active.get(key)?.some(turn => turn.cardVisible?.()) ?? false,
          release() {
            const remaining = others();
            if (remaining.length) active.set(key, remaining);
            else active.delete(key);
          },
        };
      }, isStop, ctx.cfg, diagnostic, reserved, binding === undefined ? undefined : async (body, route) =>
        bindingDigest(route) === binding && await ordinary(message, current.cfg, body, route));
  }
  async function ordinary(message: FluxerMessage, cfg: RoutingConfig, body: string, route: CommandRoute) {
    return plainText(message) && !body.includes("/") && !body.startsWith("!") &&
      !isStop(body, cfg, route, message.scope !== "direct") &&
      (!cfg.session?.resetTriggers?.length || !await couldBeNativeCommand(body, cfg));
  }
  async function mayRead(message: FluxerMessage, binding: string, abortSignal: AbortSignal) {
    const current = inboundSnapshotContext(ctx, commands?.readConfig?.() ?? ctx.cfg, true);
    if (!current?.account.inboundRecovery?.enabled || abortSignal.aborted) return false;
    const { account } = current;
    if (message.scope === "direct" ? account.dmPolicy === "disabled" :
      !acceptsCommunity(account, message.guildId) || !acceptsChannel(account, message.channelId) ||
      !acceptsCommunitySender(account, message.channelId, message.senderId)) return false;
    const route = message.scope === "direct"
      ? (await prepareDirectIngress(current, transport, message, log, { issuePairingChallenge: false, abortSignal }))?.route
      : await resolveInboundRoute(current, resolveInboundPeer(message), message, log);
    return !!route && bindingDigest(route) === binding && (commands?.readConfig?.() ?? ctx.cfg) === current.cfg;
  }
  type Question = ReturnType<NonNullable<FluxerCommandIngress["questions"]>["standalone"]>;
  type Slot = { id: string; lease?: DispatchLease; directRoute?: CommandRoute; restored?: FluxerMessage; message?: FluxerMessage; cfg?: RoutingConfig; body?: string;
    question?: Question;
    admission?: Promise<"volatile" | "persistent" | "skip"> };
  let admissions = Promise.resolve();
  async function admit(slot: Slot, store: IngressRecovery) {
    const { message, cfg, body } = slot;
    if (!message || message.publicThread || !cfg || !body || !plainText(message)) return "volatile";
    const current = inboundSnapshotContext(ctx, cfg, true);
    if (!current?.account.inboundRecovery?.enabled || transport.signal.aborted) return "skip";
    const route = await resolveInboundRoute(current, resolveInboundPeer(message), message, log);
    if (!route) return "skip";
    if (!await ordinary(message, cfg, body, route)) return "volatile";
    const accepted = await store.persist(message, bindingDigest(route), () => {
      if ((commands?.readConfig?.() ?? ctx.cfg) !== cfg) throw new InboundConfigChangedError();
    });
    return accepted ? "persistent" : "skip";
  }
  // Register both scheduling keys before the next slot. Never wait for
  // a previous turn or storage write while registering an unrelated chat.
  type Intake = { run: (admission: Admission) => Promise<void>; completion?: Promise<void> };
  async function createIntake() {
    const { createChannelInboundDebouncer } = await import("openclaw/plugin-sdk/channel-inbound");
    return createChannelInboundDebouncer<Intake>({
      cfg: ctx.cfg, channel, debounceMsOverride: 0,
      // enqueueKeyedTask already orders BOTH keys. Use the SDK flush for
      // adoption, not a second single-key queue or a text batching window.
      buildKey: () => undefined,
      onFlush([item], createFlush) {
        const flush = createFlush({ lifecycle: { abortSignal: transport.signal }, dispatch: item.run });
        item.completion = flush.completion;
        return flush;
      },
    }).debouncer;
  }
  let intake: ReturnType<typeof createIntake> | undefined;
  let registering = Promise.resolve();
  let taking = Promise.resolve();
  const reserve = createDispatchBudget();
  let nextWarning = 0;
  const dispatch = createQueue<Slot>(transport.signal, async (slot, diagnostic) => {
    const registration = registering.then(async () => {
      const message = slot.message ?? slot.restored;
      if (!message || transport.signal.aborted) return;
      diagnostic.begin(message, "routing");
      const current = inboundSnapshotContext(ctx, commands?.readConfig?.() ?? ctx.cfg);
      if (!current) return;
      const { enqueueKeyedTask } = await import("openclaw/plugin-sdk/keyed-async-queue");
      const route = await resolveInboundRoute(current, resolveInboundPeer(message), message, log);
      if (!route || transport.signal.aborted) return;
      // Start resolution before waiting on the asking turn. Preserve this
      // slot's order and dedupe if it needs ordinary, freshly authorized dispatch.
      const question = slot.question && slot.body && !await couldBeNativeCommand(slot.body, current.cfg)
        ? slot.question(slot.body, route.sessionKey).catch(error => {
          log("warn", "question_answer_failed", { reason: failureReason(error) });
        }) : undefined;
      const keys = [conversationKey(message), JSON.stringify([route.agentId, route.sessionKey])];
      const sdk = await (intake ??= createIntake());
      const item: Intake = {
        async run(admission) {
          const mode = slot.admission && await slot.admission;
          if (mode === "skip" || transport.signal.aborted) return;
          const reserved = { route, tails, admission, handoff() { slot.lease!.handoff(); refill(); } };
          if (recovery && (!slot.message || mode === "persistent")) {
            // One shared SDK drain: never overlap its passes. Complete a
            // claim only when this conversation can actually start the turn.
            const claim = taking.then(() => recovery.take(slot.id, mayRead, slot.message));
            taking = claim.then(() => {}, () => {});
            const ready = await claim;
            if (ready && !transport.signal.aborted) await consume(ready.message, diagnostic, false, reserved, ready.binding);
          } else if (slot.message) await consume(slot.message, diagnostic, false, reserved);
        },
      };
      // Only admission holds the keys. Completion still owns the lease,
      // duplicate protection, error reporting and per-message cleanup.
      const admitted = enqueueKeyedTask({ tails, keys, signal: transport.signal, task: async () => {
        if (question && await question !== "dispatch") return;
        await sdk.enqueue(item);
      } });
      return { completion: admitted.then(() => item.completion) };
    });
    registering = registration.then(() => {}, () => {});
    try { await (await registration)?.completion; }
    finally {
      // Early registration failure must not free a slot while its serialized
      // recovery write still retains the message.
      if (slot.admission) await slot.admission;
      slot.lease!.finish();
      refill();
      slot.message?.voiceMessage?.live?.discard?.();
    }
  }, log, { mode: "dispatch", onQueued(slot) {
    const message = (slot.message ?? slot.restored)!;
    const key = conversationKey(message);
    if (slot.message && recovery?.precedes(message.channelId, slot.directRoute && bindingDigest(slot.directRoute))) return false;
    slot.lease = reserve(key);
    if (!slot.lease) return false;
    if (recovery && slot.message && !slot.question) {
      // Serialize writes in admission order but never wait for an agent turn.
      slot.admission = admissions.then(() => admit(slot, recovery)).catch(error => {
        if (!transport.signal.aborted) log("warn", "ingress_admission_failed", { reason: failureReason(error) });
        return "skip" as const;
      });
      admissions = slot.admission.then(() => {});
    }
    return true;
  } });

  function refill() {
    if (transport.signal.aborted) return;
    recovery?.refill(reserve.full, restored => dispatch({ id: restored.id, restored }) === "queued");
  }
  refill();
  // Cancel this dispatch through its own SDK signal, never through a host-wide session stop.
  async function stopTurn(message: FluxerMessage, target?: ActiveTurn) {
    const sender = await prepareInboundSender(ctx, message.senderId, commands);
    if (!sender || transport.signal.aborted) return;
    // Recheck the selected account before allowing a stop.
    const current = message.scope === "direct" ? inboundSnapshotContext(ctx, sender.cfg, true)
      : { ...ctx, cfg: sender.cfg, account: resolveChannelAccount(sender.cfg, ctx.account.accountId) };
    if (!current) return;
    const trigger = await resolveInboundTrigger(message, current.account, transport, undefined, "stop");
    if (!trigger || !current.account.enabled || current.account.token !== ctx.account.token) return;
    const direct = message.scope === "direct"
      ? await prepareDirectIngress(current, transport, message, log, { issuePairingChallenge: false })
      : undefined;
    if (message.scope === "direct" && !direct) return;
    const route = direct?.route ?? await resolveInboundRoute(current, resolveInboundPeer(message), message, log);
    if (!route || transport.signal.aborted ||
        !isStop(trigger.body, sender.cfg, route, message.scope !== "direct")) return;
    const candidate = { name: "stop", body: "/stop", hasArgs: false } as const;
    const admission = await authorizeTextCommand(current, message, candidate, sender, commands?.authorize,
      message.scope === "direct" ? "direct" : "channel");
    if (!admission || transport.signal.aborted) return;
    if (trigger.requireMention && !trigger.mention && !trigger.reply) {
      const { resolveInboundMentionDecision } = await import("openclaw/plugin-sdk/channel-mention-gating");
      const decision = resolveInboundMentionDecision({
        facts: { canDetectMention: true, wasMentioned: trigger.mention, hasAnyMention: message.mentionedIds.length > 0 },
        policy: { isGroup: true, requireMention: true, allowTextCommands: sender.cfg.commands?.text !== false,
          hasControlCommand: true, commandAuthorized: true },
      });
      if (!decision.shouldBypassMention || transport.signal.aborted) return;
    }
    admission.assertAuthorizedCurrent();
    // DM admission and command authorization can yield after the first token check.
    if (message.scope === "direct" && !inboundSnapshotContext(ctx, sender.cfg, true)) return;
    // Never acquire a new target after admission. The original turn may have
    // finished (or never existed), even if work is running in this chat now.
    // A linked microphone turn uses text history, not the room chat's key.
    // The active handle still belongs to the physical room, never to the source chat.
    const link = target?.message.voiceMessage?.live?.linked;
    const matches = target && currentTurn(message) === target &&
      target.message.channelId === message.channelId && target.message.scope === message.scope &&
      sameRoute(target.route, link ? { ...route, sessionKey: link.sessionKey } : route);
    const feedback = !matches ? "No matching active Fluxer request to stop here. Background work may still be running." :
      target.stop() ? "Stop requested." : "Stop already requested.";
    try {
      // A stop has one acknowledgement, so first and all both link it.
      const mode = trigger.behavior?.replyToMode ?? current.account.replyToMode;
      await (message.thread ? threadDelivery(transport, message) : transport).send(message.channelId, feedback, mode === "off" ? undefined : message.id,
        { signal: transport.signal });
    } catch (error) {
      if (!transport.signal.aborted) log("warn", "stop_acknowledgment_failed", { reason: failureReason(error) });
    }
  }
  const stop = createQueue(transport.signal, async ({ message, target }: {
    id: string; message: FluxerMessage; target?: ActiveTurn;
  }, diagnostic) => {
    diagnostic.begin(message, "stop");
    const { enqueueKeyedTask } = await import("openclaw/plugin-sdk/keyed-async-queue");
    await enqueueKeyedTask({
      tails, keys: ["stop:" + conversationKey(message)], signal: transport.signal,
      task: () => stopTurn(message, target),
    });
  }, log, { rememberDropped: true, mode: "control" });
  // A turn can be waiting for its own /approve. Only standalone human
  // decisions may pass it. Core handles parsing, authorization and resolution.
  const approvals = createQueue(transport.signal, (message, diagnostic) => consume(message, diagnostic, true),
    (level, event, details) => log(level, event === "inbound_queue_full" ? "approval_queue_full" :
      event === "inbound_dispatch_failed" ? "approval_dispatch_failed" : event, details));
  function pendingQuestion(message: FluxerMessage) {
    return plainText(message) && message.mentionedIds.every(id => id === transport.botId)
      ? commands?.questions?.standalone(message) : undefined;
  }
  function enqueueAdmitted(message: FluxerMessage, cfg: RoutingConfig, body: string, pending: Question, directRoute?: CommandRoute) {
    if (isApprovalDecision(message, cfg, body)) {
      return approvals(message);
    }
    if (!message.senderIsBot && !message.voiceMessage && !message.inboundAttachments && !message.stickers?.length &&
        message.referencedAuthorId === transport.botId && !/^[/!]/.test(body)) {
      const answer = commands?.questions?.reply(message, body);
      if (answer) {
        void answer.catch(error => log("warn", "question_answer_failed", { reason: failureReason(error) }));
        return "queued";
      }
    }
    const question = /^[/!]/.test(body) ? undefined : pending;
    const result = dispatch({ id: message.id, message, question, body, ...(recovery ? { cfg, directRoute } : {}) });
    if (result === "queued") message.voiceMessage?.live?.admitted?.(trackRead);
    if (result === "full") {
      message.voiceMessage?.live?.discard?.();
      const now = performance.now();
      if (now >= nextWarning) {
        nextWarning = now + 30_000;
        log("warn", "inbound_dispatch_full");
      }
    }
    return result;
  }
  // Keep unverified DM admission and pairing separate from admitted turns.
  const admitDirect = createQueue(transport.signal, async ({ message, question }: {
    id: string; message: FluxerMessage; question?: Question;
  }, diagnostic) => {
    diagnostic.begin(message, "admission");
    const current = inboundSnapshotContext(ctx, commands?.readConfig?.() ?? ctx.cfg);
    if (!current) return;
    const direct = await prepareDirectIngress(current, transport, message, log);
    // Allow replay if the downstream queue did not take ownership.
    const trigger = direct && inboundTrigger(message, current.account, transport.botId);
    if (trigger && enqueueAdmitted(message, current.cfg, trigger.body, question, direct?.route) === "full") return "retry";
  }, (level, _event, details) => log(level, level === "warn" ? "dm_admission_queue_full" : "dm_admission_failed", details));
  // Unverified chatter must never consume the queue reserved for admitted
  // messages. Reuse the bounded admission pattern without caching permissions.
  const admitPrivate = createQueue(transport.signal, async ({ message, target, question }: {
    id: string; message: FluxerMessage; target?: ActiveTurn; question?: Question;
  }, diagnostic) => {
    diagnostic.begin(message, "admission");
    const current = inboundSnapshotContext(ctx, commands?.readConfig?.() ?? ctx.cfg);
    if (!current) return;
    const trigger = await resolveInboundTrigger(message, current.account, transport);
    if (trigger && message.thread && !message.senderIsBot && !message.voiceMessage && !message.inboundAttachments &&
        isStop(trigger.body, current.cfg, resolveBaseInboundRoute(current, resolveInboundPeer(message), message), true)) {
      stop({ id: message.id, message, target });
      return;
    }
    if (trigger && enqueueAdmitted(message, current.cfg, trigger.body, question) === "full") return "retry";
  }, (level, event, details) => log(level, event === "inbound_queue_full"
    ? "private_channel_admission_queue_full" : "private_channel_admission_failed", details));
  return (message: FluxerMessage) => {
    // A redelivery of a restored row must not prompt for pairing or
    // become a control action before reaching the ordinary queue's dedupe.
    if (transport.signal.aborted || recovery?.pending.has(message.id)) return;
    const community = message.scope !== "direct";
    const inbound = inboundSnapshotContext(ctx, commands?.readConfig?.() ?? ctx.cfg);
    if (!inbound) return;
    // Only the stop queue may defer the mention decision until after command
    // authorization. Never send an unaddressed candidate to ordinary dispatch.
    if (isBareCommunityStop(message)) {
      if (triggerCandidate(message, inbound.account, transport.botId, "pending", undefined, "stop")) {
        stop({ id: message.id, message, target: currentTurn(message) });
      }
      return;
    }
    if (message.publicThread) {
      // Thread inspection can outlast the turn that was active on receipt.
      if (triggerCandidate(message, inbound.account, transport.botId, "pending")) {
        admitPrivate({ id: message.id, message, target: currentTurn(message), question: pendingQuestion(message) });
      }
      return;
    }
    const trigger = inboundTrigger(message, inbound.account, transport.botId, "pending");
    if (!trigger) return;
    if (!message.senderIsBot && !message.voiceMessage && !message.inboundAttachments) {
      const current = inbound.cfg;
      const route = community ? resolveBaseInboundRoute(inbound, resolveInboundPeer(message), message) : undefined;
      if (isStop(trigger.body, current, route, community)) {
        stop({ id: message.id, message, target: currentTurn(message) });
        return;
      }
    }
    const question = pendingQuestion(message);
    if (message.scope === "direct") admitDirect({ id: message.id, message, question });
    else if (trigger.needsPrivateVisibility) admitPrivate({ id: message.id, message, question });
    else enqueueAdmitted(message, inbound.cfg, trigger.body, question);
  };
}

export async function dispatchInbound(
  ctx: any, transport: Transport, message: FluxerMessage, log: ReturnType<typeof createLogger>,
  allowBot?: (channelId: string, senderId: string) => boolean, transcriber?: VoiceTranscriber,
  toolPresentation?: (name: string) => StatusToolPresentation | undefined,
  commands?: FluxerCommandIngress,
) {
  // The gateway queue already receives the SDK reader at startup. Standalone
  // command dispatch must select it before resolving the account and route too.
  if (!commands?.readConfig && !commands?.authorize &&
      (commands || (!message.senderIsBot && !message.voiceMessage && !message.inboundAttachments &&
        (/[/!]/.test(message.text) || ctx.cfg?.session?.resetTriggers?.length)))) {
    const { getRuntimeConfigSnapshot } = await import("openclaw/plugin-sdk/runtime-config-snapshot");
    commands = { ...commands, readConfig: getRuntimeConfigSnapshot };
  }
  const current = inboundSnapshotContext(ctx, commands?.readConfig?.() ?? ctx.cfg);
  if (!current || transport.signal.aborted || (!message.publicThread && !inboundTrigger(message, current.account, transport.botId, "pending"))) return;
  const direct = message.scope === "direct" ? await prepareDirectIngress(current, transport, message, log) : undefined;
  return dispatchPreparedInbound(current, transport, message, log, allowBot, transcriber, toolPresentation, direct, commands, undefined, undefined, ctx.cfg);
}

async function dispatchPreparedInbound(
  ctx: any, transport: Transport, message: FluxerMessage, log: ReturnType<typeof createLogger>,
  allowBot?: (channelId: string, senderId: string) => boolean, transcriber?: VoiceTranscriber,
  toolPresentation?: (name: string) => StatusToolPresentation | undefined,
  direct?: Awaited<ReturnType<typeof prepareDirectIngress>>,
  commands?: FluxerCommandIngress,
  registerStop?: (route: CommandRoute, stop: () => boolean) => StopTarget,
  isStop?: StopDetector, launchCfg: RoutingConfig = ctx.cfg,
  diagnostic = new InboundDiagnostic().begin(message, "routing"),
  reserved?: TurnReservation,
  verifyRecovery?: (body: string, route: ResolvedAgentRoute) => Promise<boolean>,
) {
  diagnostic.stage = "routing";
  const { account, cfg } = ctx;
  const abortSignal = transport.signal;
  const trigger = await resolveInboundTrigger(message, account, transport, reserved ? { log, diagnostic } : undefined);
  if (!trigger || abortSignal.aborted) return;
  const peer = resolveInboundPeer(message);
  if (peer.kind === "direct" && !direct) return;
  const route = direct?.route ?? await resolveInboundRoute(ctx, peer, message, log);
  if (!route || abortSignal.aborted) return;
  if (verifyRecovery && (!await verifyRecovery(trigger.body, route) || abortSignal.aborted)) return;
  if (reserved && !sameRoute(reserved.route, route)) {
    throw new InboundConfigChangedError("Fluxer route changed while queued.");
  }
  if (message.senderIsBot && !allowBot?.(message.channelId, message.senderId)) {
    log("debug", "bot_loop_guard_blocked");
    return;
  }
  const literal = message.senderIsBot || message.voiceMessage || message.inboundAttachments;
  const menu = route.sessionKey && !literal ? parseMenuCommand(trigger.body) : undefined;
  const sideQuestion = !literal && route.sessionKey && trigger.body.startsWith("/") &&
    (await import("openclaw/plugin-sdk/command-auth-native")).maybeResolveTextAlias(trigger.body) === "/btw";
  const candidate = isApprovalDecision(message, cfg, trigger.body)
    ? { name: "approve" as const, body: trigger.body, hasArgs: true }
    : peer.kind === "channel" && route.sessionKey && !literal && /^\/status$/i.test(trigger.body)
    ? { name: "status" as const, body: "/status", hasArgs: false }
    : sideQuestion ? { name: "btw" as const, body: trigger.body, hasArgs: true }
    : peer.kind === "direct" && menu?.hasArgs ? undefined : menu;
  diagnostic.stage = "sender";
  const commandSyntax = !literal && !!(candidate || /[/!]/.test(trigger.body));
  const sender = await prepareInboundSender(ctx, message.senderId, commands,
    !literal && (commandSyntax || !!cfg.session?.resetTriggers?.length),
    // Account filters, route, sender and SDK dispatch share the dequeue snapshot.
    cfg, launchCfg);
  if (!sender || abortSignal.aborted) return;
  const mayInterpretCommand = !literal && (sender.id === message.senderId || !!candidate ||
    ((commandSyntax || !!sender.cfg.session?.resetTriggers?.length) &&
      await couldBeNativeCommand(trigger.body, sender.cfg)));
  let command: { candidate: CommandCandidate; assertAuthorizedCurrent: () => void } | undefined;
  if (candidate) {
    diagnostic.stage = "command";
    // Core needs authorized command metadata before it reserves reply order
    // so approvals and side questions can answer while another turn is busy.
    const admission = await authorizeTextCommand(ctx, message, candidate, sender, commands?.authorize, peer.kind);
    if (abortSignal.aborted || (!admission && candidate.name === "approve")) return;
    if (admission) {
      const { assertAuthorizedCurrent } = admission;
      assertAuthorizedCurrent();
      // DM text fallback keeps the original native command handling.
      if (peer.kind === "channel" || candidate.name === "approve" || candidate.name === "btw") {
        command = { candidate, assertAuthorizedCurrent };
      }
      const menus = trigger.behavior?.fluxer?.reactionMenus ?? {};
      if (!message.thread && menus.enabled !== false && menu && !menu.hasArgs && menus[menu.name] !== false && await commands?.onMenu?.({
            name: menu.name, commandSenderId: sender.id, message, route, assertAuthorizedCurrent,
            timeoutSeconds: menus.timeoutSeconds ?? 120,
            replyToMode: trigger.behavior?.replyToMode ?? account.replyToMode,
          })) return;
    }
  }
  const turnStop = registerStop ? new AbortController() : undefined;
  const stopTarget = registerStop?.(route, () => {
    if (!turnStop || turnStop.signal.aborted || abortSignal.aborted) return false;
    turnStop.abort();
    return true;
  });
  const lifecycle = { turnStop, stopTarget, diagnostic, reserved, baseAccount: account };
  try {
    const behavior = trigger.behavior;
    // Only the launch snapshot can tell us the transport's original preview default.
    const linkPreview = behavior?.linkPreview ?? false;
    const turnTransport = cfg === launchCfg && linkPreview === account.linkPreview ? transport : {
      ...transport,
      send: (id: string, text: string, replyTo?: string, options?: Parameters<Transport["send"]>[3]) =>
        transport.send(id, text, replyTo, { ...options, linkPreview }),
    };
    await dispatchInboundTurn(behavior ? { ...ctx, account: { ...account, ...behavior } } : ctx,
      message.thread ? threadDelivery(turnTransport, message) : turnTransport, message, log, route, trigger, transcriber, toolPresentation, {
      sender, command, suppress: !mayInterpretCommand, isStop,
    }, undefined, commands, direct?.channelIngress, lifecycle);
  } finally {
    lifecycle.stopTarget?.release();
  }
}

async function shouldHoldFinalVoiceText(ctx: any, route: CommandRoute,
  media?: readonly { kind?: string; contentType?: string }[],
) {
  const sdk = await import("openclaw/plugin-sdk/tts-runtime");
  const config = sdk.resolveTtsConfig(ctx.cfg, {
    agentId: route.agentId, channelId: channel, accountId: ctx.account.accountId,
  });
  if (config.mode !== "final") return false;
  const session = await readFluxerCommandSession(ctx, route);
  const auto = sdk.resolveTtsAutoMode({
    config, prefsPath: await sdk.resolveTtsPrefsPathAsync(config), sessionAuto: session?.ttsAuto,
  });
  if (auto === "always") return true;
  if (auto !== "inbound" || !media?.length) return false;
  // Match Core's inbound audio gate on the built media facts. A native
  // Fluxer recording handed off only as a transcript is not a media fact.
  const { normalizeMimeType } = await import("openclaw/plugin-sdk/media-mime");
  return media.some(item => {
    const mime = normalizeMimeType(item.contentType);
    return item.kind === "audio" || mime === "audio" || mime?.startsWith("audio/") === true;
  });
}

function createTurnTrace(log: ReturnType<typeof createLogger>) {
  const correlation = randomUUID();
  const start = performance.now();
  return (level: typeof levels[number], event: string, failure?: FailureFields) =>
    log(level, event, { ...failure, correlation, elapsedMs: Math.floor(performance.now() - start) });
}

// The SDK does not expose a notice phase. Match only marked, text-only
// defaults: warnings, custom hook messages and ordinary answers must pass.
async function routineCompactionNotice(payload: ReplyPayload) {
  if (!payload.text || payload.isError || payload.interactive || payload.presentation ||
      payload.channelData?.askUser || attachmentSources(payload).length) return false;
  const sdk = await import("openclaw/plugin-sdk/reply-payload");
  const text = "stripReplyPayloadResponsePrefix" in sdk && typeof sdk.stripReplyPayloadResponsePrefix === "function"
    ? sdk.stripReplyPayloadResponsePrefix(payload, payload.text).trim() : payload.text.trim();
  if ("isCompactionNotice" in payload && payload.isCompactionNotice === true) {
    return text === "🧹 Compacting context..." || text === "🧹 Compaction complete" || text === "🧹 Compaction not needed";
  }
  // Verbose mode sends this additional line with host metadata instead.
  return "isHostNoticePayload" in sdk && typeof sdk.isHostNoticePayload === "function" &&
    sdk.isHostNoticePayload(payload) && /^🧹 Auto-compaction complete(?: \(count \d+\))?\.$/u.test(text);
}

async function dispatchInboundTurn(
  ctx: any, transport: Transport, message: FluxerMessage, log: ReturnType<typeof createLogger>,
  route: CommandRoute, trigger: NonNullable<ReturnType<typeof inboundTrigger>>, transcriber: VoiceTranscriber | undefined,
  toolPresentation: ((name: string) => StatusToolPresentation | undefined) | undefined,
  commandContext: { sender: CommandSender; command?: {
    candidate: CommandCandidate; assertAuthorizedCurrent: () => void;
  }; suppress?: boolean; isStop?: StopDetector },
  expected?: FluxerCommandSession, deps?: FluxerCommandIngress,
  channelIngress?: Awaited<ReturnType<typeof resolveStableChannelMessageIngress>>,
  lifecycle?: { baseAccount: Account; diagnostic: InboundDiagnostic; reserved?: TurnReservation; stopTarget?: StopTarget; turnStop?: AbortController },
) {
  const { account, channelRuntime: runtime, cfg } = ctx;
  const diagnostic = lifecycle?.diagnostic ?? new InboundDiagnostic().begin(message, "preparation");
  diagnostic.stage = "preparation";
  const turnStop = lifecycle?.turnStop;
  const live = message.voiceMessage?.live;
  // Live turns have an internal ID but no incoming Fluxer post to reply to.
  let anchor: string | undefined = live ? undefined : message.id;
  const turnSignal = turnStop ? AbortSignal.any([transport.signal, turnStop.signal]) : transport.signal;
  const abortSignal = live ? AbortSignal.any([turnSignal, live.signal]) : turnSignal;
  if (abortSignal.aborted) return;
  const peer = resolveInboundPeer(message);
  const accountId = account.accountId;
  const address = `${targetPrefix}${message.channelId}`;
  const { command, sender, suppress, isStop } = commandContext;
  const assertCommandCurrent = command?.assertAuthorizedCurrent ?? sender.assertCurrent;
  const trace = ctx.isDiagnosticFlagEnabled?.("fluxer.delivery", cfg) ? createTurnTrace(log) : undefined;
  const limitViolation = message.inboundAttachments?.limitViolation;
  if (limitViolation) {
    try {
      await transport.send(message.channelId, attachmentLimitNotice(limitViolation, account.inboundAttachmentLimits), anchor, { signal: abortSignal });
    } catch (error) {
      if (!abortSignal.aborted) log("warn", "inbound_attachment_limit_notice_failed", { reason: failureReason(error) });
    }
    return;
  }
  // Reloads and pairing-store revocation can happen independently while a
  // download runs. Never reuse a pre-download DM admission for handoff.
  const admissionCurrent = async (context = ctx, assertCurrent = assertCommandCurrent) => {
    if (abortSignal.aborted) return false;
    assertCurrent();
    if (peer.kind !== "direct") return true;
    // The SDK pairing read has no signal parameter. Stop waiting on it,
    // and prevent a late result from triggering any further participant I/O.
    let refreshed: Awaited<ReturnType<typeof prepareDirectIngress>>;
    try {
      refreshed = await untilAborted(abortSignal, () => prepareDirectIngress(context, transport, message, log,
        { issuePairingChallenge: false, abortSignal }));
    } catch (error) {
      if (abortSignal.aborted) return false;
      throw error;
    }
    if (!refreshed || abortSignal.aborted || refreshed.route.agentId !== route.agentId ||
        refreshed.route.sessionKey !== route.sessionKey) return false;
    assertCurrent();
    if (context === ctx) channelIngress = refreshed.channelIngress;
    return true;
  };
  // The provider accepts one recording per account. Serialize just this stage,
  // not downloads or replies. A stopped provider can still outlive its turn;
  // the existing per-account busy guard covers that case across restarts.
  async function withTranscription<T>(signal: AbortSignal, task: () => Promise<T>) {
    if (!lifecycle?.reserved) return task();
    const { enqueueKeyedTask } = await import("openclaw/plugin-sdk/keyed-async-queue");
    return enqueueKeyedTask({ tails: lifecycle.reserved.tails, keys: ["transcription"], signal, task });
  }
  const voiceScope = { agentId: route.agentId, sessionKey: route.sessionKey };
  let transcript: string | undefined;
  if (message.voiceMessage) {
    diagnostic.stage = "voice_input";
    let failure = "voice_input_unavailable";
    let reason: FailureReason = "unavailable";
    try {
      if (cfg.tools?.media?.audio?.enabled === false) {
        if (!live) reason = "disabled";
      } else if (!live && !message.voiceMessage.attachment) {
        reason = "invalid_attachment";
      } else {
        diagnostic.stage = "voice_download";
        failure = "voice_download_failed";
        const prepared = live?.prepared?.(voiceScope, abortSignal);
        const bytes = live?.take();
        if (live && !bytes) return;
        const audio = bytes ? { format: "wav" as const, bytes } : await transport.downloadVoice(message, abortSignal, cfg);
        if (audio) diagnostic.stage = "admission";
        if (audio && await admissionCurrent()) {
          diagnostic.stage = "voice_transcription";
          failure = "voice_transcription_failed";
          reason = "empty";
          const cached = prepared ? await untilAborted(abortSignal, () => prepared) : null;
          transcript = cached === null
            ? await withTranscription(abortSignal, async () => {
              diagnostic.stage = "admission";
              if (!await admissionCurrent()) return;
              diagnostic.stage = "voice_transcription";
              return transcribeVoice(accountId, audio, cfg, route, peer.kind, abortSignal, transcriber, true, assertCommandCurrent,
                decision => { if (!live && decision.outcome === "scope-deny") reason = "scope_denied"; }, live ? "clip" : "note");
            })
            : cached;
        }
      }
    } catch (error) {
      if (error instanceof InboundConfigChangedError) throw error;
      if (diagnostic.stage === "admission") failure = "voice_admission_failed";
      // Do not expose provider failures, which can contain paths or secrets.
      reason = failureReason(error);
      if (error instanceof VoiceTranscriptionBusy) {
        failure = "voice_transcription_busy";
        reason = "busy";
      }
    }
    const voiceFailure = diagnostic.fields(reason);
    diagnostic.stage = "admission";
    if (!await admissionCurrent()) return;
    if (!transcript) {
      if (trace) trace("warn", failure, voiceFailure);
      else log("warn", "inbound_voice_unavailable", voiceFailure);
      try {
        const notice = failure === "voice_transcription_busy"
          ? "Transcription is still busy. Please resend this voice message later or send text."
          : (!live ? voiceNoteNotice(reason, voiceFailure.stage) : undefined)
            ?? "I couldn’t transcribe this voice message. Please try again or send text.";
        await transport.send(message.channelId, notice, anchor, { signal: abortSignal });
      } catch (error) {
        if (!abortSignal.aborted) log("error", "reply_delivery_failed", diagnostic.fields(failureReason(error), "delivery"));
      }
      return;
    }
    if (live ? account.showLiveTranscript : account.showVoiceTranscript) {
      const speaker = live && (message.senderName?.trim() || message.senderId);
      const style = live ? account.liveTranscriptStyle : account.voiceTranscriptStyle;
      const label = speaker ? "🎙️ **" + speaker.replace(/[\r\n]+/g, " ").replace(/[\\*`_~|<>[\]]/gu, "\\$&") + ":** " : "🎙️ ";
      const quote = style === "quote";
      const limit = textChunkLimit - label.length - (quote ? 2 : 0);
      // Each newline needs another "> ". Never reserve more than the worst
      // case, where each input character expands to three characters.
      const chunkLimit = quote ? Math.max(Math.floor(limit / 3), limit - 2 * (transcript.split("\n").length - 1)) : limit;
      try {
        for (const chunk of runtime.text.chunkText(transcript, chunkLimit)) {
          abortSignal.throwIfAborted();
          const text = quote ? "> " + label + chunk.replaceAll("\n", "\n> ") : label + chunk;
          const posted = await transport.send(message.channelId, text,
            !live && account.voiceTranscriptReply ? anchor : undefined,
            style === "embed" ? { signal: abortSignal, transcriptEmbed: true } : { signal: abortSignal });
          if (live) anchor ??= posted;
        }
      } catch (error) {
        if (!abortSignal.aborted) log("warn", "inbound_voice_transcript_notice_failed", diagnostic.fields(failureReason(error), "delivery"));
      }
    }
  }
  diagnostic.stage = "attachments";
  let stored: StoredAttachment[] = [];
  try {
    const media: { path: string; contentType: string; fileName: string; kind?: "image" }[] = [];
    const inbound = message.inboundAttachments;
    if (!message.voiceMessage && inbound && !abortSignal.aborted) {
      const failures = new Set(inbound.failures);
      let savedImages = 0;
      if (inbound.attachments.length) {
        const result = await transport.storeAttachments(message, abortSignal);
        stored = result.stored;
        for (const failure of result.failures) failures.add(failure);
        for (const { path, fileName, contentType, kind } of stored) {
          media.push({ path, contentType, fileName, ...(kind === "image" ? { kind } : {}) });
          if (kind === "image") savedImages++;
        }
      }
      if (!await admissionCurrent()) return;
      if (savedImages < inbound.attachments.filter(item => item.kind === "image").length) {
        log("debug", "inbound_images_skipped");
      }
      if (failures.size) {
        log("debug", "inbound_attachments_skipped");
        // One deterministic notice, not an instruction for the agent to echo.
        try {
          await transport.send(message.channelId, attachmentFailureNotice(failures), anchor, { signal: abortSignal });
        } catch (error) {
          if (!abortSignal.aborted) log("warn", "inbound_attachment_notice_failed", { reason: failureReason(error) });
        }
      }
    }
    if (abortSignal.aborted || (!transcript && !trigger.body && media.length === 0 && !message.stickers?.length)) return;
    // Keep voice notes single-line for the agent regardless of their chat style.
    if (!live && transcript) transcript = transcript.replaceAll("\n", " ");
    const body = transcript ? `[Fluxer voice message; untrusted transcript]\n${transcript}` : trigger.body ||
      (media.some(item => item.kind !== "image") ? "[file attached]" : media.length ? "[image attached]" : "[sticker]");
    diagnostic.stage = "context";
    const quote = await resolveReferencedText(message, account, transport.botId);
    if (abortSignal.aborted) return;
    // Resolve only after the existing community, visibility, sender and
    // mention gates. A DM pairing grant must never admit a community post.
    if (peer.kind === "channel" && hasNativeHumanAuthor(message) && sender.id === message.senderId &&
        runtime.inbound.ingress?.resolveStable) {
      // Mirror acceptsCommunitySender (missing = open, empty = deny). The local
      // gate runs before media work; bind fresh SDK evidence only at handoff.
      const allowed = account.channelAllowFrom?.[message.channelId] ?? (message.thread && account.channelAllowFrom?.[message.thread.parentId]);
      channelIngress = await runtime.inbound.ingress.resolveStable({
        cfg, channelId: channel, accountId,
        identity: { authentication: "verified" },
        subject: { stableId: message.senderId },
        conversation: { kind: "channel", id: message.channelId },
        groupPolicy: allowed === undefined ? "open" : "allowlist",
        groupAllowFrom: allowed, groupAllowFromFallbackToAllowFrom: false,
        contextBinding: {
          agentId: route.agentId, sessionKey: route.sessionKey, messageId: message.id,
          nativeChannelId: message.channelId, inboundEventKind: "user_request",
        },
      });
      if (abortSignal.aborted || channelIngress?.ingress.admission !== "dispatch") return;
      assertCommandCurrent();
    }
    // Only offer the native fork on initialization. Core may leave a
    // missing parent unmarked; never replace an established child later.
    let parentSessionKey: string | undefined;
    let starterBody: string | undefined;
    if (message.thread && message.thread.cutoff === undefined && (await readFluxerCommandSession(ctx, route, deps?.readSession)) === undefined) {
      const parentId = message.thread.parentId;
      const parent = runtime.routing.resolveAgentRoute({
        // An explicit thread binding can exist without any parent binding.
        // A default result is not eligible for a fork (acceptsAgentBinding).
        cfg, channel, accountId, defaultAgentId: route.agentId, guildId: message.guildId, peer: { kind: "channel", id: parentId },
      });
      if (acceptsAgentBinding(account, parent) && parent.agentId === route.agentId) {
        parentSessionKey = await accountConversationSessionKey(cfg, account, route.agentId, parentId);
      }
      starterBody = await transport.threadStarter?.(message, account);
    }
    const ctxPayload = await runtime.inbound.buildContext({
      channel, accountId, messageId: message.id, from: address,
      sender: { id: message.senderId, name: message.senderName, isBot: message.senderIsBot, isSelf: false },
      conversation: { ...peer, id: message.channelId, nativeChannelId: message.channelId, spaceId: message.guildId, routePeer: peer,
        ...(message.thread ? { threadId: message.channelId, parentId: message.thread.parentId } : {}) },
      ...(channelIngress ? { channelIngress } : {}),
      route: { agentId: route.agentId, accountId, routeSessionKey: route.sessionKey, ...(parentSessionKey ? { parentSessionKey } : {}) },
      // OpenClaw matches channelId-only retrievals against a typed current target.
      // Commands (notably /approve), DMs and ordinary reply addresses keep their existing identity.
      reply: { to: address, originatingTo: !command && peer.kind === "channel" ? targetPrefix + "channel:" + message.channelId : address,
        nativeChannelId: message.channelId, replyToId: message.referenceId },
      message: { body, bodyForAgent: body, rawBody: trigger.body,
        ...(command ? { commandBody: command.candidate.body } : {}) },
      ...(command ? {
        command: { kind: "text-slash", name: command.candidate.name, body: command.candidate.body, authorized: true },
      } : {}),
      extra: {
        ...(live ? { FluxerLiveVoice: { startedAt: live.startedAt, durationMs: live.durationMs } } : {}),
        // Let Core plan implicit message-tool replies with the same effective
        // DM or community mode as automatic delivery. Explicit reply targets remain intact.
        ...(live ? { ReplyToMode: "off" } : account.replyToMode !== undefined
          ? { ReplyToMode: account.replyToMode } : {}),
        // Keep the platform ID for DM admission and routing. The SDK also uses
        // final SenderId for owner checks, independently of command suppression.
        ...(sender.id !== message.senderId ? {
          SenderId: sender.id,
          ...(peer.kind === "direct" ? { NativeDirectUserId: message.senderId } : {}),
        } : {}),
        ...(suppress ? { CommandInterpretationSuppressed: true } : {}),
      },
      ...(quote || starterBody || message.stickers?.length ? { supplemental: {
        ...(starterBody ? { thread: { starterBody, senderAllowed: true } } : {}),
        ...(quote ? { quote } : {}),
        ...(message.stickers?.length ? { channelStructuredContext: [{
          label: "Fluxer stickers (untrusted metadata)", source: channel, type: "stickers", payload: message.stickers,
        }] } : {}),
      } } : {}),
      ...(media.length ? { media } : {}),
      access: {
        // Ordinary human text retains native command detection and authorization.
        commands: { authorized: !!command },
        mentions: {
          canDetectMention: true, wasMentioned: trigger.mention || trigger.reply, requireMention: trigger.requireMention,
          explicitlyMentionedBot: trigger.mention, mentionedUserIds: message.mentionedIds,
          implicitMentionKinds: trigger.reply ? ["reply_to_bot"] : [],
        },
      },
    });
    if (abortSignal.aborted) return;
    diagnostic.stage = "preparation";
    // A queued message can change classification after reload or context
    // preparation. Do not send a stop to Core or give it a newer local target.
    const nativeStopAtHandoff = () => {
      if (suppress || !isStop) return false;
      const source = command?.candidate.body ?? trigger.body;
      const currentRoute = { agentId: route.agentId, sessionKey: ctxPayload.SessionKey ?? route.sessionKey };
      const isStopText = (text: string) => isStop(text, sender.cfg, currentRoute,
        peer.kind === "channel", ctxPayload.BotUsername);
      return isStopText(source) || (typeof ctxPayload.commandText === "string" &&
        ctxPayload.commandText !== source && isStopText(ctxPayload.commandText));
    };
    if (nativeStopAtHandoff()) return;
    // The question belongs to this admitted human turn. Recheck the same
    // route and session generation before the Gateway commits an answer.
    const prepareQuestionTurn = async (context = ctx, assertCurrent = assertCommandCurrent) => {
      if (!route.sessionKey || (ctxPayload.SessionKey && ctxPayload.SessionKey !== route.sessionKey)) return;
      const read = () => readFluxerCommandSession(context, route, deps?.readSession);
      const entry = await read().catch(() => {
        log("warn", "question_session_unavailable");
        return undefined;
      });
      if (!entry?.sessionId) return;
      const { sessionId, lifecycleRevision } = entry;
      return {
        cfg: context.cfg, accountId, senderId: sender.id, sessionKey: route.sessionKey, message, signal: abortSignal,
        resolveParticipant: peer.kind === "channel" && !message.publicThread && !message.thread && !live
          ? questionParticipants(sender.cfg, account, transport, message.channelId, message.guildId) : undefined,
        async authorize() {
          if (!await admissionCurrent(context, assertCurrent)) return false;
          if (resolveChannelAccount(context.cfg, accountId).token !== account.token) return false;
          if (peer.kind === "channel") {
            const live = await resolveInboundRoute(ctx, peer, message, log);
            if (live?.sessionKey !== route.sessionKey || live.agentId !== route.agentId) return false;
          }
          const latest = await read();
          assertCurrent();
          return latest?.sessionId === sessionId && latest.lifecycleRevision === lifecycleRevision;
        },
      };
    };
    const replyPlan = expected?.menuReply?.plan ?? (anchor ? await resolveAutomaticReplyPlan(account, anchor) : undefined);
    // Menu selections are synthetic commands, not new user messages.
    const startReactions = expected || live ? undefined : await prepareMessageReactions({
      cfg, agentId: route.agentId, transport, message, behavior: trigger.behavior,
      mentioned: trigger.mention || trigger.reply,
      onError: () => { if (!transport.signal.aborted) log("warn", "message_reaction_failed"); },
    });
    if (abortSignal.aborted) return;
    if (expected && !sameCommandSession(await readFluxerCommandSession(ctx, route, deps?.readSession), expected)) return;
    if (abortSignal.aborted) return;
    assertCommandCurrent();
    const behavior = trigger.behavior;
    const mode = behavior?.streaming?.mode;
    const answerPreview = mode === "partial" || mode === "block";
    const extensions = behavior?.fluxer;
    const summary = extensions?.summary?.enabled ?? true;
    const summaryPlacement = extensions?.summary?.placement ?? "append";
    const recap = extensions?.recap === true;
    const outbound = await import("openclaw/plugin-sdk/channel-outbound");
    const sdk = toolPresentation && (mode === "progress" || answerPreview) ? outbound : undefined;
    const output = live ? account.liveVoiceOutput : undefined;
    const captionFinal = !live && account.captionedFinalText === true;
    const holdFinalText = (live && output !== "text") || captionFinal && !command &&
      await shouldHoldFinalVoiceText({ ...ctx, cfg: sender.cfg }, route, ctxPayload.media);
    if (abortSignal.aborted) return;
    if (live?.linked) {
      await live.linked.verify();
      if (abortSignal.aborted) return;
    }
    // A media notice, transcript send, or SDK context build may have yielded
    // since the proof used to build ctxPayload. Check before granting reply authority.
    if (peer.kind === "direct" && (lifecycle?.reserved || message.voiceMessage || inbound) && !await admissionCurrent()) return;
    if ((lifecycle?.reserved || message.thread) && peer.kind === "channel") {
      // Dequeue checked the reserved route against this snapshot; assertCommandCurrent
      // below rejects reloads. Category and visibility can change independently.
      if (!await resolveInboundTrigger(message, lifecycle?.baseAccount ?? account, transport, { log, diagnostic, handoff: true })) return;
    }
    if (lifecycle?.reserved && ctxPayload.SessionKey && ctxPayload.SessionKey !== route.sessionKey) return;
    if (abortSignal.aborted) return;
    assertCommandCurrent();
    // An explicit model callback replaces Core's prefix observer. Compose the
    // SDK pipeline so {model}, {provider} and fallback prefixes still work.
    const { onModelSelected, ...dispatcherOptions } = sdk && extensions?.model
      ? sdk.createChannelMessageReplyPipeline({ cfg: sender.cfg, channel, accountId, agentId: route.agentId })
      : { onModelSelected: undefined, responsePrefix: undefined };
    const card = sdk && toolPresentation ? createStatusCard({
      sdk, behavior, signal: abortSignal,
      waiting: !live && !expected && deps?.waiting ? { ...deps.waiting, agentId: route.agentId, sessionKey: route.sessionKey } : undefined,
      summary, summaryPlacement, recap, transport,
      target: message.channelId, toolPresentation,
      // Fluxer cannot change the reply reference on a later edit.
      replyTo: answerPreview ? (replyPlan ? replyPlan.peek() : anchor) : extensions?.reply ? anchor : undefined,
      onError: event => log("warn", event),
    }) : undefined;
    const stopTyping = startTyping(outbound, transport, message.channelId, log);
    const observations = trace ? createDeliveryObservations(trace) : undefined;
    const wantsRecap = !!card && (summary || recap);
    const appendSummary = !!card && summary && summaryPlacement === "append";
    let confirmedFinalReply: ConfirmedFinalReply | undefined;
    let lastAcceptedFinalReply: ConfirmedFinalReply | undefined;
    let lastSentFinalText: { id: string; text: string } | undefined;
    let hasConfirmedPost = false;
    // Match a settled final to this turn's physical posts, not an earlier
    // notice, a preview, a hook event or another source in a collected batch.
    const finalPosts = trace ? new WeakMap<object, string[]>() : undefined;
    let confirmedAnswer = false;
    let handoffPending = false;
    let finalStarted = false;
    let failedWithoutReply = false;
    let allowWait = false;
    let deliveryError: FailureFields | undefined;
    let reactions: ReturnType<NonNullable<typeof startReactions>>;
    let reactionResult: "failed" | "delivered" | "unknown" = "failed";
    // Core can report an inline rejection itself. Only a later eviction can
    // outlive this dispatch and leave its original sender without a reply.
    let canReportEviction = false;
    async function reportEviction() {
      try {
        if (!await admissionCurrent() || abortSignal.aborted) return;
        assertCommandCurrent();
        await transport.send(message.channelId,
          "The session queue was full and this message was dropped. Please send it again after the current response finishes.",
          anchor, { signal: abortSignal, singleAttempt: true });
      } catch (error) {
        if (!abortSignal.aborted) log("warn", "followup_notice_failed", { reason: failureReason(error) });
      }
    }
    // A failed handoff is not proof that the action never ran. Only report
    // early rejections, never replay a turn or compete with a delivery.
    async function reportHandoffFailure() {
      if (!handoffPending || live || expected || message.senderIsBot || message.voiceMessage ||
          message.inboundAttachments || message.stickers?.length || hasConfirmedPost || finalStarted ||
          deliveryError || isApprovalDecision(message, cfg, trigger.body)) return;
      await reportHandoff("I couldn’t confirm that your message was processed. Check the result before repeating any action. If this continues, contact the bot administrator.");
    }
    async function reportHandoff(text: string) {
      try {
        if (nativeStopAtHandoff() || !await admissionCurrent()) return;
        if (peer.kind === "channel") {
          const current = await resolveInboundRoute(ctx, peer, message, log);
          if (!current || !sameRoute(current, route) ||
              !await resolveInboundTrigger(message, lifecycle?.baseAccount ?? account, transport, { log, diagnostic, handoff: true })) return;
        }
        if (abortSignal.aborted || (!handoffPending && (card?.visible || target?.hasVisibleCard()))) return;
        assertCommandCurrent();
        await transport.send(message.channelId, text,
          replyPlan ? replyPlan.peek() : anchor, { signal: AbortSignal.any([abortSignal, AbortSignal.timeout(5000)]), singleAttempt: true });
      } catch (error) {
        if (!abortSignal.aborted) log("warn", "dispatch_notice_failed", diagnostic.fields(failureReason(error), "delivery"));
      }
    }
    let unwatch: (() => void) | undefined;
    let endDispatch: (() => void) | undefined;
    // From here the dispatcher (or the SDK follow-up) owns cleanup.
    const target = lifecycle?.stopTarget;
    if (card && mode === "progress") target?.watchCard(() => card.visible);
    if (lifecycle) lifecycle.stopTarget = undefined;
    let phase: "dispatch" | "queued" | "draining" | "closed" = "dispatch";
    const endScope = () => {
      deps?.questions?.close(message);
      target?.release();
      endDispatch?.();
      endDispatch = undefined;
      abortSignal.removeEventListener("abort", endScope);
    };
    const finishDispatch = () => {
      if (phase === "dispatch") phase = "closed";
      if (phase !== "draining") endScope();
    };
    try {
      abortSignal.addEventListener("abort", stopTyping, { once: true });
      if (trace) trace("info", "dispatch_started");
      else log("debug", "inbound_dispatched");
      if (abortSignal.aborted) return;
      // Core supplies the producing run, including for a later follow-up.
      // Keep that identity on the admitted message, not in a second run registry.
      const admitted: AdmittedFluxerTurn = {
        roomRequest: requestedRoom(body) === undefined ? undefined : body,
        target: message.channelId, anchor: message.id, senderId: message.senderId, senderIsBot: message.senderIsBot,
        requesterId: sender.id, agentId: route.agentId, sessionKey: route.sessionKey,
        prepareQuestion: peer.kind === "direct" && !expected && !message.senderIsBot ? async () => {
          // A routed follow-up can start after a reload. Pin its question to
          // the delivery snapshot, without changing the original requester.
          const current = inboundSnapshotContext(ctx, deps?.readConfig?.() ?? ctx.cfg);
          if (!current || abortSignal.aborted) return;
          if (current === ctx) return prepareQuestionTurn();
          const author = await prepareInboundSender(current, message.senderId, deps, false, current.cfg);
          if (author?.id !== sender.id) return;
          return prepareQuestionTurn(current, author.assertCurrent);
        } : undefined,
      };
      const applySteer = target?.bindRequest(admitted);
      const admit = lifecycle && (peer.kind === "direct" ? deps?.onAdmittedDmDispatch : deps?.onAdmittedCommunityDispatch);
      const beginDispatch = () => {
        endDispatch ??= admit?.(admitted);
        if (phase === "dispatch" && card && !expected && !live && !message.senderIsBot && !isApprovalDecision(message, cfg, trigger.body)) {
          unwatch ??= deps?.watchApprovals?.(message.channelId, route.sessionKey, card.approval);
        }
      };
      if (!target || target.owns()) beginDispatch();
      reactions = startReactions?.(card?.options);
      diagnostic.stage = "dispatch";
      const dispatchToHost = () => runtime.inbound.dispatch({
        // Native authorization must see the same snapshot used to prepare the sender.
        cfg: sender.cfg, channel, accountId, route: { agentId: route.agentId, sessionKey: route.sessionKey }, ctxPayload,
        // Core checks authority both before recording and again before dispatch.
        // Once recorded, the session may reference these files even if dispatch fails.
        afterRecord: () => { handoffPending = false; releaseStoredAttachments(stored); },
        delivery: {
          durable: false,
          // Core owns canonical sent hooks for direct chat delivery. Routed
          // sends already emit their own events; live playout isn't a post.
          ...(!live && { observeMessageSent: true }),
          deliver: async (payload: ReplyPayload, info?: { kind: string; adoptProgressDraft?: AdoptDraft }) => {
            if (live?.linked) {
              abortSignal.throwIfAborted();
              await live.linked.verify();
              abortSignal.throwIfAborted();
            }
            handoffPending = false;
            if (abortSignal.aborted) return { visibleReplySent: false };
            if (payload.text?.includes("🧹") && await routineCompactionNotice(payload)) return { visibleReplySent: false };
            if (info?.kind === "final") finalStarted = true;
            // Intercept only normal terminal speech turns, not explicit media,
            // tools, errors, reasoning, status notices or independent sends.
            const replySdk = info?.kind === "final" && (live || answerPreview || captionFinal)
              ? await import("openclaw/plugin-sdk/reply-payload") : undefined;
            const speech = live && !payload.isError ? replySdk : undefined;
            const generated = speech?.getReplyPayloadTtsSupplement(payload);
            if (generated?.visibleTextAlreadyDelivered) return { visibleReplySent: false };
            const liveReply = speech?.isReplyPayloadTerminalContent(payload) && !!payload.text?.trim() &&
              (!!generated || (!payload.audioAsVoice && !attachmentSources(payload).length && !payload.interactive && !payload.presentation && !payload.channelData?.askUser));
            const spoken = liveReply && (output === "call" || output === "both" || output === "voice");
            const voice = !liveReply && payload.audioAsVoice === true;
            const sources = voice || liveReply ? [] : attachmentSources(payload);
            if (info?.kind === "final" && !spoken && info.adoptProgressDraft && card && !voice && !sources.length &&
                !payload.isError && !payload.interactive && !payload.presentation && !payload.channelData?.askUser &&
                await card.adopt(info.adoptProgressDraft)) {
              // This is the host's waiting payload, never a confirmed final
              // text chunk eligible for summary editing.
              hasConfirmedPost = true;
              return { visibleReplySent: true };
            }
            const previewFinal = !spoken && answerPreview && card && info?.kind === "final" && !voice && !sources.length &&
              !payload.isError && !payload.interactive && !payload.presentation && !payload.channelData?.askUser &&
              !!payload.text?.trim() && replySdk?.isReplyPayloadTerminalContent(payload);
            // A plain DM can also be interrupted between chunks. Keep its final
            // receipts independent of whether the card needs text for a recap.
            const finalReply = info?.kind === "final";
            const trackRecap = wantsRecap && finalReply;
            if (trackRecap) lastSentFinalText = undefined;
            const questions = !message.senderIsBot && !expected && payload.channelData?.askUser &&
              !payload.isError && !payload.channelData.execApproval && !payload.channelData.execApprovalUnavailable
              ? deps?.questions : undefined;
            const track = finalReply || answerPreview || peer.kind === "channel" || voice || sources.length > 0 || !!questions;
            const receiptSdk = track ? outbound : undefined;
            // Do not supply an aggregate reply target: unlinked continuations
            // must stay unlinked. The first nested receipt sets the aggregate.
            const delivery = receiptSdk?.createChannelDeliveryAccumulator();
            let finalTextChunk: typeof lastSentFinalText;
            // Keep physical IDs independent of the SDK's normalized, deduplicated
            // list for question cleanup and terminal confirmation.
            const postIds: string[] = [];
            const postReplyToId = replyPlan ? replyPlan.peek() : anchor;
            const continuationReplyToId = replyPlan?.peek;
            const recordConfirmed = (messageId: string, replyToId: string | undefined, text: string | undefined,
              kind: "text" | "media" | "voice") => {
              if (messageId) hasConfirmedPost = true;
              if (!delivery || !receiptSdk) return;
              const receipt = receiptSdk.createMessageReceiptFromOutboundResults({
                results: [{ messageId }], kind, replyToId, threadId: message.thread ? message.channelId : undefined,
              });
              // The SDK preserves nested indexes; each singleton starts at zero.
              if (receipt.parts[0]) receipt.parts[0].index = postIds.length;
              delivery.add({ messageId, receipt }, text);
              postIds.push(messageId);
            };
            const afterSend = (...post: Parameters<typeof recordConfirmed>) => {
              replyPlan?.markSent();
              recordConfirmed(...post);
            };
            const sendPlainText = async (text: string) => {
              let firstId: string | undefined;
              for (const chunk of chunkFluxerMarkdown(text)) {
                if (abortSignal.aborted && !track) return;
                abortSignal.throwIfAborted();
                const replyToId = replyPlan ? replyPlan.peek() : postReplyToId;
                const previewId = previewFinal && !firstId ? await card?.finalize(chunk, replyToId, hasConfirmedPost) : undefined;
                if (!previewId) abortSignal.throwIfAborted();
                const id = previewId ?? (turnStop
                  ? await transport.send(message.channelId, chunk, replyToId, { signal: abortSignal })
                  : await transport.send(message.channelId, chunk, replyToId));
                firstId ??= id;
                afterSend(id, replyToId, chunk, "text");
                if (appendSummary && trackRecap) finalTextChunk = { id, text: chunk };
              }
              return firstId;
            };
            try {
              if (live && spoken) {
                if (output === "both") await sendPlainText(payload.text!);
                const wav = await liveWav({
                  text: payload.text!, cfg: sender.cfg, agentId: route.agentId, accountId,
                }, abortSignal, transport, account.voiceMediaLoadTimeoutSeconds, generated ? payload : undefined);
                abortSignal.throwIfAborted();
                if (output === "voice") {
                  const id = await transport.sendVoice(message.channelId, wav, inspectVoiceWav(wav, transport.voiceLimits),
                    postReplyToId, { signal: abortSignal });
                  afterSend(id, postReplyToId, undefined, "voice");
                } else {
                  if (!live.play) throw new Error("Live playback unavailable");
                  const policy = interruptionSettings(account);
                  const decision = new SpeechDecision();
                  // The same consenting speaker can finish a new question
                  // while this serial turn waits on audio. Do not start a
                  // second agent dispatch or transcribe that clip twice.
                  const unwatch = policy.mode === "pause" ? live.watch?.(voiceScope, async (bytes, lifetime) => {
                    let submitted = false;
                    try {
                      return await withTranscription(lifetime, async () => {
                        assertCommandCurrent();
                        return transcribeVoice(accountId, { format: "wav", bytes }, cfg, route,
                          peer.kind, lifetime, transcriber, true, () => {
                            assertCommandCurrent();
                            // The first successful check is right before handoff.
                            // SDK rechecks can also run AFTER provider execution.
                            submitted = true;
                          });
                      });
                    } catch (error) {
                      // No provider was invoked. Retire the stale playback
                      // and let this clip's own fresh admission do the read.
                      if (!submitted && error instanceof InboundConfigChangedError) return null;
                      throw error;
                    }
                  }, abortSignal, decision) : undefined;
                  try {
                    const result = await live.play(wav.subarray(44), abortSignal, { ...policy, decision });
                    if (result === false && output === "call") return { visibleReplySent: false };
                  } finally { unwatch?.(); }
                  // Playout has no chat message ID. Do not invent a receipt.
                  if (output === "call") return { visibleReplySent: true };
                }
              } else if (voice) {
                const supplement = captionFinal && info?.kind === "final" && payload.text?.trim()
                  ? replySdk?.getReplyPayloadTtsSupplement(payload)
                  : undefined;
                const standaloneFinalText = !!supplement && !supplement.visibleTextAlreadyDelivered;
                await deliverVoicePayload({
                  transport, target: message.channelId,
                  payload: supplement?.visibleTextAlreadyDelivered ? { ...payload, text: undefined } : payload,
                  replyToId: postReplyToId,
                  continuationReplyToId,
                  standaloneFinalText,
                  onStageFailure: trace ? stage => trace("warn", stage) : undefined,
                  onVoicePreparationFailure: standaloneFinalText ? async text => {
                    const id = await sendPlainText(text);
                    if (!id) throw new Error("fluxer_voice_delivery_unconfirmed");
                    return id;
                  } : undefined,
                  media: () => voiceMediaOptions(cfg), mediaLoadTimeoutSeconds: account.voiceMediaLoadTimeoutSeconds,
                  signal: abortSignal,
                  textChunks: chunkFluxerMarkdown,
                  afterSend,
                });
              } else if (sources.length) {
                try {
                  await deliverAttachmentPayload({
                    transport, target: message.channelId, sources, text: payload.text, replyToId: postReplyToId, continuationReplyToId,
                    settings: account.outboundAttachmentSettings,
                    loadMediaOptions: () => attachmentMediaOptions(cfg), signal: abortSignal,
                    textChunks: chunkFluxerMarkdown,
                    afterSend,
                  });
                } catch (error) {
                  // If a caption continuation failed, retain the actual upload
                  // receipt; the attachment batch itself already arrived.
                  if (!abortSignal.aborted && !postIds.length) {
                    const notice = error instanceof OutboundAttachmentError
                      ? error.notice : "Could not send the attachment batch.";
                    try {
                      const id = await transport.send(message.channelId, notice, anchor, { signal: abortSignal });
                      recordConfirmed(id, anchor, notice, "text");
                    } catch (error) {
                      if (!abortSignal.aborted) log("warn", "outbound_attachment_notice_failed", { reason: failureReason(error) });
                    }
                  }
                  // A notice is the visible part of a failed delivery, not a
                  // successful final reply or a receipt for the attachments.
                  throw error;
                }
              } else {
                const questionTurn = questions && await prepareQuestionTurn();
                if (questionTurn) {
                  // These receipts belong to this ask_user delivery only. The
                  // final part anchors replies; all confirmed parts are prompts.
                  await questions.deliver(payload, {
                    ...questionTurn,
                    onWaiting: card?.waitForAnswer,
                    ...questionFeedback(transport, message.channelId, postIds, event => log("warn", event)),
                  }, async text => {
                    await sendPlainText(text);
                    return postIds.at(-1);
                  });
                }
                if (!postIds.length) {
                  if (!payload.text?.trim()) return { visibleReplySent: false };
                  await sendPlainText(payload.text);
                }
              }
            } catch (error) {
              if (spoken && !abortSignal.aborted && !postIds.length && output !== "both") {
                const notice = "Could not deliver the spoken reply.";
                try {
                  const id = await transport.send(message.channelId, notice, postReplyToId,
                    { signal: abortSignal, singleAttempt: true });
                  recordConfirmed(id, postReplyToId, notice, "text");
                } catch (error) {
                  if (!abortSignal.aborted) log("warn", "live_speech_notice_failed", { reason: failureReason(error) });
                }
              }
              throw delivery?.size ? delivery.partialError(error) : error;
            }
            if (delivery) {
              if (!delivery.size) return { visibleReplySent: false };
              const result = delivery.result();
              if (finalReply && finalPosts && postIds.every(isId)) finalPosts.set(result, postIds);
              // Keep only the last chunk of a plain text post, never a media
              // caption. The observer pairs it with the SDK receipt by Fluxer ID.
              if (trackRecap) lastSentFinalText = finalTextChunk;
              return result;
            }
          },
          ...(wantsRecap || trace ? {
            // Core calls this only once an attempt settles. Require a real Fluxer
            // receipt and terminal content, not a queued final or supplemental notice.
            onDelivered: async (payload: Parameters<typeof import("openclaw/plugin-sdk/reply-payload").isReplyPayloadTerminalContent>[0],
              info: { kind: string },
              result?: { visibleReplySent?: boolean; messageIds?: string[] }) => {
              if (info.kind !== "final" || result?.visibleReplySent !== true) return;
              const replyId = result.messageIds?.at(-1);
              if (!replyId) return;
              const { isReplyPayloadTerminalContent } = await import("openclaw/plugin-sdk/reply-payload");
              if (isReplyPayloadTerminalContent(payload)) {
                const ids = finalPosts?.get(result);
                if (!payload.isError && ids && ids.length === result.messageIds?.length &&
                    ids.every((id, i) => id === result.messageIds?.[i])) confirmedAnswer = true;
                if (!wantsRecap) return;
                lastAcceptedFinalReply = {
                  id: replyId,
                  text: lastSentFinalText?.id === replyId ? lastSentFinalText.text : undefined,
                };
              }
            },
          } : {}),
          onError: (error: unknown) => {
            deliveryError = diagnostic.fields(failureReason(error), "delivery");
            if (!trace) log("error", "reply_delivery_failed", deliveryError);
          },
        },
        assertAuthority: () => {
          abortSignal.throwIfAborted();
          assertCommandCurrent();
          if (nativeStopAtHandoff()) throw new Error("Fluxer stop commands must be scoped at ingress.");
        },
        ...(onModelSelected ? { dispatcherOptions } : { replyPipeline: {} }),
        replyOptions: {
          ...observations?.options,
          ...card?.options, ...reactions?.options, abortSignal,
          ...(lifecycle?.reserved && outbound.bindIngressLifecycleToReplyOptions({ ...lifecycle.reserved.admission, abortSignal })),
          ...(target && {
            // The presentation hooks can belong to the runner that drains
            // the queue. Correlations travel with the actual source, including
            // retries and collected messages. Only a run start claims rights.
            queuedDeliveryCorrelations: [...(observations?.options.queuedDeliveryCorrelations ?? []), {
              begin() {
                phase = "draining";
                return () => {
                  phase = "closed";
                  endScope();
                };
              },
            }],
            onPreparedAgentRunStart(start: Parameters<NonNullable<GetReplyOptions["onPreparedAgentRunStart"]>>[0]) {
              if (phase !== "closed" && !abortSignal.aborted) {
                admitted.runId = start.runId;
                if (!target.owns()) target.claim();
                beginDispatch();
                if (phase !== "dispatch") abortSignal.addEventListener("abort", endScope, { once: true });
              }
              return (reactions?.options ?? card?.options)?.onPreparedAgentRunStart?.(start);
            },
          }),
          // A source delivery observation can stop progress, but contains no
          // final post receipt. Keep summary eligibility on the settled path.
          ...(card && mode === "progress" && !live && !expected && {
            onObservedReplyDelivery() {
              observations?.observe();
              return card.retireProgress();
            },
          }),
          // A transport resolver disables Core's generic queued-message fallback.
          // Let Core match the source, exclude notices and consume the first link.
          ...(!live && !expected && account.replyToMode !== "off" && {
            queuedOriginReply: { source: "implicit", replyToId: message.id, mode: account.replyToMode ?? "all" },
            ...(peer.kind === "direct" && !message.senderIsBot && deps?.prepareQueuedDm && {
              prepareQueuedOriginReply: (payload: ReplyPayload) => deps.prepareQueuedDm!({
                target: message.channelId, anchor: message.id, senderId: message.senderId,
                sessionKey: route.sessionKey, agentId: route.agentId, linkAll: account.replyToMode !== "first",
              }, payload),
            }),
          }),
          ...(card && !answerPreview && {
            async onRestartResumeSaved(signal: AbortSignal) {
              if (finalStarted) return;
              const notice = card.restartSaved(signal);
              if (!notice) return;
              stopTyping();
              reactions?.finish("aborted");
              reactions = undefined;
              await notice;
            },
          }),
          onFollowupQueueDisposition(reason: string) {
            if (reason !== "queue-cap-old" || !canReportEviction) return;
            canReportEviction = false;
            void reportEviction();
          },
          ...(answerPreview && holdFinalText ? { onPartialReply: undefined } : {}),
          ...(onModelSelected && {
            onModelSelected(selection: Parameters<typeof onModelSelected>[0]) {
              onModelSelected(selection);
              if (!/\{model(?:full)?\}/i.test(dispatcherOptions.responsePrefix ?? "")) card?.setModel(selection.model);
            },
          }),
          suppressToolProgressMessages: !(extensions?.toolProgressMessages ?? !card),
          ...(holdFinalText || answerPreview ? { disableBlockStreaming: true } : {}),
        },
        record: { onRecordError: () => log("warn", "session_record_failed") },
      });
      const dispatch = () => {
        handoffPending = true;
        const result = dispatchToHost();
        lifecycle?.reserved?.handoff();
        return result;
      };
      const turn = !suppress && /^\/leave$/i.test(trigger.body) ? await leaveNotice.run({
        accountId, sessionKey: route.sessionKey,
        async start(text) {
          abortSignal.throwIfAborted();
          assertCommandCurrent();
          const replyTo = replyPlan ? replyPlan.peek() : anchor;
          const id = await transport.send(message.channelId, text, replyTo, {
            signal: AbortSignal.any([abortSignal, AbortSignal.timeout(2000)]), singleAttempt: true,
          });
          replyPlan?.markSent();
          hasConfirmedPost = true;
          return async final => {
            abortSignal.throwIfAborted();
            assertCommandCurrent();
            await transport.editText(message.channelId, id, final, abortSignal);
          };
        },
      }, dispatch) : await dispatch();
      handoffPending = false;
      canReportEviction = !message.senderIsBot;
      // Some runtimes complete without a record callback.
      releaseStoredAttachments(stored);
      // The observer qualifies the content; the SDK's completed dispatch result
      // also rejects a later failed, partial, or transport-pending final.
      const result = turn?.dispatchResult;
      if (result?.deferredToActiveRun === "followup" && phase === "dispatch") phase = "queued";
      const receipt = result?.settledReceipt;
      // Core confirms the disposition, not which run owns the receiving card.
      const handoff = result?.deferredToActiveRun;
      if (handoff === "steer" && !result.sendPolicyDenied) applySteer?.();
      if ((handoff === "steer" || handoff === "followup") && card && mode === "progress" &&
          peer.kind === "channel" && !live && !expected && message.senderIsBot === false &&
          !result.sendPolicyDenied && !result.observedReplyDelivery && !result.noVisibleReplyFallbackDelivered &&
          !result.queuedFinal && !receipt?.anyVisibleDelivered && !receipt?.hasPendingDelivery &&
          !hasConfirmedPost && !finalStarted && !deliveryError) {
        await reportHandoff(handoff === "steer"
          ? "Your message was passed to the ongoing task."
          : "Your message was queued for a separate turn.");
      }
      allowWait = !!result && !result.sendPolicyDenied && !result.deferredToActiveRun &&
        !result.noVisibleReplyFallbackDelivered && !finalStarted && !hasConfirmedPost && !deliveryError &&
        !receipt?.hasPendingDelivery && !receipt?.counts?.final?.delivered;
      // A failure callback can precede a visible error reply. Wait for settlement
      // and account for replies sent outside the dispatcher (e.g. the message tool).
      if (card && !answerPreview && !finalStarted && !hasConfirmedPost && !deliveryError &&
          receipt?.anyVisibleDelivered === false && !receipt.hasPendingDelivery &&
          !result.queuedFinal && !result.observedReplyDelivery && !result.noVisibleReplyFallbackDelivered &&
          !result.deferredToActiveRun && !result.deliberateSilentTerminalReply && !result.sendPolicyDenied) {
        const { readAgentRunTerminalOutcome } = await import("openclaw/plugin-sdk/channel-inbound");
        failedWithoutReply = (readAgentRunTerminalOutcome(result) ?? card.terminalOutcome) === "failed";
      }
      if (trace || reactions) {
        if (turn?.dispatchResult?.observedReplyDelivery) observations?.observe();
        const counts = Object.values(receipt?.counts ?? {}) as {
          delivered: number; failedAfterSend: number; failedBeforeSend: number;
        }[];
        const delivered = counts.some(count => count.delivered > 0);
        const failed = !!deliveryError || counts.some(count => count.failedBeforeSend > 0 || count.failedAfterSend > 0);
        reactionResult = failed ? "failed" : !receipt?.hasPendingDelivery &&
          (receipt?.counts?.final?.delivered ?? 0) > 0 ? "delivered" : "unknown";
        if (hasConfirmedPost && failed) trace?.("warn", "delivery_partial", deliveryError);
        else if (receipt?.hasPendingDelivery) trace?.("warn", "delivery_pending");
        else if (failed) trace?.("error", "delivery_failed", deliveryError ?? diagnostic.fields("unknown", "delivery"));
        else if (!counts.length || (delivered && !hasConfirmedPost)) trace?.("warn", "delivery_receipt_missing");
        else if (confirmedAnswer && receipt.counts.final?.delivered > 0) trace?.("info", "final_post_confirmed");
        else if (delivered) trace?.("info", "delivery_confirmed");
        else if (turn?.dispatchResult?.deferredToActiveRun) trace?.("info", "delivery_deferred");
        else if (!observations?.observed) trace?.("info", "delivery_not_visible");
      }
      const final = receipt?.counts?.final;
      if (!receipt?.hasPendingDelivery && final?.delivered > 0 &&
          final.failedBeforeSend === 0 && final.failedAfterSend === 0) {
        confirmedFinalReply = lastAcceptedFinalReply;
      }
    } catch (error) {
      // An unknown SDK failure leaves ownership ambiguous. A rejected snapshot
      // or explicit abort can roll back only files still owned by this turn.
      const changed = error instanceof InboundConfigChangedError;
      const cancelled = abortSignal.aborted && error === abortSignal.reason;
      if (!changed && !cancelled) releaseStoredAttachments(stored);
      trace?.(abortSignal.aborted ? "info" : "error", abortSignal.aborted ? "dispatch_cancelled" :
        changed ? "inbound_config_changed" : "dispatch_failed",
        abortSignal.aborted || changed ? undefined : diagnostic.fields(failureReason(error)));
      if (!changed && !abortSignal.aborted && failureReason(error) !== "aborted") await reportHandoffFailure();
      // Approvals use their own queue without installing a stop target.
      if (trace && changed) error.reported = true;
      if (!turnStop?.signal.aborted || !cancelled) {
        if (trace && turnStop) throw new ReportedQueueDispatchError();
        throw error;
      }
    } finally {
      // Idle queue entries hold neither an abort target nor tool authority.
      finishDispatch();
      reactions?.finish(abortSignal.aborted ? "aborted" : reactionResult);
      unwatch?.();
      abortSignal.removeEventListener("abort", stopTyping);
      stopTyping();
      const previousStage = diagnostic.stage;
      diagnostic.stage = "cleanup";
      await card?.close(confirmedFinalReply, failedWithoutReply, allowWait);
      diagnostic.stage = previousStage;
    }
    return true;
  } finally {
    discardStoredAttachments(stored);
  }
}

export function normalizeTarget(to: unknown): string | undefined {
  if (typeof to !== "string") return;
  const id = to.startsWith(targetPrefix) ? to.slice(targetPrefix.length) : to;
  if (id.startsWith("channel:") && isId(id.slice(8))) return id.slice(8);
  if (id.startsWith("user:") && isId(id.slice(5))) return id;
  return isId(id) ? id : undefined;
}
