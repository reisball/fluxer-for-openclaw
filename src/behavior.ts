import type { StatusReactionEmojis, StatusReactionTiming } from "openclaw/plugin-sdk/channel-feedback";
import type { ChannelPreviewStreamingConfig, ChannelStreamingProgressConfig } from "openclaw/plugin-sdk/channel-outbound";

export type FluxerStreaming = {
  mode?: "off" | "progress" | "partial" | "block";
  preview?: ChannelPreviewStreamingConfig["preview"];
  progress?: ChannelStreamingProgressConfig;
};

// Fields also accepted on a flat account.
export const behaviorKeys = [
  "requireMention", "replyToMode", "linkPreview", "includeReplyContext",
  "liveVoiceInterruption", "liveVoiceEndSilenceMs", "liveVoiceSilenceMs", "liveVoiceResumeTimeoutSeconds",
  "showVoiceTranscript", "voiceTranscriptReply", "voiceTranscriptStyle", "liveTranscriptStyle", "liveVoiceOutput", "captionedFinalText",
] as const;

export type TranscriptStyle = "embed" | "quote" | "text";
export type LiveVoiceOutput = "text" | "voice" | "call" | "both";
export type InterruptionSettings = {
  liveVoiceInterruption?: "pause" | "cancel" | "ignore";
  liveVoiceEndSilenceMs?: number;
  liveVoiceSilenceMs?: number;
  liveVoiceResumeTimeoutSeconds?: number;
};
type LegacyBehavior = InterruptionSettings & Partial<Record<Exclude<typeof behaviorKeys[number],
  keyof InterruptionSettings | "voiceTranscriptStyle" | "liveTranscriptStyle" | "liveVoiceOutput">, any>> & {
  voiceTranscriptStyle?: TranscriptStyle;
  liveVoiceOutput?: LiveVoiceOutput;
  liveTranscriptStyle?: TranscriptStyle;
};
export type VoiceBehavior = {
  stopShareWhenAlone?: boolean;
  leaveWhenAlone?: boolean;
  aloneTimeoutSeconds?: number;
};

export type Behavior = LegacyBehavior & {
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
      icon?: string | false;
      timestamp?: "off" | "elapsed" | "time";
    };
    summary?: { enabled?: boolean; placement?: "append" | "reply" };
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
type Scope = { behavior?: Behavior };
type Community = Scope & {
  channelClasses?: Partial<Record<ChannelClass, Behavior>>;
  categories?: Record<string, Scope>;
  rooms?: Record<string, Scope>;
};
export type BehaviorConfig = {
  defaults?: Behavior;
  legacyAccount?: LegacyBehavior;
  account?: Behavior;
  dm?: Omit<Behavior, "requireMention">;
  communities?: Record<string, Community>;
};

export function behaviorCommunity(config: BehaviorConfig | undefined, guildId?: string) {
  return guildId ? config?.communities?.[guildId] : undefined;
}

// Merge each nested option independently, including explicit false overrides.
export function mergeBehavior(...scopes: (Behavior | undefined)[]): Behavior {
  const result: Behavior = {};
  for (const scope of scopes) {
    if (!scope) continue;
    const { streaming, fluxer, statusReactions, voice, ...flat } = scope;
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
  direct?: boolean; guildId?: string; channelId: string; metadata?: ChannelMetadata;
  legacyPrivateMention?: boolean; legacyRoomMention?: boolean;
}): Behavior {
  if (target.direct) {
    // A one-to-one DM never participates in community or private text channel rules.
    return mergeBehavior(config?.defaults, config?.legacyAccount, config?.account, config?.dm);
  }
  const community = behaviorCommunity(config, target.guildId);
  const kind = target.metadata?.kind === "text"
    ? target.metadata.textVisibility === "private" ? "privateText"
      : target.metadata.textVisibility === "visible" ? "text" : undefined
    : target.metadata?.kind;
  return mergeBehavior(
    config?.defaults, config?.legacyAccount,
    target.legacyPrivateMention !== undefined ? { requireMention: target.legacyPrivateMention } : undefined,
    config?.account, community?.behavior,
    kind ? community?.channelClasses?.[kind] : undefined,
    target.metadata?.categoryId ? community?.categories?.[target.metadata.categoryId]?.behavior : undefined,
    target.legacyRoomMention !== undefined ? { requireMention: target.legacyRoomMention } : undefined,
    community?.rooms?.[target.channelId]?.behavior,
  );
}
