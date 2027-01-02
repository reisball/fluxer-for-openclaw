import type { StatusReactionEmojis, StatusReactionTiming } from "openclaw/plugin-sdk/channel-feedback";
import type { ChannelPreviewStreamingConfig, ChannelStreamingProgressConfig } from "openclaw/plugin-sdk/channel-outbound";

export type FluxerStreaming = {
  mode?: "off" | "progress" | "partial" | "block";
  preview?: ChannelPreviewStreamingConfig["preview"];
  progress?: ChannelStreamingProgressConfig;
};

export type TranscriptStyle = "embed" | "quote" | "text";
export type LiveVoiceMode = "stt-tts" | "agent-proxy" | "bidi";
export type LiveVoiceOutput = "text" | "voice" | "call" | "both";
export type InterruptionSettings = {
  liveVoiceInterruption?: "pause" | "cancel" | "ignore";
  liveVoiceEndSilenceMs?: number;
  liveVoiceSilenceMs?: number;
  liveVoiceResumeTimeoutSeconds?: number;
};
export type VoiceBehavior = {
  stopShareWhenAlone?: boolean;
  leaveWhenAlone?: boolean;
  aloneTimeoutSeconds?: number;
};

// Resolved delivery options, not a second configuration surface.
export type Behavior = InterruptionSettings & {
  requireMention?: boolean;
  replyToMode?: "off" | "first" | "all";
  linkPreview?: boolean;
  includeReplyContext?: boolean;
  voiceTranscriptStyle?: TranscriptStyle;
  voiceTranscriptReply?: boolean;
  showVoiceTranscript?: boolean;
  showLiveTranscript?: boolean;
  captionedFinalText?: boolean;
  liveVoiceMode?: LiveVoiceMode;
  liveSpeakerVoice?: string;
  liveVoiceOutput?: LiveVoiceOutput;
  liveTranscriptStyle?: TranscriptStyle;
  voice?: VoiceBehavior;
  streaming?: FluxerStreaming;
  fluxer?: {
    minimal?: boolean;
    delegated?: boolean;
    plan?: boolean;
    patchSummary?: boolean;
    toolStatusIcons?: boolean;
    clock?: boolean;
    model?: boolean;
    reply?: boolean;
    status?: {
      mode?: "headline" | "list";
      maxLines?: number;
      currentMaxChars?: number;
      historyMaxChars?: number;
      icon?: string | false;
      timestamp?: "off" | "elapsed" | "time";
    };
    summary?: { enabled?: boolean; showTools?: boolean; showCompaction?: boolean; placement?: "append" | "reply" };
    reactionMenus?: {
      enabled?: boolean;
      model?: boolean;
      think?: boolean;
      reasoning?: boolean;
      verbose?: boolean;
      timeoutSeconds?: number;
    };
    recap?: boolean;
    toolProgressMessages?: boolean;
  };
  ackReaction?: string;
  ackReactionScope?: "group-mentions" | "group-all" | "direct" | "all" | "off" | "none";
  statusReactions?: {
    enabled?: boolean;
    emojis?: StatusReactionEmojis;
    timing?: StatusReactionTiming;
  };
};
export type ChannelClass = "text" | "privateText" | "voice";
export type ChannelMetadata = {
  kind?: "text" | "voice";
  categoryId?: string;
  textVisibility?: "private" | "visible";
};
type Card = NonNullable<Behavior["fluxer"]>;
type Menu = NonNullable<Card["reactionMenus"]>;
type Transcript = { showTranscript?: boolean; transcriptStyle?: TranscriptStyle };

export type GreetingContextKey = "username" | "displayName" | "communityName" | "time" | "salutation";
export type GreetingMessage = {
  mode?: "template" | "pool" | "agent";
  text?: string;
  selection?: "random" | "roundRobin" | "timeOfDay";
  items?: { text: string; from?: string; until?: string }[];
  prompt?: string;
  context?: GreetingContextKey[];
};
export type JoinGreeting = {
  enabled?: boolean;
  delivery?: "channel" | "dm" | "both" | "separate";
  timeZone?: string;
  channel?: { channelId?: string; message?: GreetingMessage };
  dm?: { message?: GreetingMessage };
};

