import assert from "node:assert/strict";
import test from "node:test";
import { behaviorOverrides } from "../src/behavior.ts";
import { inboundTrigger, resolveAccount, resolveInboundTrigger } from "../src/channel.ts";

const config = {
  defaults: { linkPreview: true, replyToMode: "off" },
  account: { statusCard: "plain" },
  communities: { "11": {
    behavior: { requireMention: true },
    channelClasses: { privateText: { requireMention: false }, text: { replyToMode: "first" }, voice: { linkPreview: false } },
    categories: { "22": { behavior: { statusCard: "icons" } } },
    rooms: { "33": { behavior: { statusCard: "off" } } },
  } },
} as const;

test("inherits each setting across type, category and room independently", () => {
  const target = { guildId: "11", channelId: "33", metadata: { kind: "text" as const, categoryId: "22" } };
  assert.deepEqual(behaviorOverrides(config, { ...target, metadata: { ...target.metadata, textVisibility: "private" } }), {
    linkPreview: true, replyToMode: "off", statusCard: "off", requireMention: false,
  });
  assert.equal(behaviorOverrides(config, { ...target, channelId: "34" }).statusCard, "icons");
  assert.equal(behaviorOverrides(config, { ...target, metadata: { kind: "voice" } }).linkPreview, false);
  assert.equal(behaviorOverrides(config, { ...target, metadata: undefined }).requireMention, true);
  assert.equal(behaviorOverrides(config, { ...target, guildId: undefined }).requireMention, undefined);
});

test("behavior overrides never admit an otherwise blocked sender or channel", () => {
  const account = { ...resolveAccount({}), guildId: "11", behaviorConfig: config,
    channels: { "33": {} }, channelAllowFrom: { "33": ["44"] } };
  const msg = { id: "1", guildId: "11", channelId: "33", senderId: "44", senderIsBot: false,
    text: "hello", mentionedIds: [] };
  assert.equal(inboundTrigger(msg, account, "55", "pending")?.needsPrivateVisibility, true);
  assert.equal(inboundTrigger(msg, account, "55", "unknown"), undefined);
  assert.equal(inboundTrigger(msg, account, "55", "private", { kind: "text", textVisibility: "private" })?.requireMention, false);
  assert.equal(inboundTrigger({ ...msg, channelId: "34" }, account, "55", "private"), undefined);
  assert.equal(inboundTrigger({ ...msg, senderId: "45" }, account, "55", "private"), undefined);
});

const msg = { id: "1", guildId: "11", channelId: "33", senderId: "44", senderIsBot: false,
  text: "hello", mentionedIds: [] };

function namedAccount(defaults: object, settings: object) {
  return resolveAccount({ channels: { "fluxer-for-openclaw": {
    behavior: defaults, accounts: { alpha: settings },
  } } }, {}, "alpha");
}

test("more specific legacy keys beat plugin defaults, but new keys win at the same scope", () => {
  const account = namedAccount({ statusCard: "off", linkPreview: true, requireMention: true }, {
    statusCard: "detailed", linkPreview: false, channels: { "33": { requireMention: false } },
    communities: { "11": { behavior: { requireMention: true } } },
  });
  const result = inboundTrigger(msg, account, "55");
  assert.equal(result?.requireMention, false);
  assert.equal(result?.behavior?.statusCard, "detailed");
  assert.equal(result?.behavior?.linkPreview, false);
  const updated = namedAccount({ statusCard: "off", requireMention: true }, {
    statusCard: "detailed", channels: { "33": { requireMention: false } },
    behavior: { statusCard: "plain" },
    communities: { "11": { rooms: { "33": { behavior: { requireMention: true } } } } },
  });
  assert.equal(inboundTrigger(msg, updated, "55"), undefined);
  assert.equal(inboundTrigger({ ...msg, mentionedIds: ["55"] }, updated, "55")?.behavior?.statusCard, "plain");
});

test("global mention defaults do not disable the named bot's legacy scoped private opt-in", async () => {
  const account = namedAccount({ requireMention: true }, {
    mentionFreePrivateChannels: true, mentionFreePrivateChannelGuildIds: ["11"],
  });
  const transport = {
    botId: "55", signal: new AbortController().signal, isPrivateTextChannel: async () => true,
  } as Parameters<typeof resolveInboundTrigger>[2];
  assert.equal((await resolveInboundTrigger(msg, account, transport))?.requireMention, false);
  assert.equal(await resolveInboundTrigger({ ...msg, guildId: "12" }, account, transport), undefined);
});

test("confirmed private text has the same class regardless of mention and unrelated legacy opt-in", async () => {
  const calls: boolean[] = [];
  const transport = {
    botId: "55", signal: new AbortController().signal,
    async resolveCommunityChannelMetadata(_channel: string, _guild: string, classify = false) {
      calls.push(classify);
      return { kind: "text", ...(classify ? { textVisibility: "private" } : {}) };
    },
    isPrivateTextChannel: async () => true,
  } as Parameters<typeof resolveInboundTrigger>[2];
  for (const mentionFreePrivateChannels of [false, true]) {
    const account = namedAccount({}, {
      requireMention: false, mentionFreePrivateChannels, mentionFreePrivateChannelGuildIds: ["12"],
      communities: { "11": { channelClasses: { text: { statusCard: "icons" } } } },
    });
    for (const mentionedIds of [[], ["55"]]) {
      assert.equal((await resolveInboundTrigger({ ...msg, mentionedIds }, account, transport))?.behavior?.statusCard, undefined);
    }
  }
  assert.deepEqual(calls, [true, true, true, true]);
});

