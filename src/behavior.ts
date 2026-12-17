import type { ChannelStreamingProgressConfig } from "openclaw/plugin-sdk/channel-outbound";

export type FluxerStreaming = {
  mode?: "off" | "progress" | "partial";
  preview?: { toolProgress?: boolean };
  progress?: ChannelStreamingProgressConfig;
};

// Fields also accepted on a flat account.
export const behaviorKeys = [
  "requireMention", "replyToMode", "linkPreview", "includeReplyContext",
  "streaming", "toolProgressMessages", "statusCard", "statusCardReply", "statusCardSummary", "statusCardSummaryPlacement",
  "statusCardRecap", "statusCardMaxToolRows", "showVoiceTranscript", "voiceTranscriptReply", "captionedFinalText",
] as const;

type LegacyBehavior = Partial<Record<Exclude<typeof behaviorKeys[number], "streaming">, any>> & {
  streaming?: FluxerStreaming;
};
export type Behavior = LegacyBehavior & {
  statusCardCommentary?: boolean;
  statusCardClock?: boolean;
  statusCardModel?: boolean;
  ackReaction?: string;
  ackReactionScope?: "group-mentions" | "group-all" | "direct" | "all" | "off" | "none";
  statusReactions?: { enabled: boolean };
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

// Streaming is nested, but each field follows the same scope precedence as
// the flat settings. A room can disable a parent card using either spelling.
export function mergeBehavior(...scopes: (Behavior | undefined)[]): Behavior {
  const result: Behavior = {};
  for (const scope of scopes) {
    if (!scope) continue;
    const previous = result.streaming;
    Object.assign(result, scope);
    if (!previous && !scope.streaming) continue;
    const streaming = { ...previous, ...scope.streaming };
    if (scope.statusCard !== undefined && scope.streaming?.mode === undefined) delete streaming.mode;
    if (previous?.preview || scope.streaming?.preview) {
      streaming.preview = { ...previous?.preview, ...scope.streaming?.preview };
    }
    if (previous?.progress || scope.streaming?.progress) {
      const progress = { ...previous?.progress, ...scope.streaming?.progress };
      if (scope.statusCardCommentary !== undefined && scope.streaming?.progress?.commentary === undefined) {
        progress.commentary = scope.statusCardCommentary;
      }
      if (scope.statusCardMaxToolRows !== undefined && scope.streaming?.progress?.maxLines === undefined) {
        progress.maxLines = scope.statusCardMaxToolRows;
      }
      streaming.progress = progress;
    }
    result.streaming = streaming;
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