export type BehaviorSettings = {
  greetings?: { communityJoin?: JoinGreeting };
  requireMention?: boolean;
  messages?: Pick<Behavior, "replyToMode" | "linkPreview" | "includeReplyContext">;
  streaming?: FluxerStreaming & { toolProgressMessages?: boolean };
  statusCard?: Pick<Card, "minimal" | "status" | "summary"> & {
    replyToMessage?: boolean;
    showClock?: boolean;
    showModel?: boolean;
    showPlan?: boolean;
    showSubagentCount?: boolean;
    showToolStatusIcons?: boolean;
    showPatchSummary?: boolean;
    showRecap?: boolean;
  };
  reactions?: {
    acknowledgement?: { emoji?: string; scope?: Behavior["ackReactionScope"] };
    status?: Behavior["statusReactions"];
  };
  reactionMenus?: Pick<Menu, "enabled" | "timeoutSeconds"> & {
    commands?: Omit<Menu, "enabled" | "timeoutSeconds">;
  };
  voiceNote?: Transcript & { transcriptReply?: boolean; includeFinalText?: boolean };
  voiceCall?: VoiceBehavior & {
    mode?: LiveVoiceMode;
    realtime?: { speakerVoice?: string };
    input?: Transcript & { endSilenceMs?: number };
    output?: {
      mode?: "text" | "voiceNote" | "call" | "textAndCall";
      interruption?: InterruptionSettings["liveVoiceInterruption"];
      resumeSilenceMs?: number;
      resumeTimeoutSeconds?: number;
    };
  };
};

type ConversationSettings = Omit<BehaviorSettings, "greetings">;
type Scope = { behavior?: ConversationSettings };
type Community = {
  behavior?: BehaviorSettings;
  channelTypes?: Partial<Record<ChannelClass, Scope>>;
  categories?: Record<string, Scope>;
  channels?: Record<string, Scope>;
};
export type BehaviorConfig = {
  defaults?: BehaviorSettings;
  account?: BehaviorSettings;
  channelTypes?: { privateText?: Scope };
  dmDefaults?: ConversationSettings;
  dm?: ConversationSettings;
  communities?: Record<string, Community>;
};

export function behaviorCommunity(config: BehaviorConfig | undefined, guildId?: string) {
  return guildId ? config?.communities?.[guildId] : undefined;
}

// Project only explicitly configured leaves. An omitted setting must not
// erase an inherited value or introduce an early default.
function present<T extends object>(fields: T): Partial<T> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Partial<T>;
}

// A join belongs to the community, never to a destination conversation.
// Only merge configured leaves; message lists replace rather than concatenate.
export function resolveJoinGreeting(config: BehaviorConfig | undefined, guildId: string): JoinGreeting {
  const result: JoinGreeting = {};
  for (const scope of [config?.defaults, config?.account, behaviorCommunity(config, guildId)?.behavior]) {
    const greeting = scope?.greetings?.communityJoin;
    if (!greeting) continue;
    const { channel, dm, ...fields } = greeting;
    Object.assign(result, present(fields));
    if (channel) {
      result.channel ??= {};
      if (channel.channelId !== undefined) result.channel.channelId = channel.channelId;
      if (channel.message) result.channel.message = { ...result.channel.message, ...present(channel.message) };
    }
    if (dm?.message) result.dm = { message: { ...result.dm?.message, ...present(dm.message) } };
  }
  return result;
}

const outputModes = { text: "text", voiceNote: "voice", call: "call", textAndCall: "both" } as const;

function deliveryOptions(settings: BehaviorSettings): Behavior {
  const { requireMention, messages, streaming, statusCard: card, reactions, reactionMenus, voiceNote, voiceCall } = settings;
  const { mode, realtime, input, output, ...voice } = voiceCall ?? {};
  const { toolProgressMessages, ...stream } = streaming ?? {};
  const { commands, ...menu } = reactionMenus ?? {};
  const result: Behavior = present({
    requireMention,
    replyToMode: messages?.replyToMode,
    linkPreview: messages?.linkPreview,
    includeReplyContext: messages?.includeReplyContext,
    ackReaction: reactions?.acknowledgement?.emoji,
    ackReactionScope: reactions?.acknowledgement?.scope,
    statusReactions: reactions?.status,
    showVoiceTranscript: voiceNote?.showTranscript,
    voiceTranscriptStyle: voiceNote?.transcriptStyle,
    voiceTranscriptReply: voiceNote?.transcriptReply,
    captionedFinalText: voiceNote?.includeFinalText,
    liveVoiceMode: mode,
    liveSpeakerVoice: realtime?.speakerVoice,
    showLiveTranscript: input?.showTranscript,
    liveTranscriptStyle: input?.transcriptStyle,
    liveVoiceEndSilenceMs: input?.endSilenceMs,
    liveVoiceOutput: output?.mode && outputModes[output.mode],
    liveVoiceInterruption: output?.interruption,
    liveVoiceSilenceMs: output?.resumeSilenceMs,
    liveVoiceResumeTimeoutSeconds: output?.resumeTimeoutSeconds,
  });
  if (Object.keys(voice).length) result.voice = voice;
  if (Object.keys(stream).length) result.streaming = stream;
  if (card || reactionMenus || toolProgressMessages !== undefined) {
    result.fluxer = present({
      toolProgressMessages, minimal: card?.minimal, status: card?.status, summary: card?.summary,
      reply: card?.replyToMessage, clock: card?.showClock, model: card?.showModel, plan: card?.showPlan,
      delegated: card?.showSubagentCount, toolStatusIcons: card?.showToolStatusIcons,
      patchSummary: card?.showPatchSummary, recap: card?.showRecap,
      reactionMenus: reactionMenus && { ...menu, ...commands },
    });
  }
  return result;
}