test("failed metadata ignores class and category but preserves explicit room settings", async () => {
  const account = namedAccount({}, {
    communities: { "11": {
      behavior: { requireMention: true, statusCard: "off" },
      channelClasses: { privateText: { requireMention: false }, text: { requireMention: false } },
      categories: { "22": { behavior: { statusCard: "icons" } } },
      rooms: { "33": { behavior: { linkPreview: false } } },
    } },
  });
  const transport = {
    botId: "55", signal: new AbortController().signal,
    resolveCommunityChannelMetadata: async () => undefined,
  } as Parameters<typeof resolveInboundTrigger>[2];
  assert.equal(await resolveInboundTrigger(msg, account, transport), undefined);
  const mentioned = { ...msg, mentionedIds: ["55"] };
  assert.deepEqual((await resolveInboundTrigger(mentioned, account, transport))?.behavior,
    { requireMention: true, statusCard: "off", linkPreview: false });
});

test("explicit room tool progress overrides inherited false", () => {
  const account = namedAccount({ toolProgressMessages: false }, {
    requireMention: false,
    communities: { "11": { rooms: { "33": { behavior: { toolProgressMessages: true } } } } },
  });
  assert.equal(inboundTrigger(msg, account, "55")?.behavior?.toolProgressMessages, true);
  assert.equal(inboundTrigger({ ...msg, channelId: "34" }, account, "55")?.behavior?.toolProgressMessages, false);
});

const dm = { ...msg, scope: "direct" as const, guildId: undefined };
const sharedDm = {
  replyToMode: "off", linkPreview: false, includeReplyContext: true, toolProgressMessages: false,
  statusCard: "icons", statusCardReply: true, statusCardSummary: false, statusCardSummaryPlacement: "reply",
  statusCardRecap: true, statusCardCommentary: true, statusCardMaxToolRows: 2, showVoiceTranscript: true, voiceTranscriptReply: false,
  captionedFinalText: true,
};

test("shared DM behavior applies to default and named bots without enabling DMs or changing community behavior", () => {
  const ordinary = { replyToMode: "first", linkPreview: true, requireMention: true };
  const root = {
    behavior: ordinary, dm: { behavior: sharedDm }, dmPolicy: "pairing",
    accounts: { alpha: { dmPolicy: "pairing" }, disabled: {} },
  };
  const cfg = { channels: { "fluxer-for-openclaw": root } };
  for (const id of ["default", "alpha"]) {
    const bot = resolveAccount(cfg, {}, id);
    const turn = inboundTrigger(dm, bot, "55");
    assert.equal(turn?.requireMention, false);
    assert.deepEqual(turn?.behavior, { ...ordinary, ...sharedDm });
    assert.equal(inboundTrigger(msg, bot, "55"), undefined);
    assert.deepEqual(inboundTrigger({ ...msg, mentionedIds: ["55"] }, bot, "55", "private",
      { kind: "text", textVisibility: "private" })?.behavior, ordinary);
  }
  assert.equal(inboundTrigger(dm, resolveAccount(cfg, {}, "disabled"), "55"), undefined);
});

test("DM fields fall back independently from account DM to shared DM to existing bot behavior", () => {
  const account = resolveAccount({ channels: { "fluxer-for-openclaw": {
    behavior: { linkPreview: true, statusCard: "off" },
    dm: { behavior: { replyToMode: "off", linkPreview: false, showVoiceTranscript: true } },
    accounts: { alpha: {
      dmPolicy: "pairing", statusCard: "plain", includeReplyContext: true,
      behavior: { replyToMode: "all", linkPreview: true, statusCard: "icons" },
      dm: { behavior: { replyToMode: "first", showVoiceTranscript: false } },
    } },
  } } }, {}, "alpha");
  const ordinary = { replyToMode: "all", linkPreview: true, statusCard: "icons", includeReplyContext: true };
  assert.deepEqual(inboundTrigger(dm, account, "55")?.behavior,
    { ...ordinary, replyToMode: "first", linkPreview: false, showVoiceTranscript: false });
  assert.deepEqual(inboundTrigger({ ...msg, mentionedIds: ["55"] }, account, "55")?.behavior, ordinary);
  assert.deepEqual(inboundTrigger(dm, namedAccount({}, { dmPolicy: "pairing", behavior: ordinary }), "55")?.behavior, ordinary);
});

