// Only these legacy options can also be read from flat account settings.
export const behaviorKeys = [
  "requireMention", "replyToMode", "linkPreview", "includeReplyContext",
  "toolProgressMessages", "statusCard", "statusCardReply", "statusCardSummary", "statusCardSummaryPlacement",
  "statusCardRecap", "statusCardMaxToolRows", "showVoiceTranscript", "voiceTranscriptReply", "captionedFinalText",
] as const;

type LegacyBehavior = Partial<Record<typeof behaviorKeys[number], any>>;
export type Behavior = LegacyBehavior & {
  statusCardCommentary?: boolean;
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

export function behaviorOverrides(config: BehaviorConfig | undefined, target: {
  direct?: boolean; guildId?: string; channelId: string; metadata?: ChannelMetadata;
  legacyPrivateMention?: boolean; legacyRoomMention?: boolean;
}): Behavior {
  if (target.direct) {
    // A one-to-one DM never participates in community or private text channel rules.
    return { ...config?.defaults, ...config?.legacyAccount, ...config?.account, ...config?.dm };
  }
  const community = behaviorCommunity(config, target.guildId);
  const kind = target.metadata?.kind === "text"
    ? target.metadata.textVisibility === "private" ? "privateText"
      : target.metadata.textVisibility === "visible" ? "text" : undefined
    : target.metadata?.kind;
  return {
    ...config?.defaults, ...config?.legacyAccount,
    ...(target.legacyPrivateMention !== undefined && { requireMention: target.legacyPrivateMention }),
    ...config?.account, ...community?.behavior,
    ...(kind && community?.channelClasses?.[kind]),
    ...(target.metadata?.categoryId && community?.categories?.[target.metadata.categoryId]?.behavior),
    ...(target.legacyRoomMention !== undefined && { requireMention: target.legacyRoomMention }),
    ...community?.rooms?.[target.channelId]?.behavior,
  };
}
