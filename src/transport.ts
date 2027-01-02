import { failureReason, rejectionReason, tagFailure } from "./failure.ts";
import { gatewayPresence, type FluxerPresence } from "./presence.ts";
import type { ChannelMetadata } from "./behavior.ts";
import { inboundStickers } from "./stickers.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import {
  ChannelType,
  DEFAULT_INSTANCE_ENDPOINTS,
  GatewayOpcodes,
  INSTANCE_DISCOVERY_PATH,
  MessageFlags,
  OverwriteType,
  PermissionFlags,
  MessageReferenceType,
  MessageType,
  Routes,
} from "@fluxerjs/core";
import { FormDataEncoder } from "form-data-encoder";
import { GatewayCloseCodes, WebSocketManager, shouldReconnectOnClose } from "@fluxerjs/ws";
import { storeAttachments, normalizeAttachments } from "./inbound-attachments.ts";
import type { MediaStreamWriter } from "./inbound-attachments.ts";
import type { AttachmentLimits } from "./attachment-limits.ts";
import { downloadVoice, normalizeVoiceAttachment } from "./inbound-voice.ts";
import { untilAborted } from "./abortable-wait.ts";
import type { AudioBudgetReader, DownloadedVoice, VoiceAttachment, VoiceEndpoints } from "./inbound-voice.ts";
import { voiceLimitsFromDiscovery, type VoiceLimits } from "./outbound-voice.ts";
import { attachmentUploadTimeoutMs, mediaTransferTimeoutMs, type OutboundAttachmentTiming } from "./attachment-limits.ts";
import { OutboundAttachmentError } from "./outbound-attachment-error.ts";
import type { OutboundAttachment } from "./outbound-attachments.ts";

export interface FluxerMessage {
  publicThread?: true;
  thread?: import("./threads.ts").ThreadIdentity;
  id: string;
  scope?: "direct";
  guildId?: string;
  channelId: string;
  senderId: string;
  senderName?: string;
  senderIsBot: boolean;
  text: string;
  mentionedIds: string[];
  stickers?: ReturnType<typeof inboundStickers>;
  referencedAuthorId?: string;
  referencedText?: { content: string; authorIsBot: boolean };
  referenceId?: string;
  inboundAttachments?: ReturnType<typeof normalizeAttachments>;
  voiceMessage?: { attachment?: VoiceAttachment; live?: import("./live-ingress.ts").LiveInput };
}

// This is an addition reported by the wire gateway, not proof of any
// permission, member role, or OpenClaw session.
export interface FluxerReaction {
  messageId: string;
  guildId?: string;
  channelId: string;
  userId: string;
  emoji: string;
}

export const messageTextLimit = 3_900;

export interface SendOptions { linkPreview?: boolean; signal?: AbortSignal; silent?: boolean; singleAttempt?: boolean; mentionUsers?: readonly string[] }

export function validatePoll(poll: { question: string; content?: string; options: string[]; maxSelections?: number; durationHours?: number }) {
  const valid = (value: unknown, max: number) => typeof value === "string" && value.trim().length > 0 && value.length <= max;
  if (!valid(poll?.question, 300) || !Array.isArray(poll.options) || poll.options.length < 2 ||
      poll.options.length > 10 || !poll.options.every(option => valid(option, 55)) ||
      (poll.content !== undefined && !valid(poll.content, messageTextLimit)) ||
      (poll.durationHours !== undefined && (!Number.isInteger(poll.durationHours) || poll.durationHours < 1 || poll.durationHours > 768))) {
    throw new TransportError("Invalid Fluxer poll question, options, content or duration");
  }
  if (poll.maxSelections !== undefined && poll.maxSelections !== 1 && poll.maxSelections !== poll.options.length) {
    throw new TransportError("Fluxer supports single choice or unrestricted multiple choice");
  }
}

export type CommunityJoin = {
  guildId: string; userId: string; username: string; nickname?: string; globalName?: string; joinedAt: number;
};

export interface Transport {
  inspectOutboundThread?(id: string): Promise<{ guildId: string; thread: import("./threads.ts").ThreadIdentity } | undefined>;
  inspectThread?(message: FluxerMessage): Promise<import("./threads.ts").ThreadIdentity | undefined>;
  threadStarter?(message: FluxerMessage, account: import("./channel.ts").Account): Promise<string | undefined>;
  greetingRead?(guildId: string, resource: "guild" | "member" | "channels", signal: AbortSignal): Promise<unknown>;
  voiceHuman?(guildId: string, userId: string, signal: AbortSignal, display?: (name: string) => void): Promise<boolean | undefined>;
  setPresence(value: FluxerPresence | undefined): void;
  voiceSessionSource?(policy: import("./share-call.ts").ShareConfig, source: string): Promise<string>;
  voiceGateway?(): WebSocketManager;
  readonly signal: AbortSignal;
  botId: string;
  resolveOutboundChannel(channelId: string, signal?: AbortSignal, textOnly?: boolean): Promise<{ kind: "direct" } | { kind: "community"; guildId: string } | undefined>;
  openDirectConversation(recipientId: string, signal?: AbortSignal): Promise<string>;
  resolveCommunityChannelMetadata?(channelId: string, guildId: string, classifyText?: boolean): Promise<ChannelMetadata | undefined>;
  isPrivateTextChannel?(channelId: string, guildId: string): Promise<boolean>;
  readIngressMessage(channelId: string, messageId: string, guildId: string | undefined, senderId: string,
    signal: AbortSignal): Promise<FluxerMessage | undefined>;
  isHumanReviewer(channelId: string, guildId: string | undefined, userId: string): Promise<boolean>;
  isDirectConversation(channelId: string, senderId: string, signal?: AbortSignal): Promise<boolean>;
  send(channelId: string, text: string, replyToId?: string, options?: SendOptions & { transcriptEmbed?: boolean }): Promise<string>;
  listPins(channelId: string, page: { limit?: number; before?: string }, signal?: AbortSignal): Promise<{
    pins: { messageId: string; authorId: string; content: string; pinnedAt: string }[];
    hasMore: boolean;
  }>;
  setPinned(channelId: string, messageId: string, pinned: boolean, signal?: AbortSignal): Promise<void>;
  readPoll(channelId: string, messageId: string, signal?: AbortSignal): Promise<object>;
  sendPoll(channelId: string, poll: { question: string; content?: string; options: string[]; maxSelections?: number; durationHours?: number }, signal?: AbortSignal, silent?: boolean, preview?: boolean): Promise<string>;
  sendStickers(channelId: string, ids: string[], signal?: AbortSignal): Promise<string>;
  setOwnReaction(channelId: string, messageId: string, emoji: string, remove: boolean, signal?: AbortSignal): Promise<void>;
  editText(channelId: string, messageId: string, text: string, signal?: AbortSignal): Promise<void>;
  deleteMessage(channelId: string, messageId: string): Promise<void>;
  sendAttachments(channelId: string, attachments: readonly OutboundAttachment[], caption?: string,
    replyToId?: string, options?: SendOptions & { timing?: OutboundAttachmentTiming }): Promise<string>;
  readonly voiceLimits: VoiceLimits;
  sendVoice(channelId: string, bytes: Buffer, metadata: { duration: number; waveform: string },
    replyToId?: string, options?: SendOptions): Promise<string>;
  typing(channelId: string): Promise<void>;
  storeAttachments(message: FluxerMessage, signal?: AbortSignal): ReturnType<typeof storeAttachments>;
  downloadVoice(message: FluxerMessage, signal: AbortSignal, cfg: Parameters<AudioBudgetReader>[0]["cfg"]): Promise<DownloadedVoice | undefined>;
  stop(): Promise<void>;
}