// Merge each nested option independently, including explicit false overrides.
export function mergeBehavior(...scopes: (BehaviorSettings | undefined)[]): Behavior {
  const result: Behavior = {};
  for (const scope of scopes) {
    if (!scope) continue;
    const { streaming, fluxer, statusReactions, voice, ...flat } = deliveryOptions(scope);
    Object.assign(result, flat);
    if (voice) result.voice = { ...result.voice, ...voice };
    if (streaming) {
      const previous = result.streaming;
      result.streaming = { ...previous, ...streaming };
      if (streaming.preview) {
        result.streaming.preview = { ...previous?.preview, ...streaming.preview };
        if (streaming.preview.chunk) {
          result.streaming.preview.chunk = { ...previous?.preview?.chunk, ...streaming.preview.chunk };
        }
      }
      if (streaming.progress) result.streaming.progress = { ...previous?.progress, ...streaming.progress };
    }
    if (statusReactions) {
      const previous = result.statusReactions;
      result.statusReactions = { ...previous, ...statusReactions };
      if (statusReactions.emojis) result.statusReactions.emojis = { ...previous?.emojis, ...statusReactions.emojis };
      if (statusReactions.timing) result.statusReactions.timing = { ...previous?.timing, ...statusReactions.timing };
    }
    if (fluxer) {
      const previous = result.fluxer;
      result.fluxer = { ...previous, ...fluxer };
      if (fluxer.status) result.fluxer.status = { ...previous?.status, ...fluxer.status };
      if (fluxer.reactionMenus) result.fluxer.reactionMenus = { ...previous?.reactionMenus, ...fluxer.reactionMenus };
      if (fluxer.summary) result.fluxer.summary = { ...previous?.summary, ...fluxer.summary };
    }
  }
  return result;
}

export function behaviorOverrides(config: BehaviorConfig | undefined, target: {
  direct?: boolean; guildId?: string; channelId: string; parentId?: string; metadata?: ChannelMetadata;
}): Behavior {
  if (target.direct) {
    // A one-to-one DM never participates in community or private text channel rules.
    return mergeBehavior(config?.defaults, config?.account, config?.dmDefaults, config?.dm);
  }
  const community = behaviorCommunity(config, target.guildId);
  const kind = target.metadata?.kind === "text"
    ? target.metadata.textVisibility === "private" ? "privateText"
      : target.metadata.textVisibility === "visible" ? "text" : undefined
    : target.metadata?.kind;
  return mergeBehavior(
    config?.defaults, config?.account,
    kind === "privateText" ? config?.channelTypes?.privateText?.behavior : undefined,
    community?.behavior,
    kind ? community?.channelTypes?.[kind]?.behavior : undefined,
    target.metadata?.categoryId ? community?.categories?.[target.metadata.categoryId]?.behavior : undefined,
    target.parentId ? community?.channels?.[target.parentId]?.behavior : undefined,
    community?.channels?.[target.channelId]?.behavior,
  );
}

// Before delivery the hook knows the channel ID, but not its verified community.
// Avoid opting ordinary replies into whole-payload transport by default.
export function mayOverrideCommunityPreview(config: BehaviorConfig, channelId: string, preview: boolean) {
  const overrides = (scope?: Scope) => scope?.behavior?.messages?.linkPreview === !preview;
  return config.defaults?.messages?.linkPreview === !preview || config.account?.messages?.linkPreview === !preview ||
    overrides(config.channelTypes?.privateText) || Object.values(config.communities ?? {}).some(community =>
      overrides(community) || overrides(community.channels?.[channelId]) ||
      Object.values(community.channelTypes ?? {}).some(overrides) ||
      Object.values(community.categories ?? {}).some(overrides));
}
