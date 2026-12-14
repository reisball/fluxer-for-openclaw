export const behaviorKeys = [
  "requireMention", "replyToMode", "linkPreview", "includeReplyContext",
  "statusCard", "statusCardReply", "statusCardSummary", "statusCardSummaryPlacement",
  "statusCardRecap", "statusCardMaxToolRows", "showVoiceTranscript", "voiceTranscriptReply", "captionedFinalText",
] as const;

export type Behavior = Partial<Record<typeof behaviorKeys[number], any>>;
export type ChannelClass = "text" | "privateText" | "voice";
export type ChannelMetadata = { kind?: "text" | "voice"; categoryId?: string };
type Scope = { behavior?: Behavior };
type Community = Scope & {
  channelClasses?: Partial<Record<ChannelClass, Behavior>>;
  categories?: Record<string, Scope>;
  rooms?: Record<string, Scope>;
};
export type BehaviorConfig = {
  defaults?: Behavior;
  account?: Behavior;
  communities?: Record<string, Community>;
};

export function behaviorCommunity(config: BehaviorConfig | undefined, guildId?: string) {
  return guildId ? config?.communities?.[guildId] : undefined;
}

export function behaviorOverrides(config: BehaviorConfig | undefined, target: {
  guildId?: string; channelId: string; metadata?: ChannelMetadata; privateText?: boolean;
}): Behavior {
  const community = behaviorCommunity(config, target.guildId);
  const kind = target.privateText ? "privateText" : target.metadata?.kind;
  return {
    ...config?.defaults, ...config?.account, ...community?.behavior,
    ...(kind && community?.channelClasses?.[kind]),
    ...(target.metadata?.categoryId && community?.categories?.[target.metadata.categoryId]?.behavior),
    ...community?.rooms?.[target.channelId]?.behavior,
  };
}