interface TransportOptions {
  presence?: FluxerPresence;
  saveMediaStream: MediaStreamWriter;
  inboundAttachmentLimits?: AttachmentLimits;
  resolveAudioInputBudget: AudioBudgetReader;
  linkPreview?: boolean;
  includeReplyContext?: boolean;
  origin: string;
  token: string;
  signal: AbortSignal;
  onJoin?: (member: CommunityJoin) => void;
  onMessage: (message: FluxerMessage) => void;
  onReaction?: (reaction: FluxerReaction) => void | Promise<void>;
  onVoiceState?: (event: string, data: unknown) => void;
  onReady: () => void;
  onError: (event: string) => void;
}

class TransportError extends Error {}
export class SendRejectedError extends TransportError {}
class RequestIoError extends TransportError {}

const SNOWFLAKE = /^[0-9]{1,20}$/;
const snowflake = (value: unknown): value is string =>
  typeof value === "string" && SNOWFLAKE.test(value);
export const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const maxProviderId = "9223372036854775807";
// A leading explicit tag cannot be part of a Markdown quote or code span.
export function explicitMentionUsers(text: string, value: unknown): string[] {
  const prefix = text.match(/^(?:<@[1-9][0-9]{0,18}>(?: +|$))+/)?.[0] ?? "";
  const present = new Set([...prefix.matchAll(/<@([0-9]+)>/g)].map((match) => match[1]));
  if (!Array.isArray(value) || !value.length || value.length > 100 ||
      !value.every((id) => typeof id === "string" && present.has(id) &&
        (id.length < maxProviderId.length || id <= maxProviderId))) {
    throw new Error("Fluxer mention IDs must match leading <@ID> tags");
  }
  return [...new Set<string>(value)];
}

const directId = (value: unknown): value is string =>
  snowflake(value) && value[0] !== "0" && (value.length < maxProviderId.length ||
    (value.length === maxProviderId.length && value <= maxProviderId));

function matchesDirectPeer(channel: Record<string, unknown>, peer: string) {
  return channel.type === ChannelType.DM && channel.guild_id == null &&
    Array.isArray(channel.recipients) && channel.recipients.length === 1 &&
    record(channel.recipients[0])?.id === peer;
}

function oneShotJson(payload: object) {
  return ReadableStream.from([Buffer.from(JSON.stringify(payload))]);
}

// Both batch producers in the gateway cap individual frames at 512 entries.
const reactionBatchLimit = 512;
const providerSnowflake = (value: unknown): value is string =>
  snowflake(value) && value[0] !== "0" &&
  (value.length < 20 || value <= "18446744073709551615");
const unicodeReactionEmoji = /^\p{RGI_Emoji}$/v;
// Some clients emit the unqualified form of a Unicode keycap. The combining
// keycap mark is still mandatory; plain digits are not emoji reactions.
const unqualifiedKeycap = /^[0-9#*]\u20E3$/u;

function* normalizeReactions(type: string, value: unknown): Generator<FluxerReaction> {
  const data = record(value);
  if (!data || !providerSnowflake(data.channel_id) || !providerSnowflake(data.message_id)) return;
  const guildId = data.guild_id ?? undefined;
  if (guildId !== undefined && !providerSnowflake(guildId)) return;
  const scope = {
    channelId: data.channel_id, messageId: data.message_id,
    ...(guildId === undefined ? {} : { guildId }),
  };

  let additions: unknown[];
  if (type === "MESSAGE_REACTION_ADD") {
    if ("reactions" in data) return;
    additions = [data];
  } else {
    if (!Array.isArray(data.reactions) || data.reactions.length > reactionBatchLimit ||
        "user_id" in data || "emoji" in data || "member" in data) return;
    additions = data.reactions;
  }
  for (const addition of additions) {
    const entry = record(addition);
    if (!entry || !providerSnowflake(entry.user_id)) continue;
    // In a batch only the enclosing frame defines target scope. Never merge
    // entry-level overrides or infer actor identity from member metadata.
    if (entry !== data && ("channel_id" in entry || "message_id" in entry || "guild_id" in entry)) continue;
    if (entry.member != null) {
      const member = record(entry.member);
      if (!member || (member.user !== undefined && record(member.user)?.id !== entry.user_id)) continue;
    }
    const emoji = record(entry.emoji);
    if (!emoji || emoji.id != null || (emoji.animated !== undefined && emoji.animated !== false) ||
        typeof emoji.name !== "string" ||
        (!unicodeReactionEmoji.test(emoji.name) && !unqualifiedKeycap.test(emoji.name))) continue;
    yield { ...scope, userId: entry.user_id, emoji: emoji.name };
  }
}

function wireUser(value: unknown) {
  const user = record(value);
  if (!user || !snowflake(user.id)) return;
  // Wire users may omit bot/system for human users. Don't let the SDK coerce a
  // malformed value or reuse a hydrated user's cached bot flag.
  if (user.bot !== undefined && typeof user.bot !== "boolean") return;
  if (user.system !== undefined && typeof user.system !== "boolean") return;
  if (user.system === true) return;
  return { id: user.id, bot: user.bot === true, name: user.global_name ?? user.username };
}

// Only native gateway posts and freshly fetched recovery posts pass this
// boundary. A reaction, live transcript or copied message is not a new post.
const nativeAuthors = new WeakMap<FluxerMessage, string>();
export function hasNativeHumanAuthor(message: FluxerMessage) {
  return message.senderIsBot === false && nativeAuthors.get(message) === message.senderId;
}

function normalizeMessage(
  value: unknown, voiceEndpoints: VoiceEndpoints, inboundAttachmentLimits?: AttachmentLimits, includeReplyContext?: boolean,
): FluxerMessage | undefined {
  const data = record(value);
  if (!data || (data.type !== MessageType.Default && data.type !== MessageType.Reply)) return;
  if (!snowflake(data.id) || !snowflake(data.channel_id) || data.webhook_id != null) return;
  if (typeof data.content !== "string" || !Array.isArray(data.mentions)) return;
  const guildId = data.guild_id ?? undefined;
  if (guildId !== undefined && !snowflake(guildId)) return;
  // A missing guild does not distinguish a one-to-one DM from a group DM
  // or an incomplete event. Use the channel type from the raw dispatch.
  if (data.channel_type === ChannelType.GroupDM || data.channel_type === ChannelType.PrivateThread ||
      data.channel_type === ChannelType.AnnouncementThread) return;
  const direct = data.channel_type === ChannelType.DM;
  if (direct ? guildId !== undefined : guildId === undefined) return;
  const author = wireUser(data.author);
  if (!author) return;

  const mentionedIds = new Set<string>();
  for (const mention of data.mentions) {
    const id = record(mention)?.id;
    if (!snowflake(id)) return;
    mentionedIds.add(id);
  }

  let referenceId: string | undefined;
  let referencedAuthorId: string | undefined;
  let referencedText: FluxerMessage["referencedText"];
  if (data.type === MessageType.Reply) {
    const reference = record(data.message_reference);
    if (!reference || !snowflake(reference.message_id) || reference.channel_id !== data.channel_id ||
        (reference.guild_id != null && reference.guild_id !== guildId) ||
        (reference.type !== undefined && reference.type !== MessageReferenceType.Default)) return;
    referenceId = reference.message_id;
    if (data.referenced_message != null) {
      const original = record(data.referenced_message);
      if (!original || original.id !== referenceId || original.channel_id !== data.channel_id ||
          (original.guild_id != null && original.guild_id !== guildId) || original.webhook_id != null) return;
      const originalAuthor = wireUser(original.author);
      if (!originalAuthor) return;
      referencedAuthorId = originalAuthor.id;
      if (includeReplyContext && original.id !== data.id &&
          (original.type === MessageType.Default || original.type === MessageType.Reply) &&
          typeof original.content === "string" && original.content.trim()) {
        referencedText = { content: original.content, authorIsBot: originalAuthor.bot };
      }
    }
  }

  const stickers = direct ? [] : inboundStickers(data.stickers);
  const senderName = typeof author.name === "string"
    ? author.name.replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, 128).replace(/[\uD800-\uDBFF]$/, "")
    : "";
  // The native recorder sends an empty body with the voice flag. Do not
  // reinterpret captions or ordinary audio uploads as speech.
  const voice = typeof data.flags === "number" && Number.isInteger(data.flags) &&
    data.flags >= 0 && data.flags <= 0xffffffff && (data.flags & MessageFlags.VoiceMessage) !== 0 &&
    !data.content.trim();
  const attachment = voice && Array.isArray(data.attachments) && data.attachments.length === 1
    ? normalizeVoiceAttachment(data.attachments[0], voiceEndpoints, { channelId: data.channel_id, messageId: data.id })
    : undefined;
  const inboundAttachments = voice ? undefined : normalizeAttachments(
    data.attachments, voiceEndpoints.mediaOrigins, data.channel_id, inboundAttachmentLimits,
  );
  const message: FluxerMessage = {
    ...(data.channel_type === ChannelType.PublicThread ? { publicThread: true } : {}),
    id: data.id, ...(direct ? { scope: "direct" } : { guildId }), channelId: data.channel_id,
    senderId: author.id, ...(senderName ? { senderName } : {}), senderIsBot: author.bot,
    ...(stickers.length ? { stickers } : {}),
    text: data.content, mentionedIds: [...mentionedIds],
    ...(referenceId === undefined ? {} : { referenceId }),
    ...(referencedAuthorId === undefined ? {} : { referencedAuthorId }),
    ...(referencedText === undefined ? {} : { referencedText }),
    ...(inboundAttachments && (inboundAttachments.attachments.length ||
      inboundAttachments.failures.size || inboundAttachments.limitViolation) ? { inboundAttachments } : {}),
    ...(voice ? { voiceMessage: attachment ? { attachment } : {} } : {}),
  };
  if (!author.bot) nativeAuthors.set(message, author.id);
  return message;
}