test("reaction overrides inherit independently through community, class, category and room", () => {
  const defaults = { ackReaction: "👀", ackReactionScope: "group-mentions", statusReactions: { enabled: true } };
  const account = namedAccount(defaults, {
    behavior: { ackReaction: "🌌" },
    communities: { "11": {
      behavior: { ackReactionScope: "group-all" },
      channelClasses: { privateText: { ackReaction: "💜" } },
      categories: { "22": { behavior: { statusReactions: { enabled: false } } } },
      rooms: { "33": { behavior: { ackReaction: "" } } },
    } },
  });
  const metadata = { kind: "text", textVisibility: "private", categoryId: "22" } as const;
  const resolve = (guildId: string, channelId: string) =>
    behaviorOverrides(account.behaviorConfig, { guildId, channelId, metadata });
  assert.deepEqual(resolve("12", "33"), { ...defaults, ackReaction: "🌌" });
  const category = { ackReaction: "💜", ackReactionScope: "group-all", statusReactions: { enabled: false } };
  assert.deepEqual(resolve("11", "34"), category);
  assert.deepEqual(resolve("11", "33"), { ...category, ackReaction: "" });
});

test("shared and account DM reactions override bot behavior without affecting communities", () => {
  const ordinary = { ackReaction: "👀", ackReactionScope: "all", statusReactions: { enabled: true } };
  const account = resolveAccount({ channels: { "fluxer-for-openclaw": {
    behavior: ordinary,
    dm: { behavior: { ackReaction: "💜", ackReactionScope: "direct", statusReactions: { enabled: false } } },
    accounts: { alpha: { dmPolicy: "pairing", dm: { behavior: { ackReaction: "" } } } },
  } } }, {}, "alpha");
  assert.deepEqual(inboundTrigger(dm, account, "55")?.behavior,
    { ackReaction: "", ackReactionScope: "direct", statusReactions: { enabled: false } });
  assert.deepEqual(inboundTrigger({ ...msg, mentionedIds: ["55"] }, account, "55")?.behavior, ordinary);
});

test("card commentary is independently inherited and can be disabled per room and DM", () => {
  const account = namedAccount({ statusCardCommentary: true, statusCard: "icons" }, {
    dmPolicy: "pairing", dm: { behavior: { statusCardCommentary: false } },
    communities: { "11": { rooms: { "33": { behavior: { statusCardCommentary: false } } } } },
  });
  assert.equal(inboundTrigger(msg, account, "55")?.behavior?.statusCardCommentary, false);
  assert.equal(inboundTrigger({ ...msg, channelId: "34" }, account, "55")?.behavior?.statusCardCommentary, true);
  assert.equal(inboundTrigger(dm, account, "55")?.behavior?.statusCardCommentary, false);
});

test("streaming inherits by field across bot, community, class, category, room and DM", () => {
  const account = resolveAccount({ channels: { "fluxer-for-openclaw": {
    streaming: { mode: "progress", progress: { commandText: "raw", narration: true, maxLines: 6 } },
    behavior: { statusCardClock: true, statusCardModel: true, streaming: { progress: { commentary: true } } },
    dm: { behavior: { streaming: { progress: { commandText: "status" } } } },
    accounts: { alpha: {
      streaming: { progress: { maxLines: 12 } }, dmPolicy: "pairing",
      dm: { behavior: { statusCardClock: false, statusCardModel: false, streaming: { progress: { narration: false } } } },
      communities: { "11": {
        behavior: { streaming: { progress: { maxLineChars: 80 } } },
        channelClasses: { text: { streaming: { progress: { commandText: "status" } } } },
        categories: { "22": { behavior: { streaming: { progress: { commentary: false } } } } },
        rooms: { "33": { behavior: { streaming: { mode: "off" } } },
          "34": { behavior: { statusCard: "off" } } },
      } },
    } },
  } } }, {}, "alpha");
  const inRoom = (channelId: string) => behaviorOverrides(account.behaviorConfig, { guildId: "11", channelId,
    metadata: { kind: "text", textVisibility: "visible", categoryId: "22" } });
  assert.equal(inRoom("33").streaming?.mode, "off");
  assert.equal(inRoom("34").streaming?.mode, undefined);
  assert.equal(inRoom("34").statusCard, "off");
  assert.deepEqual(inRoom("35"), { statusCardClock: true, statusCardModel: true, streaming: { mode: "progress", progress: {
    commentary: false, maxLineChars: 80, commandText: "status", narration: true, maxLines: 12,
  } } });
  assert.deepEqual(inboundTrigger(dm, account, "55")?.behavior, { statusCardClock: false, statusCardModel: false, streaming: {
    mode: "progress", progress: { commentary: true, maxLines: 12, commandText: "status", narration: false },
  } });
});

test("partial preview activity inherits independently of mode and progress labels", () => {
  const account = resolveAccount({ channels: { "fluxer-for-openclaw": {
    streaming: { mode: "partial", preview: { toolProgress: false }, progress: { label: "Checking" } },
    accounts: { alpha: { streaming: { preview: {} }, communities: { "11": {
      rooms: { "33": { behavior: { streaming: { preview: { toolProgress: true } } } } },
    } } } },
  } } }, {}, "alpha");
  for (const channelId of ["33", "34"]) {
    assert.deepEqual(behaviorOverrides(account.behaviorConfig, { guildId: "11", channelId }).streaming,
      { mode: "partial", preview: { toolProgress: channelId === "33" }, progress: { label: "Checking" } });
  }
});