function endpoint(value: unknown, protocol: "https:" | "wss:") {
  if (typeof value !== "string" || !/^\w+:\/\/[^/]/.test(value) ||
      /[?#@\\\s\p{Cc}]/u.test(value)) return;
  try {
    const parsed = new URL(value);
    if (parsed.protocol === protocol && !parsed.username && !parsed.password) return parsed;
  } catch { /* Invalid endpoint. */ }
}

// Fluxer.js 3.4 moved Cloud to fluxer.com. Keep the former split hosts
// scoped to their original bootstrap; never follow redirects between origins.
const legacyCloud = {
  marketing: "https://fluxer.app",
  api_public: "https://api.fluxer.app",
  api_client: "https://web.fluxer.app/api",
  gateway: "wss://gateway.fluxer.app",
  media: "https://fluxerusercontent.com",
};

function validatedDiscovery(value: unknown, origin: string) {
  const endpoints = record(record(value)?.endpoints);
  const api = endpoint(endpoints?.api_public, "https:");
  const gateway = endpoint(endpoints?.gateway, "wss:");
  const official = origin === DEFAULT_INSTANCE_ENDPOINTS.marketing ? DEFAULT_INSTANCE_ENDPOINTS
    : origin === legacyCloud.marketing ? legacyCloud : undefined;
  // The official service explicitly uses split hosts; self-hosts must proxy
  // both endpoints on the configured authority. Never trust arbitrary discovery origins.
  if (!api || !gateway ||
      (api.origin !== origin && !(official && api.origin === new URL(official.api_public).origin)) ||
      (gateway.origin !== origin.replace(/^https:/, "wss:") &&
       !(official && gateway.origin === official.gateway))) {
    throw new TransportError("fluxer_discovery_endpoint_rejected");
  }
  const baseOf = (url: URL) => url.href.replace(/\/+$/, "").replace(/\/v\d+$/i, "");
  const apiBase = baseOf(api);
  const client = endpoint(endpoints?.api_client, "https:");
  const clientBase = client && (client.origin === origin ||
    (official && baseOf(client) === official.api_client)) ? baseOf(client) : undefined;
  const voiceEndpoints: VoiceEndpoints = {
    mediaOrigins: official ? [origin, official.media] : [origin],
    apiBases: [apiBase, apiBase + "/v1", ...(clientBase ? [clientBase, clientBase + "/v1"] : [])],
    api: apiBase + "/v1",
  };
  return { apiBase, gateway: gateway.href, voiceEndpoints };
}

// Fluxer serializes permission masks as decimal strings.
export function permissionBits(value: unknown): bigint | undefined {
  return typeof value === "string" && /^[0-9]{1,39}$/.test(value) ? BigInt(value) : undefined;
}

function checkPinStatus(status: number, expected: 200 | 204) {
  if (status === expected) return;
  if (status === 403) throw new TransportError("Fluxer denied the pin action. Check bot permissions and channel restrictions.");
  if (status === 404) throw new TransportError("Fluxer pin channel or message unavailable");
  if (status === 429) throw tagFailure(new TransportError("fluxer_rate_limited"), "rate_limited");
  throw new TransportError("Fluxer pin action unconfirmed");
}

async function pollDenial(response: Response): Promise<boolean> {
  const reader = response.body?.getReader();
  if (!reader) return false;
  const bytes = new Uint8Array(4096);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.length > bytes.length) return false;
      bytes.set(value, length);
      length += value.length;
    }
    return record(JSON.parse(new TextDecoder().decode(bytes.subarray(0, length))))?.code === "POLLS_UNAVAILABLE";
  } catch {
    return false;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

async function request(url: string, signal: AbortSignal, token?: string, method = "GET", body?: object, inspectPollDenial = false) {
  try {
    const upload = body instanceof FormDataEncoder ? body : undefined;
    const stream = upload ? ReadableStream.from(upload.encode()) : body instanceof ReadableStream ? body : undefined;
    const response = await fetch(url, {
      method, signal, redirect: "error",
      headers: {
        Accept: "application/json",
        ...(token ? { Authorization: `Bot ${token}` } : {}),
        ...upload?.headers,
        ...(body && !upload ? { "Content-Type": "application/json" } : {}),
      },
      // A stream has no reusable source for native fetch to replay on HTTP 421.
      ...(stream ? { body: stream, duplex: "half" as const }
        : body ? { body: JSON.stringify(body) } : {}),
    });
    if (response.ok) {
      const text = await response.text();
      return { status: response.status, data: text ? JSON.parse(text) as unknown : undefined };
    }
    // Don't expose bodies, endpoint URLs, SDK errors or abort reasons to callers.
    // A non-2xx status already received remains usable even if discarding
    // the irrelevant response body races with cancellation.
    if (inspectPollDenial && response.status === 403) {
      return { status: 403, data: undefined, pollUnavailable: await pollDenial(response) };
    }
    if (method === "GET" || upload) await response.body?.cancel().catch(() => {});
    else await response.body?.cancel();
    return { status: response.status, data: undefined, retryAfter: response.headers.get("Retry-After") };
  } catch (error) {
    if (signal.aborted) throw tagFailure(new RequestIoError("fluxer_request_aborted"), "aborted");
    // Invalid JSON is a provider response, not a lost connection.
    if (error instanceof SyntaxError) throw new TransportError("fluxer_request_failed");
    const reason = failureReason(error);
    throw tagFailure(new RequestIoError("fluxer_request_failed"), reason === "unknown" || reason === "type" ? "request_failed" : reason);
  }
}

export function validBotToken(token: unknown): token is string {
  return typeof token === "string" && /^[\x21-\x7e]+$/.test(token);
}

function validateConnection(origin: string, token: string) {
  const bootstrap = endpoint(origin, "https:");
  if (!bootstrap || !/^https:\/\/[^/]+\/?$/i.test(origin)) {
    throw new TransportError("fluxer_origin_invalid");
  }
  if (!validBotToken(token)) throw tagFailure(new TransportError("fluxer_token_invalid"), "invalid_token");
  return bootstrap;
}

// Status checks share startup's discovery and redirect rules without opening
// a gateway connection or going through outbound delivery's retry policy.
export function createStatusReader(origin: string, token: string) {
  const bootstrap = validateConnection(origin, token);
  let api: string | undefined;
  return async (path: string, signal: AbortSignal, search?: object) => {
    signal.throwIfAborted();
    if (!api) {
      const discovery = await request(bootstrap.origin + INSTANCE_DISCOVERY_PATH, signal);
      if (discovery.status !== 200) return { ...discovery, discovery: true };
      api = validatedDiscovery(discovery.data, bootstrap.origin).apiBase + "/v1";
      signal.throwIfAborted();
    }
    if (search && path !== Routes.searchMessages()) throw new TransportError("fluxer_request_failed");
    return request(api + path, signal, token, search ? "POST" : "GET", search);
  };
}

export async function createTransport({
  origin, token, signal, presence, onJoin, onMessage, onReaction, onVoiceState, onReady, onError, inboundAttachmentLimits, resolveAudioInputBudget, linkPreview = true, includeReplyContext, saveMediaStream,
}: TransportOptions): Promise<Transport> {
  const defaultPresence = presence === undefined ? undefined : gatewayPresence(presence);
  let desiredPresence = defaultPresence;
  const bootstrap = validateConnection(origin, token);
  if (signal.aborted) throw new TransportError("fluxer_startup_aborted");

  const lifetime = new AbortController();
  const startupTimeout = AbortSignal.timeout(30_000);
  const startup = AbortSignal.any([lifetime.signal, startupTimeout]);
  let gateway: WebSocketManager | undefined;
  let startupComplete = false;
  let readyResolve: ((id: string) => void) | undefined;
  let readyReject: ((reason: Error) => void) | undefined;
  const abortStartup = () => readyReject?.(new TransportError(
    lifetime.signal.aborted ? "fluxer_startup_aborted" : "fluxer_startup_timeout",
  ));
  function stopNow() {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    signal.removeEventListener("abort", stopNow);
    gateway?.destroy();
  }
  signal.addEventListener("abort", stopNow, { once: true });

  try {
    const discovered = await request(bootstrap.origin + INSTANCE_DISCOVERY_PATH, startup);
    const { apiBase, gateway: gatewayUrl, voiceEndpoints } = validatedDiscovery(discovered.data, bootstrap.origin);
    const api = apiBase + "/v1";
    const info = await request(api + "/gateway/bot", startup, token);
    if (info.status === 401 || info.status === 403) throw tagFailure(new TransportError("fluxer_gateway_auth_failed"), "authentication");
    const registration = record(info.data);
    const gatewayEndpoint = endpoint(registration?.url, "wss:");
    if (!gatewayEndpoint || gatewayEndpoint.href !== gatewayUrl) {
      throw new TransportError("fluxer_gateway_endpoint_rejected");
    }
    const shards = registration?.shards;
    if (typeof shards !== "number" || !Number.isSafeInteger(shards) || shards < 1) {
      throw new TransportError("fluxer_gateway_registration_invalid");
    }
    if (startup.aborted) throw new TransportError("fluxer_startup_aborted");

    // Use the SDK's wire manager for reconnect, heartbeats and RESUME. The core
    // Client hydrates/caches identities and REST automatically follows redirects;
    // a fixed gateway registration and redirect-free fetch keep both boundaries explicit.
    gateway = new WebSocketManager({
      token, debug: false, version: "1",
      rest: { get: async () => ({ url: gatewayUrl, shards }) },
    });
    const ready = new Promise<string>((resolve, reject) => {
      readyResolve = resolve;
      readyReject = reject;
    });
    startup.addEventListener("abort", abortStartup, { once: true });
    let botId: string | undefined;
    // Keep known shard identities during a reconnect: the gateway can replay
    // MESSAGE_CREATE before RESUMED. No shard delivers until it has sent READY.
    const identified = new Set<number>();
    const online = new Set<number>();

    const report = (event: string) => {
      try { onError(event); } catch { /* Observer errors must not leak or escape the SDK. */ }
    };
    const fail = (event: string) => {
      readyReject?.(new TransportError(event));
      stopNow();
      if (startupComplete) report(event);
    };
    // Send through this manager's in-process SDK shard. The manager-level send
    // discards the strategy promise, including any socket write error.
    function openPresenceShard(shardId: number) {
      const shard = gateway?.getShard(shardId);
      // SDK status 2 is open; shard.send silently skips a closing socket.
      if (shard?.status !== 2) throw new TransportError("fluxer_gateway_disconnected");
      return shard;
    }
    function publishPresence(shardId: number, data: ReturnType<typeof gatewayPresence>) {
      const shard = openPresenceShard(shardId);
      try { shard.send({ op: GatewayOpcodes.PresenceUpdate, d: data }); }
      catch { throw new TransportError("fluxer_presence_send_failed"); }
    }
    function restorePresence(shardId: number) {
      if (!desiredPresence) return;
      try { publishPresence(shardId, desiredPresence); }
      catch { report("fluxer_presence_send_failed"); }
    }
    const markOnline = (shardId: number) => {
      restorePresence(shardId);
      const recovering = startupComplete && online.size < shards;
      online.add(shardId);
      if (online.size !== shards || !botId) return;
      if (!startupComplete) readyResolve?.(botId);
      else if (recovering) notifyReady();
    };
    function notifyReady() {
      try { onReady(); } catch { report("fluxer_ready_handler_failed"); }
    }

    // A pooled socket can emit in another account's or a retired instance's
    // async context. Capture this account at registration, including on RESUME.
    gateway.on("ready", AsyncLocalStorage.bind(({ shardId, data }: { shardId: number; data: unknown }) => {
      if (lifetime.signal.aborted) return;
      const payload = record(data);
      const user = wireUser(payload?.user);
      if (!user?.bot || typeof payload?.session_id !== "string" || !payload.session_id ||
          (botId && botId !== user.id)) {
        fail("fluxer_gateway_identity_invalid");
        return;
      }
      botId = user.id;
      if (shards === 1) onVoiceState?.("READY", payload);
      identified.add(shardId);
      markOnline(shardId);
    }));
    gateway.on("resumed", AsyncLocalStorage.bind((shardId: number) => {
      if (!lifetime.signal.aborted && identified.has(shardId)) markOnline(shardId);
    }));
    gateway.on("close", AsyncLocalStorage.bind(({ shardId, code }: { shardId: number; code: number }) => {
      if (lifetime.signal.aborted) return;
      online.delete(shardId);
      if (!shouldReconnectOnClose(code)) {
        fail(code === GatewayCloseCodes.AuthenticationFailed
          ? "fluxer_gateway_auth_failed" : "fluxer_gateway_closed");
      } else if (startupComplete) {
        report("fluxer_gateway_disconnected");
      }
    }));
    gateway.on("error", AsyncLocalStorage.bind(() => {
      if (!lifetime.signal.aborted && startupComplete) report("fluxer_gateway_error");
    }));
    gateway.on("dispatch", AsyncLocalStorage.bind(({ shardId, payload }: { shardId: number; payload: unknown }) => {
      if (lifetime.signal.aborted || !identified.has(shardId)) return;
      const frame = record(payload);
      if (frame?.op !== GatewayOpcodes.Dispatch) return;
      if (shards === 1 && (frame.t === "VOICE_STATE_UPDATE" || frame.t === "GUILD_CREATE" || frame.t === "GUILD_DELETE")) {
        onVoiceState?.(frame.t, frame.d);
        return;
      }
      if (frame.t === "GUILD_MEMBER_ADD" && onJoin) {
        const member = record(frame.d);
        const profile = record(member?.user);
        const user = wireUser(profile);
        if (!member || !profile || !user || user.bot || user.id === botId || !snowflake(member.guild_id) ||
            typeof member.joined_at !== "string" || !Number.isFinite(Date.parse(member.joined_at)) ||
            typeof profile.username !== "string" || !profile.username.trim()) return;
        try {
          onJoin({ guildId: member.guild_id, userId: user.id, username: profile.username,
            joinedAt: Date.parse(member.joined_at),
            nickname: typeof member.nick === "string" ? member.nick : undefined,
            globalName: typeof profile.global_name === "string" ? profile.global_name : undefined });
        } catch { report("fluxer_join_handler_failed"); }
        return;
      }
      if (frame.t === "MESSAGE_CREATE") {
        const message = normalizeMessage(frame.d, voiceEndpoints, inboundAttachmentLimits, includeReplyContext);
        if (!message) return;
        try { onMessage(message); } catch { report("fluxer_message_handler_failed"); }
        return;
      }
      if (!onReaction || (frame.t !== "MESSAGE_REACTION_ADD" && frame.t !== "MESSAGE_REACTION_ADD_MANY")) return;
      const reactionFailed = () => report("fluxer_reaction_handler_failed");
      for (const reaction of normalizeReactions(frame.t, frame.d)) {
        if (lifetime.signal.aborted) break;
        try {
          const result = onReaction(reaction);
          if (result) void result.catch(reactionFailed);
        } catch { reactionFailed(); }
      }
    }));

    const [, id] = await Promise.all([gateway.connect(), ready]);
    if (startup.aborted) throw new TransportError("fluxer_startup_aborted");
    startupComplete = true;

    notifyReady();

    const voiceLimits = voiceLimitsFromDiscovery(discovered.data);
    const post = (route: string, timeout: number, body?: object, signal?: AbortSignal, inspectPollDenial = false) =>
      request(api + route, AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]),
        token, "POST", body, inspectPollDenial);
    function messageEnvelope(channelId: string, replyToId?: string) {
      requireActive();
      if (!snowflake(channelId) || (replyToId !== undefined && !snowflake(replyToId))) {
        throw tagFailure(new TransportError("fluxer_message_target_invalid"), "invalid_target");
      }
      return {
        allowed_mentions: { parse: [], replied_user: false },
        ...(replyToId === undefined ? {} : { message_reference: { channel_id: channelId, message_id: replyToId } }),
      };
    }
    function writeDiagnostic(status: number, code: string, operation: string) {
      if (status === 401) return code + ": Fluxer rejected bot authentication (HTTP 401).";
      if (status === 403) return code + ": Fluxer denied " + operation + " (HTTP 403). Check bot permissions and destination restrictions.";
      return code;
    }
    function checkWriteRejection(status: number, message: string) {
      if (status === 429) throw tagFailure(new SendRejectedError("fluxer_rate_limited"), "rate_limited");
      if (status >= 400 && status < 500 && status !== 408) throw tagFailure(new SendRejectedError(message), rejectionReason(status));
    }
    function confirmedId(result: Awaited<ReturnType<typeof request>>, rejection = "fluxer_send_unconfirmed") {
      checkWriteRejection(result.status, rejection);
      const messageId = record(result.data)?.id;
      if (!snowflake(messageId)) throw tagFailure(new TransportError("fluxer_send_unconfirmed"), rejectionReason(result.status));
      return messageId;
    }
    function requireActive() {
      if (lifetime.signal.aborted) throw new TransportError("fluxer_transport_stopped");
    }
    function validateText(text: string) {
      if (typeof text !== "string" || !text.trim() || text.length > messageTextLimit) {
        throw new TransportError("fluxer_message_text_invalid");
      }
    }
    // Retry a transient community GET once inside the original deadline. Never
    // replay a provider write or rely on stale permissions after a failure.
    function communityReader() {
      const active = AbortSignal.any([lifetime.signal, AbortSignal.timeout(5_000)]);
      return async (path: string) => {
        let response = await request(api + path, active, token);
        if (response.status === 429 || (response.status >= 500 && response.status < 600)) {
          const { setTimeout: sleep } = await import("node:timers/promises");
          const header = response.retryAfter?.trim();
          let seconds: number | undefined;
          if (header) {
            try {
              const { parseRetryAfterHeaderSeconds } = await import("openclaw/plugin-sdk/retry-runtime");
              seconds = parseRetryAfterHeaderSeconds(header);
            } catch (error) {
              // Standalone transport without the optional peer: only honor delay-seconds.
              if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND" || !/^\d+$/.test(header)) throw error;
              seconds = Number(header);
            }
          }
          if (seconds !== undefined && seconds >= 5) return;
          await sleep(seconds === undefined ? 500 : seconds * 1000, undefined, { signal: active });
          response = await request(api + path, active, token);
        }
        if (!active.aborted && response.status === 200) return response.data;
      };
    }
    // Classify only the channel GET, never a provider write.
    async function lookupChannel(channelId: string, signal: AbortSignal | undefined, label: string) {
      const cancelled = () => lifetime.signal.aborted || signal?.aborted === true;
      const unavailable = async (result?: { status: number; retryAfter?: string | null }): Promise<never> => {
        const { PlatformMessageNotDispatchedError } = await import("openclaw/plugin-sdk/error-runtime");
        const { parseRetryAfterHeaderSeconds } = await import("openclaw/plugin-sdk/retry-runtime");
        if (cancelled()) throw new PlatformMessageNotDispatchedError(
          label + " cancelled", { retryable: false, cause: undefined },
        );
        const error = new PlatformMessageNotDispatchedError(
          label + " unavailable" + (result ? ` (HTTP ${result.status})` : ""),
          { retryable: true, cause: undefined },
        );
        if (result) {
          const seconds = parseRetryAfterHeaderSeconds(result.retryAfter);
          Object.assign(error, { status: result.status, retryAfterMs: seconds === undefined ? undefined : seconds * 1000 });
        }
        throw error;
      };
      const active = AbortSignal.any([lifetime.signal, AbortSignal.timeout(5_000), ...(signal ? [signal] : [])]);
      let result;
      try {
        result = await request(api + Routes.channel(channelId), active, token);
      } catch (error) {
        if (!(error instanceof RequestIoError)) throw error;
        return unavailable();
      }
      if (cancelled() || result.status === 429 || (result.status >= 500 && result.status < 600)) {
        return unavailable(result);
      }
      return result;
    }
    // Use the same channel snapshot for type, category and visibility. Do not
    // reuse the result across admissions or dispatches: permissions can change.
    async function textVisibility(channel: Record<string, unknown>, guildId: string, active: AbortSignal) {
      if (!Array.isArray(channel.permission_overwrites)) return;
      const overwrites = channel.permission_overwrites.map(record);
      if (overwrites.some(entry => !entry || !snowflake(entry.id) ||
          (entry.type !== OverwriteType.Role && entry.type !== OverwriteType.Member))) return;
      const defaults = overwrites.filter(entry => entry?.type === OverwriteType.Role && entry.id === guildId);
      if (defaults.length > 1) return;
      const overwrite = defaults[0];
      const allow = overwrite ? permissionBits(overwrite.allow) : 0n;
      const deny = overwrite ? permissionBits(overwrite.deny) : 0n;
      if (allow === undefined || deny === undefined) return;
      if ((allow & PermissionFlags.ViewChannel) !== 0n) return "visible" as const;
      const roles = await request(api + Routes.guildRoles(guildId), active, token);
      if (active.aborted || roles.status !== 200 || !Array.isArray(roles.data)) return;
      const matching = roles.data.map(record).filter(role => role?.id === guildId);
      if (matching.length !== 1) return;
      const base = permissionBits(matching[0]?.permissions);
      if (base === undefined) return;
      return (base & PermissionFlags.Administrator) !== 0n ||
        (((base & ~deny) | allow) & PermissionFlags.ViewChannel) !== 0n ? "visible" as const : "private" as const;
    }
    return {
      botId: id,
      setPresence(value) {
        requireActive();
        if (online.size !== shards) throw new TransportError("fluxer_gateway_disconnected");
        const next = value === undefined
          ? defaultPresence ?? gatewayPresence({ status: "online" })
          : gatewayPresence(value);
        // A socket can already be closing before the SDK emits close.
        for (const shardId of online) openPresenceShard(shardId);
        const sent: number[] = [];
        try {
          for (const shardId of online) {
            publishPresence(shardId, next);
            sent.push(shardId);
          }
        } catch (error) {
          // Shard writes are not atomic. Compensate earlier writes now and
          // replay the same baseline on reconnect, even for a first update.
          if (sent.length) {
            desiredPresence ??= gatewayPresence({ status: "online" });
            sent.forEach(restorePresence);
          }
          throw error;
        }
        desiredPresence = next;
      },
      voiceGateway() { requireActive(); return gateway!; },
      async greetingRead(guildId, resource, signal) {
        requireActive();
        if (!snowflake(guildId)) return;
        const path = resource === "guild" ? Routes.guild(guildId)
          : resource === "member" ? Routes.guildMember(guildId, "@me") : Routes.guildChannels(guildId);
        const active = AbortSignal.any([lifetime.signal, signal, AbortSignal.timeout(5000)]);
        const result = await request(api + path, active, token);
        if (result.status === 200 && !active.aborted) return result.data;
      },
      async voiceHuman(guildId, userId, signal, display) {
        if (!snowflake(guildId) || !snowflake(userId)) return;
        const active = AbortSignal.any([lifetime.signal, signal, AbortSignal.timeout(3000)]);
        if (active.aborted) return;
        const result = await request(api + Routes.guildMember(guildId, userId), active, token);
        if (result.status !== 200 || active.aborted) return;
        const user = wireUser(record(result.data)?.user);
        if (user?.id !== userId) return;
        if (display && !user.bot) {
          const nick = record(result.data)?.nick;
          const name = typeof nick === "string" && nick.trim() ? nick : user.name;
          if (typeof name === "string") display(name);
        }
        return !user.bot;
      },
      signal: lifetime.signal,
      async resolveOutboundChannel(channelId, signal, textOnly) {
        requireActive();
        if (!snowflake(channelId)) return;
        const result = await lookupChannel(channelId, signal, "Fluxer community channel lookup");
        const channel = record(result.data);
        if (result.status !== 200 || channel?.id !== channelId) return;
        if (channel.type === ChannelType.DM && channel.guild_id == null) return { kind: "direct" };
        if (channel.type === ChannelType.PublicThread || channel.type === ChannelType.PrivateThread ||
            channel.type === ChannelType.AnnouncementThread) return;
        if (textOnly && channel.type !== ChannelType.GuildText) return;
        if (channel.type !== ChannelType.DM && channel.type !== ChannelType.GroupDM && snowflake(channel.guild_id)) {
          return { kind: "community", guildId: channel.guild_id };
        }
      },
      async voiceSessionSource(policy, source) {
        requireActive();
        const { inspectVoiceSession } = await import("./voice-session.ts");
        return inspectVoiceSession(policy, source, id, communityReader());
      },
      async inspectOutboundThread(target) {
        const { inspectPublicThread } = await import("./threads.ts");
        return inspectPublicThread(target, id, communityReader()).catch(() => undefined);
      },
      async inspectThread(message) {
        const { inspectThread } = await import("./threads.ts");
        return inspectThread(message, id, communityReader()).catch(() => undefined);
      },
      async threadStarter(message, account) {
        const { readThreadStarter } = await import("./threads.ts");
        return readThreadStarter(message, account, id, communityReader()).catch(() => undefined);
      },
      async resolveCommunityChannelMetadata(channelId, guildId, classifyText) {
        if (lifetime.signal.aborted || !snowflake(channelId) || !snowflake(guildId)) return;
        try {
          const result = await lookupChannel(channelId, undefined, "Fluxer channel metadata");
          const data = record(result.data);
          if (result.status !== 200 || data?.id !== channelId || data.guild_id !== guildId || lifetime.signal.aborted) return;
          const kind = data.type === ChannelType.GuildText ? "text" : data.type === ChannelType.GuildVoice ? "voice" : undefined;
          // A thread's parent is a channel, not a category.
          const categoryId = kind && snowflake(data.parent_id) ? data.parent_id : undefined;
          if (!classifyText || kind !== "text") return { kind, categoryId };
          const active = AbortSignal.any([lifetime.signal, AbortSignal.timeout(3_000)]);
          return { kind, categoryId, textVisibility: await textVisibility(data, guildId, active).catch(() => undefined) };
        } catch { return; }
      },
      async isPrivateTextChannel(channelId, guildId) {
        if (lifetime.signal.aborted || !snowflake(channelId) || !snowflake(guildId)) return false;
        // Never reuse a positive result across messages: an administrator can
        // change permissions without changing the channel ID.
        const active = AbortSignal.any([lifetime.signal, AbortSignal.timeout(3_000)]);
        try {
          const result = await request(api + Routes.channel(channelId), active, token);
          const channel = record(result.data);
          if (active.aborted || result.status !== 200 || channel?.id !== channelId ||
              channel.guild_id !== guildId || channel.type !== ChannelType.GuildText) return false;
          return await textVisibility(channel, guildId, active) === "private";
        } catch {
          return false;
        }
      },
      async openDirectConversation(recipientId, signal) {
        requireActive();
        if (!directId(recipientId) || recipientId === id) throw tagFailure(new TransportError("fluxer_dm_recipient_invalid"), "invalid_target");
        if (signal?.aborted) throw tagFailure(new TransportError("fluxer_request_aborted"), "aborted");
        const result = await post(Routes.userMeChannels(), 5_000, oneShotJson({ recipient_id: recipientId }), signal);
        if (result.status === 429) throw tagFailure(new TransportError("fluxer_rate_limited"), "rate_limited");
        const channel = record(result.data);
        if (result.status !== 200 || !channel || !directId(channel.id) || !matchesDirectPeer(channel, recipientId)) {
          const message = writeDiagnostic(result.status, "fluxer_dm_open_unconfirmed", "opening the DM");
          throw tagFailure(new TransportError(message), rejectionReason(result.status));
        }
        return channel.id;
      },
      async readIngressMessage(channelId, messageId, guildId, senderId, signal) {
        requireActive();
        if (!providerSnowflake(channelId) || !providerSnowflake(messageId) || !providerSnowflake(senderId)) return;
        const active = AbortSignal.any([lifetime.signal, signal, AbortSignal.timeout(5_000)]);
        const result = await lookupChannel(channelId, active, "Fluxer recovery target");
        const channel = record(result.data);
        if (result.status !== 200 || !channel || channel.id !== channelId) return;
        if (guildId === undefined ? !matchesDirectPeer(channel, senderId) :
            channel.guild_id !== guildId || (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildVoice)) return;
        const response = await request(api + Routes.channelMessage(channelId, messageId), active, token);
        const data = record(response.data);
        if (active.aborted || response.status !== 200 || !data || data.id !== messageId || data.channel_id !== channelId ||
            (data.guild_id != null && data.guild_id !== guildId) ||
            (data.channel_type != null && data.channel_type !== channel.type)) return;
        // REST can omit gateway-only scope fields. Use only the freshly verified channel.
        const message = normalizeMessage({ ...data, guild_id: guildId, channel_type: channel.type }, voiceEndpoints, inboundAttachmentLimits);
        if (message?.senderId === senderId && !message.senderIsBot) return message;
      },
      async isHumanReviewer(channelId, guildId, userId) {
        requireActive();
        if (!providerSnowflake(userId) || userId === id || !providerSnowflake(channelId)) return false;
        if (guildId !== undefined && !providerSnowflake(guildId)) return false;
        const active = AbortSignal.any([lifetime.signal, AbortSignal.timeout(3000)]);
        const result = await request(api + (guildId ? Routes.guildMember(guildId, userId) : Routes.channel(channelId)), active, token);
        const data = record(result.data);
        if (result.status !== 200 || !data || active.aborted) return false;
        if (!guildId && (data.id !== channelId || !matchesDirectPeer(data, userId))) return false;
        const user = wireUser(guildId ? data.user : (data.recipients as unknown[])[0]);
        return user?.id === userId && !user.bot;
      },
      async isDirectConversation(channelId, senderId, signal) {
        requireActive();
        if (!snowflake(channelId) || !snowflake(senderId) || senderId === id) return false;
        const result = await lookupChannel(channelId, signal, "Fluxer DM participant verification");
        const channel = record(result.data);
        return result.status === 200 && channel?.id === channelId && matchesDirectPeer(channel, senderId);
      },
      async send(channelId, text, replyToId, options) {
        const envelope = messageEnvelope(channelId, replyToId);
        validateText(text);
        const payload = {
          ...envelope,
          ...(options?.transcriptEmbed ? { embeds: [{ description: text, color: 0x33d4bd }] } : { content: text }),
          ...(options?.mentionUsers === undefined ? {} : {
            allowed_mentions: { ...envelope.allowed_mentions, users: explicitMentionUsers(text, options.mentionUsers) },
          }),
          flags: (options?.transcriptEmbed || (options?.linkPreview ?? linkPreview) ? 0 : MessageFlags.SuppressEmbeds) | (options?.silent ? MessageFlags.SuppressNotifications : 0),
        };
        const result = await post(Routes.channelMessages(channelId), 10_000,
          options?.singleAttempt ? oneShotJson(payload) : payload, options?.signal);
        return confirmedId(result, writeDiagnostic(result.status, "fluxer_send_unconfirmed", "the message"));
      },
      async listPins(channelId, { limit, before }, signal) {
        requireActive();
        if (!providerSnowflake(channelId)) throw tagFailure(new TransportError("fluxer_message_target_invalid"), "invalid_target");
        const url = new URL(api + Routes.channelPins(channelId));
        if (limit !== undefined) url.searchParams.set("limit", String(limit));
        if (before !== undefined) url.searchParams.set("before", before);
        const active = AbortSignal.any([lifetime.signal, AbortSignal.timeout(5_000), ...(signal ? [signal] : [])]);
        active.throwIfAborted();
        const result = await request(url.href, active, token);
        active.throwIfAborted();
        checkPinStatus(result.status, 200);
        const page = record(result.data);
        if (!Array.isArray(page?.items) || page.items.length > (limit ?? 50) || typeof page.has_more !== "boolean") {
          throw new TransportError("Invalid Fluxer pin page");
        }
        const pins = page.items.map(value => {
          const item = record(value);
          const message = record(item?.message);
          const authorId = record(message?.author)?.id;
          if (message?.channel_id !== channelId || !providerSnowflake(message.id) || !providerSnowflake(authorId) ||
              typeof item?.pinned_at !== "string" || !Number.isFinite(Date.parse(item.pinned_at)) ||
              (message.content != null && typeof message.content !== "string")) {
            throw new TransportError("Invalid Fluxer pinned message");
          }
          return { messageId: message.id, authorId, content: message.content ?? "", pinnedAt: item.pinned_at };
        });
        return { pins, hasMore: page.has_more };
      },
      async setPinned(channelId, messageId, pinned, signal) {
        requireActive();
        if (!providerSnowflake(channelId) || !providerSnowflake(messageId)) throw tagFailure(new TransportError("fluxer_message_target_invalid"), "invalid_target");
        const active = AbortSignal.any([lifetime.signal, AbortSignal.timeout(5_000), ...(signal ? [signal] : [])]);
        active.throwIfAborted();
        const result = await request(api + Routes.channelPinMessage(channelId, messageId), active, token,
          pinned ? "PUT" : "DELETE");
        checkPinStatus(result.status, 204);
      },
      async readPoll(channelId, messageId, signal) {
        requireActive();
        if (!snowflake(channelId) || !snowflake(messageId)) throw tagFailure(new TransportError("fluxer_message_target_invalid"), "invalid_target");
        const active = AbortSignal.any([lifetime.signal, AbortSignal.timeout(5_000), ...(signal ? [signal] : [])]);
        active.throwIfAborted();
        const result = await request(api + Routes.channelMessage(channelId, messageId), active, token);
        active.throwIfAborted();
        const message = record(result.data);
        const poll = record(message?.poll);
        if (result.status !== 200 || message?.id !== messageId || message.channel_id !== channelId || !poll ||
            typeof poll.expiry !== "string" || !Number.isFinite(Date.parse(poll.expiry))) {
          throw new TransportError("Fluxer poll could not be read in the requested channel");
        }
        const results = record(poll.results);
        const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
        const counts = Array.isArray(results?.answer_counts) ? results.answer_counts.flatMap(value => {
          const entry = record(value);
          return entry && count(entry.id) && count(entry.count) ? [{ answerId: entry.id, count: entry.count }] : [];
        }) : undefined;
        return {
          expiresAt: poll.expiry,
          isFinalized: typeof results?.is_finalized === "boolean" ? results.is_finalized : null,
          ...(count(results?.total_votes) ? { totalVotes: results?.total_votes } : {}),
          ...(counts === undefined ? {} : { counts }),
        };
      },
      async sendPoll(channelId, poll, signal, silent, preview = linkPreview) {
        const envelope = messageEnvelope(channelId);
        validatePoll(poll);
        signal?.throwIfAborted();
        const flags = (preview ? 0 : MessageFlags.SuppressEmbeds) | (silent ? MessageFlags.SuppressNotifications : 0);
        const body = oneShotJson({ ...envelope, ...(flags ? { flags } : {}), ...(poll.content ? { content: poll.content } : {}), poll: {
          question: { text: poll.question },
          answers: poll.options.map(text => ({ poll_media: { text } })),
          allow_multiselect: (poll.maxSelections ?? 1) > 1,
          ...(poll.durationHours === undefined ? {} : { duration: poll.durationHours }),
        } });
        const result = await post(Routes.channelMessages(channelId), 10_000, body, signal, true);
        if (result.pollUnavailable) {
          const { PlatformMessageNotDispatchedError } = await import("openclaw/plugin-sdk/error-runtime");
          throw new PlatformMessageNotDispatchedError(
            "Fluxer rejected the poll (POLLS_UNAVAILABLE). Check the instance's poll experiment and bot assignment.",
            { retryable: false, cause: undefined },
          );
        }
        const message = record(result.data);
        const confirmedPoll = record(message?.poll);
        if (result.status === 429) throw tagFailure(new TransportError("fluxer_rate_limited"), "rate_limited");
        if (result.status < 200 || result.status >= 300 || message?.channel_id !== channelId ||
            record(confirmedPoll?.question)?.text !== poll.question.trim() || !Array.isArray(confirmedPoll?.answers) ||
            confirmedPoll.answers.length !== poll.options.length ||
            !confirmedPoll.answers.every((answer, i) => record(record(answer)?.poll_media)?.text === poll.options[i].trim())) {
          throw new TransportError("fluxer_poll_unconfirmed");
        }
        return confirmedId(result);
      },
      async sendStickers(channelId, ids, signal) {
        const payload = { ...messageEnvelope(channelId), sticker_ids: ids };
        const body = oneShotJson(payload);
        return confirmedId(await post(Routes.channelMessages(channelId), 10_000, body, signal));
      },
      async setOwnReaction(channelId, messageId, emoji, remove, signal) {
        requireActive();
        if (!providerSnowflake(channelId) || !providerSnowflake(messageId)) throw tagFailure(new TransportError("fluxer_message_target_invalid"), "invalid_target");
        const raw = emoji.replace(/^<a?:(\w+:[0-9]+)>$/, "$1");
        const custom = /^(\w+):([0-9]+)$/.exec(raw);
        if (!raw || [...raw].length > 64 || !(custom ? providerSnowflake(custom[2]) :
            unicodeReactionEmoji.test(raw) || unicodeReactionEmoji.test(raw + "\uFE0F") || unqualifiedKeycap.test(raw))) {
          throw new TransportError("fluxer_reaction_emoji_invalid");
        }
        // The SDK route encodes the whole emoji segment, including a custom emoji's colon.
        const result = await request(api + Routes.channelMessageReactionMe(channelId, messageId, raw),
          AbortSignal.any([lifetime.signal, AbortSignal.timeout(3_000), ...(signal ? [signal] : [])]),
          token, remove ? "DELETE" : "PUT");
        if (result.status === 429) throw tagFailure(new TransportError("fluxer_rate_limited"), "rate_limited");
        if (result.status !== 204) throw new TransportError("fluxer_reaction_unconfirmed");
      },
      async editText(channelId, messageId, text, signal) {
        const envelope = messageEnvelope(channelId);
        if (!snowflake(messageId)) throw tagFailure(new TransportError("fluxer_message_target_invalid"), "invalid_target");
        validateText(text);
        const result = await request(api + Routes.channelMessage(channelId, messageId),
          AbortSignal.any([lifetime.signal, AbortSignal.timeout(3_000), ...(signal ? [signal] : [])]),
          token, "PATCH", { ...envelope, content: text });
        checkWriteRejection(result.status, "fluxer_edit_unconfirmed");
        const edited = record(result.data);
        if (result.status !== 200 || edited?.id !== messageId || edited.channel_id !== channelId) {
          throw new TransportError("fluxer_edit_unconfirmed");
        }
      },
      async deleteMessage(channelId, messageId) {
        requireActive();
        if (!snowflake(channelId) || !snowflake(messageId)) throw tagFailure(new TransportError("fluxer_message_target_invalid"), "invalid_target");
        const result = await request(api + Routes.channelMessage(channelId, messageId),
          AbortSignal.any([lifetime.signal, AbortSignal.timeout(3_000)]), token, "DELETE");
        if (result.status === 429) throw tagFailure(new TransportError("fluxer_rate_limited"), "rate_limited");
        if (result.status !== 204) throw new TransportError("fluxer_delete_unconfirmed");
      },
      async sendAttachments(channelId, attachments, caption, replyToId, options) {
        const envelope = messageEnvelope(channelId, replyToId);
        if (caption !== undefined) validateText(caption);
        const form = new FormData();
        form.set("payload_json", JSON.stringify({
          ...envelope,
          content: caption,
          flags: MessageFlags.SuppressEmbeds | (options?.silent ? MessageFlags.SuppressNotifications : 0),
          attachments: attachments.map(({ filename, contentType }, id) => ({ id, filename, content_type: contentType })),
        }));
        let bytes = 0;
        attachments.forEach(({ blob, filename }, id) => {
          form.set(`files[${id}]`, blob, filename);
          bytes += blob.size;
        });
        const upload = new FormDataEncoder(form, "fluxer-" + randomBytes(18).toString("hex"));
        options?.signal?.throwIfAborted();
        requireActive();
        const deadline = AbortSignal.timeout(attachmentUploadTimeoutMs(bytes, options?.timing));
        const active = AbortSignal.any([lifetime.signal, deadline, ...(options?.signal ? [options.signal] : [])]);
        let result: Awaited<ReturnType<typeof request>>;
        try {
          result = await request(api + Routes.channelMessages(channelId), active, token, "POST", upload);
        } catch {
          if (deadline.aborted && active.reason === deadline.reason) {
            throw new OutboundAttachmentError("fluxer_attachment_upload_timeout",
              "Could not confirm attachment delivery: the Fluxer upload timed out.");
          }
          if (active.aborted) throw new OutboundAttachmentError("fluxer_attachment_upload_cancelled",
            "Could not confirm attachment delivery: the Fluxer upload was cancelled.");
          throw new OutboundAttachmentError("fluxer_attachment_upload_unconfirmed",
            "Could not confirm attachment delivery: the Fluxer upload did not return a usable response.");
        }
        const { status, data } = result;
        if (status === 401) throw new OutboundAttachmentError("fluxer_attachment_auth_failed",
          "Fluxer rejected the attachment batch: bot authentication failed.");
        if (status === 403) throw new OutboundAttachmentError("fluxer_attachment_permission_denied",
          "Fluxer rejected the attachment batch: the bot does not have permission.");
        if (status === 413) throw new OutboundAttachmentError("fluxer_attachment_size_exceeded",
          "Fluxer rejected the attachment batch: the upload exceeds an instance size limit.");
        if (status === 429) throw new OutboundAttachmentError("fluxer_attachment_rate_limited",
          "Fluxer rejected the attachment batch: the bot was rate limited.");
        if (status >= 400 && status < 500 && status !== 408) {
          throw new OutboundAttachmentError("fluxer_attachment_rejected_by_instance",
            "Fluxer rejected the attachment batch. The instance may enforce its own upload limits.");
        }
        const messageId = record(data)?.id;
        if (status === 408) throw new OutboundAttachmentError("fluxer_attachment_upload_timeout",
          "Could not confirm attachment delivery: the Fluxer upload timed out.");
        if (!snowflake(messageId)) throw new OutboundAttachmentError("fluxer_attachment_upload_unconfirmed",
          "Could not confirm attachment delivery: Fluxer did not return a message ID.");
        return messageId;
      },
      voiceLimits,
      async sendVoice(channelId, bytes, metadata, replyToId, options) {
        const envelope = messageEnvelope(channelId, replyToId);
        const filename = "voice.wav";
        const form = new FormData();
        form.set("payload_json", JSON.stringify({
          ...envelope,
          flags: MessageFlags.VoiceMessage | (options?.silent ? MessageFlags.SuppressNotifications : 0),
          attachments: [{ id: 0, filename, ...metadata }],
        }));
        form.set("files[0]", new Blob([bytes], { type: "audio/wav" }), filename);
        const upload = new FormDataEncoder(form, "fluxer-" + randomBytes(18).toString("hex"));
        const result = await post(Routes.channelMessages(channelId), mediaTransferTimeoutMs(bytes.byteLength), upload, options?.signal);
        if (result.status === 403) throw new TransportError("fluxer_voice_permission_denied");
        if (result.status === 413) throw new TransportError("fluxer_voice_size_exceeded");
        return confirmedId(result);
      },
      async typing(channelId) {
        requireActive();
        if (!snowflake(channelId)) throw tagFailure(new TransportError("fluxer_message_target_invalid"), "invalid_target");
        const result = await post(Routes.channelTyping(channelId), 3_000);
        if (result.status === 429) throw tagFailure(new TransportError("fluxer_rate_limited"), "rate_limited");
        if (result.status < 200 || result.status >= 300) throw new TransportError("fluxer_typing_unconfirmed");
      },
      storeAttachments(message, signal) {
        return storeAttachments(
          message.inboundAttachments?.attachments ?? [], voiceEndpoints.mediaOrigins,
          message.channelId, signal ? AbortSignal.any([lifetime.signal, signal]) : lifetime.signal, saveMediaStream, inboundAttachmentLimits,
        );
      },
      async downloadVoice(message, signal, cfg) {
        if (!message.voiceMessage?.attachment) return;
        const active = AbortSignal.any([lifetime.signal, signal]);
        const budget = await untilAborted(active, () => resolveAudioInputBudget({ cfg }));
        if (!budget.enabled) throw tagFailure(new Error(), "disabled");
        return downloadVoice(message.voiceMessage.attachment, voiceEndpoints,
          { channelId: message.channelId, messageId: message.id }, token, active, budget.maxBytes);
      },
      async stop() { stopNow(); },
    };
  } catch (error) {
    stopNow();
    // Only return events created above; never propagate SDK details.
    if (signal.aborted) throw new TransportError("fluxer_startup_aborted");
    if (startupTimeout.aborted) throw tagFailure(new TransportError("fluxer_startup_timeout"), "timeout");
    if (error instanceof TransportError) throw error;
    throw tagFailure(new TransportError("fluxer_startup_failed"), "startup_failed");
  } finally {
    startup.removeEventListener("abort", abortStartup);
    readyResolve = undefined;
    readyReject = undefined;
  }
}
