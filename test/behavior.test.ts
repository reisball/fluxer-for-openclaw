import assert from "node:assert/strict";
import test from "node:test";
import { behaviorOverrides } from "../src/behavior.ts";
import { inboundTrigger, resolveAccount, resolveInboundTrigger } from "../src/channel.ts";

const config = {
  defaults: { messages: { linkPreview: true, replyToMode: "off" } },
  account: { streaming: { mode: "partial" } },
  communities: { "11": {
    behavior: { requireMention: true },
    channelTypes: {
      privateText: { behavior: { requireMention: false } },
      text: { behavior: { messages: { replyToMode: "first" } } },
      voice: { behavior: { messages: { linkPreview: false } } },
    },
    categories: { "22": { behavior: { streaming: { mode: "progress" } } } },
    channels: { "33": { behavior: { streaming: { mode: "off" } } } },
  } },
} as const;

test("inherits each setting across type, category and room independently", () => {
  const target = { guildId: "11", channelId: "33", metadata: { kind: "text" as const, categoryId: "22" } };
  assert.deepEqual(behaviorOverrides(config, { ...target, metadata: { ...target.metadata, textVisibility: "private" } }), {
    linkPreview: true, replyToMode: "off", streaming: { mode: "off" }, requireMention: false,
  });
  assert.equal(behaviorOverrides(config, { ...target, channelId: "34" }).streaming?.mode, "progress");
  assert.equal(behaviorOverrides(config, { ...target, metadata: { kind: "voice" } }).linkPreview, false);
  assert.equal(behaviorOverrides(config, { ...target, metadata: undefined }).requireMention, true);
  assert.equal(behaviorOverrides(config, { ...target, guildId: undefined }).requireMention, undefined);
});

test("behavior overrides never admit an otherwise blocked sender or channel", () => {
  const account = namedAccount(config.defaults, {
    behavior: config.account, communities: config.communities,
    access: { communityIds: ["11"], channelIds: ["33"], channelAllowFrom: { "33": ["44"] } },
  });
  const metadata = { kind: "text", textVisibility: "private" } as const;
  const msg = { id: "1", guildId: "11", channelId: "33", senderId: "44", senderIsBot: false,
    text: "hello", mentionedIds: [] };
  assert.equal(inboundTrigger(msg, account, "55", "pending")?.needsPrivateVisibility, true);
  assert.equal(inboundTrigger(msg, account, "55", "unknown"), undefined);
  assert.equal(inboundTrigger(msg, account, "55", "private", metadata)?.requireMention, false);
  for (const blocked of [{ channelId: "34" }, { senderId: "45" }, { guildId: "12" }, { senderIsBot: true }]) {
    assert.equal(inboundTrigger({ ...msg, ...blocked }, account, "55", "pending"), undefined);
    assert.equal(inboundTrigger({ ...msg, ...blocked, mentionedIds: ["55"] }, account, "55", "private", metadata), undefined);
  }
});

const msg = { id: "1", guildId: "11", channelId: "33", senderId: "44", senderIsBot: false,
  text: "hello", mentionedIds: [] };

function namedAccount(defaults: object, settings: object) {
  return resolveAccount({ channels: { "fluxer-for-openclaw": {
    behavior: defaults, accounts: { alpha: settings },
  } } }, {}, "alpha");
}

test("private text inherits per leaf from the account before community, type, category and channel", () => {
  const account = namedAccount({ requireMention: false, messages: { linkPreview: true },
    streaming: { progress: { labels: ["one", "two"] } } }, {
    behavior: { requireMention: true, messages: { linkPreview: false } },
    channelTypes: { privateText: { behavior: {
      requireMention: false, messages: { replyToMode: "off" }, streaming: { progress: { labels: ["private"] } },
    } } },
    communities: {
      "11": {
        behavior: { requireMention: true },
        channelTypes: { privateText: { behavior: { requireMention: false } } },
        categories: { "22": { behavior: { requireMention: true } } },
        channels: { "33": { behavior: { requireMention: false, messages: { linkPreview: true } } } },
      },
      "12": { behavior: { requireMention: true } },
    },
  });
  const metadata = { kind: "text", textVisibility: "private" } as const;
  const resolve = (guildId: string, channelId: string, categoryId?: string) =>
    behaviorOverrides(account.behaviorConfig, { guildId, channelId, metadata: { ...metadata, categoryId } });
  assert.deepEqual(resolve("13", "34"), {
    requireMention: false, linkPreview: false, replyToMode: "off", streaming: { progress: { labels: ["private"] } },
  });
  assert.equal(resolve("12", "34").requireMention, true);
  assert.equal(resolve("11", "34").requireMention, false);
  assert.equal(resolve("11", "34", "22").requireMention, true);
  assert.equal(resolve("11", "33", "22").requireMention, false);
  assert.equal(resolve("11", "33", "22").linkPreview, true);
  for (const target of [undefined, { kind: "text" }, { kind: "text", textVisibility: "visible" }, { kind: "voice" }] as const) {
    assert.deepEqual(behaviorOverrides(account.behaviorConfig, { guildId: "13", channelId: "34", metadata: target }),
      { requireMention: true, linkPreview: false, streaming: { progress: { labels: ["one", "two"] } } });
  }
  assert.deepEqual(behaviorOverrides(account.behaviorConfig, { ...msg, direct: true, metadata }),
    { requireMention: true, linkPreview: false, streaming: { progress: { labels: ["one", "two"] } } });
});

test("global mention defaults allow community-specific exceptions only on confirmed private text", async () => {
  const account = namedAccount({ requireMention: true }, {
    communities: { "11": { channelTypes: { privateText: { behavior: { requireMention: false } } } } },
  });
  const transport = {
    botId: "55", signal: new AbortController().signal,
    resolveCommunityChannelMetadata: async () => ({ kind: "text", textVisibility: "private" }),
  } as Parameters<typeof resolveInboundTrigger>[2];
  assert.equal((await resolveInboundTrigger(msg, account, transport))?.requireMention, false);
  assert.equal(await resolveInboundTrigger({ ...msg, guildId: "12" }, account, transport), undefined);
});

test("confirmed private text never uses visible text behavior, even when mentioned", async () => {
  const calls: boolean[] = [];
  const transport = {
    botId: "55", signal: new AbortController().signal,
    async resolveCommunityChannelMetadata(_channel: string, _guild: string, classify = false) {
      calls.push(classify);
      return { kind: "text", ...(classify ? { textVisibility: "private" } : {}) };
    },
  } as Parameters<typeof resolveInboundTrigger>[2];
  for (const channelTypes of [undefined, { privateText: { behavior: { requireMention: false } } }]) {
    const account = namedAccount({}, {
      behavior: { requireMention: false }, channelTypes,
      communities: { "11": { channelTypes: { text: { behavior: { streaming: { mode: "progress" } } } } } },
    });
    for (const mentionedIds of [[], ["55"]]) {
      const trigger = await resolveInboundTrigger({ ...msg, mentionedIds }, account, transport);
      assert.ok(trigger);
      assert.equal(trigger.behavior?.streaming, undefined);
    }
  }
  assert.deepEqual(calls, [true, true, true, true]);
});

test("failed metadata ignores class and category but preserves explicit room settings", async () => {
  const account = namedAccount({}, {
    communities: { "11": {
      behavior: { requireMention: true, streaming: { mode: "off" } },
      channelTypes: { privateText: { behavior: { requireMention: false } }, text: { behavior: { requireMention: false } } },
      categories: { "22": { behavior: { streaming: { mode: "progress" } } } },
      channels: { "33": { behavior: { messages: { linkPreview: false } } } },
    } },
  });
  const transport = {
    botId: "55", signal: new AbortController().signal,
    resolveCommunityChannelMetadata: async () => undefined,
  } as Parameters<typeof resolveInboundTrigger>[2];
  assert.equal(await resolveInboundTrigger(msg, account, transport), undefined);
  const mentioned = { ...msg, mentionedIds: ["55"] };
  assert.deepEqual((await resolveInboundTrigger(mentioned, account, transport))?.behavior,
    { requireMention: true, streaming: { mode: "off" }, linkPreview: false });
});

test("explicit room tool progress overrides inherited false", () => {
  const account = namedAccount({ streaming: { toolProgressMessages: false } }, {
    behavior: { requireMention: false },
    communities: { "11": { channels: { "33": { behavior: { streaming: { toolProgressMessages: true } } } } } },
  });
  assert.equal(inboundTrigger(msg, account, "55")?.behavior?.fluxer?.toolProgressMessages, true);
  assert.equal(inboundTrigger({ ...msg, channelId: "34" }, account, "55")?.behavior?.fluxer?.toolProgressMessages, false);
});

const dm = { ...msg, scope: "direct" as const, guildId: undefined };
test("plan visibility inherits independently across accounts, DMs, communities and rooms", () => {
  const cfg = { channels: { "fluxer-for-openclaw": {
    behavior: { statusCard: { showPlan: false, showClock: true } },
    dm: { behavior: { statusCard: { showPlan: true } } },
    accounts: {
      alpha: { behavior: { statusCard: { showPlan: true } },
        dm: { policy: "pairing", behavior: { statusCard: { showPlan: false } } },
        communities: { "11": {
          behavior: { statusCard: { showPlan: false } },
          channels: { "33": { behavior: { statusCard: { showPlan: true } } } },
        } },
      },
      beta: { dm: { policy: "pairing" } },
    },
  } } };
  const alpha = resolveAccount(cfg, {}, "alpha"), beta = resolveAccount(cfg, {}, "beta");
  const room = (bot: typeof alpha, guildId: string, channelId: string) =>
    behaviorOverrides(bot.behaviorConfig, { guildId, channelId }).fluxer?.plan;
  assert.equal(room(beta, "11", "33"), false);
  assert.equal(room(alpha, "12", "33"), true);
  assert.equal(room(alpha, "11", "34"), false);
  assert.equal(room(alpha, "11", "33"), true);
  assert.deepEqual(inboundTrigger(dm, alpha, "55")?.behavior?.fluxer, { plan: false, clock: true });
  assert.deepEqual(inboundTrigger(dm, beta, "55")?.behavior?.fluxer, { plan: true, clock: true });
});

const sharedDm = {
  replyToMode: "off", linkPreview: false, includeReplyContext: true,
  streaming: { mode: "progress", progress: { commentary: true, maxLines: 2 } },
  fluxer: { reply: true, summary: { enabled: false, placement: "reply" }, recap: true, toolProgressMessages: false },
  showVoiceTranscript: true, voiceTranscriptReply: false,
  captionedFinalText: true,
};

test("shared DM behavior applies to named bots without enabling DMs or changing community behavior", () => {
  const ordinary = { replyToMode: "first", linkPreview: true, requireMention: true };
  const root = {
    behavior: { messages: { replyToMode: "first", linkPreview: true }, requireMention: true },
    dm: { behavior: {
      messages: { replyToMode: "off", linkPreview: false, includeReplyContext: true },
      streaming: { ...sharedDm.streaming, toolProgressMessages: false },
      statusCard: { replyToMessage: true, summary: { enabled: false, placement: "reply" }, showRecap: true },
      voiceNote: { showTranscript: true, transcriptReply: false, includeFinalText: true },
    } },
    accounts: { beta: { dm: { policy: "pairing" } }, alpha: { dm: { policy: "pairing" } }, disabled: {} },
  };
  const cfg = { channels: { "fluxer-for-openclaw": root } };
  for (const id of ["beta", "alpha"]) {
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
    behavior: { messages: { linkPreview: true }, streaming: { mode: "off" } },
    dm: { behavior: { messages: { replyToMode: "off", linkPreview: false }, voiceNote: { showTranscript: true } } },
    accounts: { alpha: {
      behavior: { messages: { replyToMode: "all", linkPreview: true, includeReplyContext: true }, streaming: { mode: "progress" } },
      dm: { policy: "pairing", behavior: { messages: { replyToMode: "first" }, voiceNote: { showTranscript: false } } },
    } },
  } } }, {}, "alpha");
  const ordinary = { replyToMode: "all", linkPreview: true, streaming: { mode: "progress" }, includeReplyContext: true };
  assert.deepEqual(inboundTrigger(dm, account, "55")?.behavior,
    { ...ordinary, replyToMode: "first", linkPreview: false, showVoiceTranscript: false });
  assert.deepEqual(inboundTrigger({ ...msg, mentionedIds: ["55"] }, account, "55")?.behavior, ordinary);
  const fallback = namedAccount({}, { dm: { policy: "pairing" }, behavior: {
    messages: { replyToMode: "all", linkPreview: true, includeReplyContext: true }, streaming: { mode: "progress" },
  } });
  assert.deepEqual(inboundTrigger(dm, fallback, "55")?.behavior, ordinary);
});

test("reaction overrides inherit independently through community, class, category and room", () => {
  const defaults = { reactions: { acknowledgement: { emoji: "👀", scope: "group-mentions" }, status: { enabled: true } } };
  const account = namedAccount(defaults, {
    behavior: { reactions: { acknowledgement: { emoji: "🌌" } } },
    communities: { "11": {
      behavior: { reactions: { acknowledgement: { scope: "group-all" } } },
      channelTypes: { privateText: { behavior: { reactions: { acknowledgement: { emoji: "💜" } } } } },
      categories: { "22": { behavior: { reactions: { status: { enabled: false } } } } },
      channels: { "33": { behavior: { reactions: { acknowledgement: { emoji: "" } } } } },
    } },
  });
  const metadata = { kind: "text", textVisibility: "private", categoryId: "22" } as const;
  const resolve = (guildId: string, channelId: string) =>
    behaviorOverrides(account.behaviorConfig, { guildId, channelId, metadata });
  assert.deepEqual(resolve("12", "33"), { ackReaction: "🌌", ackReactionScope: "group-mentions", statusReactions: { enabled: true } });
  const category = { ackReaction: "💜", ackReactionScope: "group-all", statusReactions: { enabled: false } };
  assert.deepEqual(resolve("11", "34"), category);
  assert.deepEqual(resolve("11", "33"), { ...category, ackReaction: "" });
});

test("shared and account DM reactions override bot behavior without affecting communities", () => {
  const ordinary = { ackReaction: "👀", ackReactionScope: "all", statusReactions: { enabled: true } };
  const account = resolveAccount({ channels: { "fluxer-for-openclaw": {
    behavior: { reactions: { acknowledgement: { emoji: "👀", scope: "all" }, status: { enabled: true } } },
    dm: { behavior: { reactions: { acknowledgement: { emoji: "💜", scope: "direct" }, status: { enabled: false } } } },
    accounts: { alpha: { dm: { policy: "pairing", behavior: { reactions: { acknowledgement: { emoji: "" } } } } } },
  } } }, {}, "alpha");
  assert.deepEqual(inboundTrigger(dm, account, "55")?.behavior,
    { ackReaction: "", ackReactionScope: "direct", statusReactions: { enabled: false } });
  assert.deepEqual(inboundTrigger({ ...msg, mentionedIds: ["55"] }, account, "55")?.behavior, ordinary);
});

test("Fluxer settings inherit per field, including false and independent summary placement", () => {
  const account = resolveAccount({ channels: { "fluxer-for-openclaw": {
    behavior: { statusCard: { showClock: true, showModel: true, summary: { enabled: true, placement: "append" } } },
    dm: { behavior: { statusCard: { summary: { placement: "reply" } } } },
    accounts: { alpha: {
      behavior: { statusCard: { replyToMessage: true, showRecap: true } },
      dm: { policy: "pairing", behavior: { statusCard: { replyToMessage: false, summary: { enabled: false } } } },
      communities: { "11": {
        behavior: { statusCard: { showClock: false } },
        channelTypes: { text: { behavior: { statusCard: { showModel: false } } } },
        categories: { "22": { behavior: { statusCard: { summary: { enabled: false } } } } },
        channels: { "33": { behavior: { statusCard: { showRecap: false, summary: { placement: "reply" } } } } },
      } },
    } },
  } } }, {}, "alpha");
  const inRoom = (channelId: string) => behaviorOverrides(account.behaviorConfig, { guildId: "11", channelId,
    metadata: { kind: "text", textVisibility: "visible", categoryId: "22" } }).fluxer;
  assert.deepEqual(inRoom("33"), { clock: false, model: false, reply: true, recap: false,
    summary: { enabled: false, placement: "reply" } });
  assert.deepEqual(inRoom("34"), { clock: false, model: false, reply: true, recap: true,
    summary: { enabled: false, placement: "append" } });
  assert.deepEqual(inboundTrigger(dm, account, "55")?.behavior?.fluxer, { clock: true, model: true,
    reply: false, recap: true, summary: { enabled: false, placement: "reply" } });
});

test("reaction menus inherit by field without filling defaults or changing the card model flag", () => {
  const account = resolveAccount({ channels: { "fluxer-for-openclaw": {
    behavior: { statusCard: { showModel: true }, reactionMenus: { enabled: true, commands: { verbose: false }, timeoutSeconds: 30 } },
    dm: { behavior: { reactionMenus: { commands: { think: false } } } },
    accounts: { alpha: {
      behavior: { reactionMenus: { commands: { model: false } } },
      dm: { behavior: { reactionMenus: { commands: { verbose: true } } } },
      communities: { "11": {
        behavior: { reactionMenus: { commands: { reasoning: false } } },
        channelTypes: { text: { behavior: { reactionMenus: { timeoutSeconds: 60 } } } },
        categories: { "22": { behavior: { reactionMenus: { commands: { think: true } } } } },
        channels: { "33": { behavior: { reactionMenus: { enabled: false, commands: { think: false } } } } },
      } },
    } },
  } } }, {}, "alpha");
  const inRoom = (channelId: string) => behaviorOverrides(account.behaviorConfig, { guildId: "11", channelId,
    metadata: { kind: "text", textVisibility: "visible", categoryId: "22" } }).fluxer;
  const inherited = { enabled: true, model: false, verbose: false, reasoning: false, think: true, timeoutSeconds: 60 };
  assert.deepEqual(inRoom("33"), { model: true, reactionMenus: { ...inherited, enabled: false, think: false } });
  assert.deepEqual(inRoom("34"), { model: true, reactionMenus: inherited });
  assert.deepEqual(behaviorOverrides(account.behaviorConfig, { direct: true, channelId: "44" }).fluxer,
    { model: true, reactionMenus: { enabled: true, model: false, verbose: true, think: false, timeoutSeconds: 30 } });
  assert.deepEqual(behaviorOverrides({ account: { reactionMenus: { commands: { model: true } } } }, { channelId: "33" }),
    { fluxer: { reactionMenus: { model: true } } });
});

test("Fluxer status inherits per field and explicit false hides an inherited icon", () => {
  const account = resolveAccount({ channels: { "fluxer-for-openclaw": {
    behavior: { statusCard: { status: { mode: "list", icon: "💬" } } },
    dm: { behavior: { statusCard: { status: { timestamp: "time" } } } },
    accounts: { alpha: {
      behavior: { statusCard: { status: { maxLines: 5 } } },
      dm: { policy: "pairing", behavior: { statusCard: { status: { icon: false } } } },
      communities: { "11": {
        behavior: { statusCard: { status: { timestamp: "elapsed" } } },
        channelTypes: { text: { behavior: { statusCard: { status: { maxLines: 8 } } } } },
        categories: { "22": { behavior: { statusCard: { status: { icon: "⚙️" } } } } },
        channels: { "33": { behavior: { statusCard: { status: { icon: false, timestamp: "off" } } } } },
      } },
    } },
  } } }, {}, "alpha");
  const inRoom = (channelId: string) => behaviorOverrides(account.behaviorConfig, { guildId: "11", channelId,
    metadata: { kind: "text", textVisibility: "visible", categoryId: "22" } }).fluxer?.status;
  assert.deepEqual(inRoom("33"), { mode: "list", maxLines: 8, icon: false, timestamp: "off" });
  assert.deepEqual(inRoom("34"), { mode: "list", maxLines: 8, icon: "⚙️", timestamp: "elapsed" });
  assert.deepEqual(inboundTrigger(dm, account, "55")?.behavior?.fluxer?.status,
    { mode: "list", maxLines: 5, icon: false, timestamp: "time" });
});

test("streaming inherits by field across bot, community, class, category, room and DM", () => {
  const account = resolveAccount({ channels: { "fluxer-for-openclaw": {
    behavior: { streaming: { mode: "progress", progress: {
      commandText: "raw", narration: true, maxLines: 6, commentary: true,
    } } },
    dm: { behavior: { streaming: { progress: { commandText: "status" } } } },
    accounts: { alpha: {
      behavior: { streaming: { progress: { maxLines: 12 } } },
      dm: { policy: "pairing", behavior: { streaming: { progress: { narration: false, commentary: false } } } },
      communities: { "11": {
        behavior: { streaming: { progress: { maxLineChars: 80 } } },
        channelTypes: { text: { behavior: { streaming: { progress: { commandText: "status" } } } } },
        categories: { "22": { behavior: { streaming: { progress: { commentary: false } } } } },
        channels: { "33": { behavior: { streaming: { mode: "off" } } } },
      } },
    } },
  } } }, {}, "alpha");
  const inRoom = (channelId: string) => behaviorOverrides(account.behaviorConfig, { guildId: "11", channelId,
    metadata: { kind: "text", textVisibility: "visible", categoryId: "22" } });
  const progress = { commentary: false, maxLineChars: 80, commandText: "status", narration: true, maxLines: 12 };
  assert.deepEqual(inRoom("33"), { streaming: { mode: "off", progress } });
  assert.deepEqual(inRoom("34"), { streaming: { mode: "progress", progress } });
  assert.deepEqual(inboundTrigger(dm, account, "55")?.behavior, { streaming: {
    mode: "progress", progress: { commentary: false, maxLines: 12, commandText: "status", narration: false },
  } });
});

test("partial preview fields inherit independently of progress command text and activity", () => {
  const progress = { label: "Checking", commandText: "raw", toolProgress: true };
  const account = namedAccount({ streaming: { mode: "partial", progress } }, {
    behavior: { streaming: { preview: { toolProgress: false } } },
    communities: { "11": {
      behavior: { streaming: { preview: { commandText: "raw" } } },
      channels: {
        "33": { behavior: { streaming: { preview: { commandText: "status" } } } },
        "34": { behavior: { streaming: { preview: { toolProgress: true } } } },
      },
    } },
  });
  const preview = (guildId: string, channelId: string) =>
    behaviorOverrides(account.behaviorConfig, { guildId, channelId }).streaming;
  assert.deepEqual(preview("11", "33"), { mode: "partial", progress, preview: { toolProgress: false, commandText: "status" } });
  assert.deepEqual(preview("11", "34"), { mode: "partial", progress, preview: { toolProgress: true, commandText: "raw" } });
  assert.deepEqual(preview("12", "33"), { mode: "partial", progress, preview: { toolProgress: false } });
});

test("block previews, display flags and reactions inherit per field in rooms and DMs", () => {
  const account = resolveAccount({ channels: { "fluxer-for-openclaw": {
    behavior: {
      streaming: { mode: "block", preview: { chunk: { minChars: 50, breakPreference: "paragraph" } } },
      statusCard: { minimal: true, showSubagentCount: true },
      reactions: { status: { enabled: true, emojis: { done: "✅" }, timing: { debounceMs: 200 } } },
    },
    dm: { behavior: {
      streaming: { preview: { chunk: { minChars: 100 } } },
      reactions: { status: { emojis: { done: "🏁" }, timing: { debounceMs: 0 } } },
    } },
    accounts: { alpha: {
      behavior: {
        streaming: { preview: { toolProgress: false, chunk: { maxChars: 400 } } },
        reactions: { status: { emojis: { thinking: "🤔" }, timing: { doneHoldMs: 500 } } },
      },
      dm: { policy: "pairing", behavior: {
        streaming: { preview: { chunk: { breakPreference: "sentence" } } },
        reactions: { status: { emojis: { thinking: "💡" }, timing: { doneHoldMs: 0 } } },
      } },
      communities: { "11": {
        behavior: { statusCard: { minimal: false }, reactions: { status: { enabled: false } } },
        channels: { "33": { behavior: {
          streaming: { preview: { chunk: { breakPreference: "newline" } } },
          statusCard: { showSubagentCount: false },
          reactions: { status: { emojis: { done: "👍" }, timing: { debounceMs: 0 } } },
        } } },
      } },
    } },
  } } }, {}, "alpha");
  assert.deepEqual(behaviorOverrides(account.behaviorConfig, { guildId: "11", channelId: "33" }), {
    streaming: { mode: "block", preview: { toolProgress: false,
      chunk: { minChars: 50, maxChars: 400, breakPreference: "newline" } } },
    fluxer: { minimal: false, delegated: false },
    statusReactions: { enabled: false, emojis: { thinking: "🤔", done: "👍" },
      timing: { debounceMs: 0, doneHoldMs: 500 } },
  });
  assert.deepEqual(inboundTrigger(dm, account, "55")?.behavior, {
    streaming: { mode: "block", preview: { toolProgress: false,
      chunk: { minChars: 100, maxChars: 400, breakPreference: "sentence" } } },
    fluxer: { minimal: true, delegated: true },
    statusReactions: { enabled: true, emojis: { thinking: "💡", done: "🏁" },
      timing: { debounceMs: 0, doneHoldMs: 0 } },
  });
});

test("patch counts inherit independently and explicit false wins in DMs and community rooms", () => {
  const off = { behavior: { statusCard: { showPatchSummary: false } } };
  const bot = namedAccount({ statusCard: { showPatchSummary: true } }, {
    dm: { policy: "pairing", ...off }, behavior: { requireMention: false },
    communities: { "11": { channels: { "33": off } }, "12": off },
  });
  const enabled = (message: typeof msg) => inboundTrigger(message, bot, "55")?.behavior?.fluxer?.patchSummary;
  assert.equal(enabled(dm), false);
  assert.equal(enabled(msg), false);
  assert.equal(enabled({ ...msg, channelId: "34" }), true);
  assert.equal(enabled({ ...msg, guildId: "12" }), false);
  const inherited = namedAccount({ statusCard: { showPatchSummary: true } }, { dm: { policy: "pairing" } });
  assert.equal(inboundTrigger(dm, inherited, "55")?.behavior?.fluxer?.patchSummary, true);
});

test("tool status icons are opt-in and inherit independently of patch counts in DMs and rooms", () => {
  const unset = namedAccount({ statusCard: { showPatchSummary: true } }, { dm: { policy: "pairing" } });
  assert.deepEqual(inboundTrigger(dm, unset, "55")?.behavior?.fluxer, { patchSummary: true });

  const off = { behavior: { statusCard: { showToolStatusIcons: false } } };
  const bot = namedAccount({ statusCard: { showToolStatusIcons: true } }, {
    behavior: { requireMention: false, statusCard: { showPatchSummary: true } },
    dm: { policy: "pairing", ...off },
    communities: { "11": { channels: { "33": off } } },
  });
  const expected = { toolStatusIcons: false, patchSummary: true };
  assert.deepEqual(inboundTrigger(dm, bot, "55")?.behavior?.fluxer, expected);
  assert.deepEqual(inboundTrigger(msg, bot, "55")?.behavior?.fluxer, expected);
  assert.deepEqual(inboundTrigger({ ...msg, channelId: "34" }, bot, "55")?.behavior?.fluxer,
    { toolStatusIcons: true, patchSummary: true });
});

test("tool status icons follow account, community, channel class, category and room precedence", () => {
  const on = { statusCard: { showToolStatusIcons: true } };
  const off = { statusCard: { showToolStatusIcons: false } };
  const settings = { defaults: on, account: off, communities: { "11": {
    behavior: on, channelTypes: { text: { behavior: off } },
    categories: { "22": { behavior: on } }, channels: { "33": { behavior: off } },
  } } };
  const target = { guildId: "11", channelId: "34" };
  const metadata = { kind: "text", textVisibility: "visible" } as const;
  const category = { ...metadata, categoryId: "22" };
  assert.equal(behaviorOverrides(settings, { ...target, direct: true }).fluxer?.toolStatusIcons, false);
  assert.equal(behaviorOverrides(settings, target).fluxer?.toolStatusIcons, true);
  assert.equal(behaviorOverrides(settings, { ...target, metadata }).fluxer?.toolStatusIcons, false);
  assert.equal(behaviorOverrides(settings, { ...target, metadata: category }).fluxer?.toolStatusIcons, true);
  assert.equal(behaviorOverrides(settings, { ...msg, metadata: category }).fluxer?.toolStatusIcons, false);
});

test("voice policies inherit by field through bot, community, voice class, category and room", () => {
  const account = namedAccount({ voiceCall: { aloneTimeoutSeconds: 30, leaveWhenAlone: true } }, {
    behavior: { voiceCall: { stopShareWhenAlone: false } },
    communities: { "11": {
      behavior: { voiceCall: { aloneTimeoutSeconds: 21 } },
      channelTypes: { voice: { behavior: { voiceCall: { leaveWhenAlone: false } } } },
      categories: { "22": { behavior: { voiceCall: { stopShareWhenAlone: true } } } },
      channels: { "33": { behavior: { voiceCall: { aloneTimeoutSeconds: 0 } } } },
    } },
  });
  const resolve = (guildId: string, channelId: string, categoryId?: string) =>
    behaviorOverrides(account.behaviorConfig, { guildId, channelId, metadata: { kind: "voice", categoryId } }).voice;
  assert.deepEqual(resolve("12", "34"), { aloneTimeoutSeconds: 30, leaveWhenAlone: true, stopShareWhenAlone: false });
  assert.deepEqual(resolve("11", "34"), { aloneTimeoutSeconds: 21, leaveWhenAlone: false, stopShareWhenAlone: false });
  assert.deepEqual(resolve("11", "33", "22"), { aloneTimeoutSeconds: 0, leaveWhenAlone: false, stopShareWhenAlone: true });
});

test("live transcript style inherits independently through all voice scopes", () => {
  const account = namedAccount({ voiceCall: { input: { transcriptStyle: "quote" } }, voiceNote: { showTranscript: true } }, {
    behavior: { voiceCall: { input: { transcriptStyle: "embed" } } },
    communities: { "11": {
      behavior: { voiceCall: { input: { transcriptStyle: "quote" } } },
      channelTypes: { voice: { behavior: { voiceCall: { input: { transcriptStyle: "embed" } } } } },
      categories: { "22": { behavior: { voiceCall: { input: { transcriptStyle: "quote" } } } } },
      channels: { "33": { behavior: { voiceCall: { input: { transcriptStyle: "embed" } } } } },
    } },
  });
  const resolve = (guildId: string, channelId: string, metadata?: { kind: "voice"; categoryId?: string }) =>
    behaviorOverrides(account.behaviorConfig, { guildId, channelId, metadata });
  assert.equal(resolve("12", "34").liveTranscriptStyle, "embed");
  assert.equal(resolve("11", "34").liveTranscriptStyle, "quote");
  assert.equal(resolve("11", "34", { kind: "voice" }).liveTranscriptStyle, "embed");
  assert.equal(resolve("11", "34", { kind: "voice", categoryId: "22" }).liveTranscriptStyle, "quote");
  assert.deepEqual(resolve("11", "33", { kind: "voice", categoryId: "22" }),
    { liveTranscriptStyle: "embed", showVoiceTranscript: true });
  const override = namedAccount({ voiceCall: { input: { transcriptStyle: "quote" } } },
    { behavior: { voiceCall: { input: { transcriptStyle: "text" } } } });
  assert.equal(override.liveTranscriptStyle, "text");
  assert.equal(behaviorOverrides(override.behaviorConfig, { channelId: "34" }).liveTranscriptStyle, "text");
  const inherited = namedAccount({ voiceCall: { input: { transcriptStyle: "quote" } } }, {});
  assert.equal(behaviorOverrides(inherited.behaviorConfig, { channelId: "34" }).liveTranscriptStyle, "quote");
});

test("voice note style inherits independently in rooms and DMs", () => {
  const account = namedAccount({ voiceNote: { transcriptStyle: "text" } }, {
    behavior: { voiceCall: { input: { transcriptStyle: "embed" } } }, dm: { behavior: { voiceNote: { transcriptStyle: "quote" } } },
    communities: { "11": { channels: { "33": { behavior: { voiceNote: { transcriptStyle: "embed" } } } } } },
  });
  const resolve = (channelId: string, direct = false) =>
    behaviorOverrides(account.behaviorConfig, { guildId: "11", channelId, direct });
  assert.equal(resolve("32").voiceTranscriptStyle, "text");
  assert.equal(resolve("33").voiceTranscriptStyle, "embed");
  assert.equal(resolve("44", true).voiceTranscriptStyle, "quote");
  assert.equal(resolve("32").liveTranscriptStyle, "embed");
});

test("live output defaults to text and inherits through every voice scope", () => {
  assert.equal(namedAccount({}, {}).liveVoiceOutput, "text");
  const account = namedAccount({ voiceCall: { output: { mode: "call" } } }, {
    behavior: { voiceCall: { output: { mode: "textAndCall" } } },
    communities: { "11": {
      behavior: { voiceCall: { output: { mode: "text" } } },
      channelTypes: { voice: { behavior: { voiceCall: { output: { mode: "voiceNote" } } } } },
      categories: { "22": { behavior: { voiceCall: { output: { mode: "call" } } } } },
      channels: { "33": { behavior: { voiceCall: { output: { mode: "textAndCall" } } } } },
    } },
  });
  const resolve = (guildId: string, channelId: string, metadata?: { kind: "voice"; categoryId?: string }) =>
    behaviorOverrides(account.behaviorConfig, { guildId, channelId, metadata }).liveVoiceOutput;
  assert.equal(resolve("12", "34"), "both");
  assert.equal(resolve("11", "34"), "text");
  assert.equal(resolve("11", "34", { kind: "voice" }), "voice");
  assert.equal(resolve("11", "34", { kind: "voice", categoryId: "22" }), "call");
  assert.equal(resolve("11", "33", { kind: "voice", categoryId: "22" }), "both");
});

test("live interruption settings inherit independently down to a room, including zero silence", () => {
  const account = namedAccount({ voiceCall: { output: { resumeSilenceMs: 1800, resumeTimeoutSeconds: 30 } } }, {
    behavior: { voiceCall: { output: { interruption: "ignore" } } },
    communities: { "11": {
      behavior: { voiceCall: { output: { interruption: "cancel" } } },
      channelTypes: { voice: { behavior: { voiceCall: { output: { resumeSilenceMs: 2000 } } } } },
      categories: { "22": { behavior: { voiceCall: { output: { resumeTimeoutSeconds: 10 } } } } },
      channels: { "33": { behavior: { voiceCall: { output: { interruption: "pause", resumeSilenceMs: 0 } } } } },
    } },
  });
  const resolve = (guildId: string, channelId: string) => behaviorOverrides(account.behaviorConfig, {
    guildId, channelId, metadata: { kind: "voice", categoryId: "22" },
  });
  assert.deepEqual(resolve("12", "34"), { liveVoiceInterruption: "ignore", liveVoiceSilenceMs: 1800, liveVoiceResumeTimeoutSeconds: 30 });
  assert.deepEqual(resolve("11", "34"), { liveVoiceInterruption: "cancel", liveVoiceSilenceMs: 2000, liveVoiceResumeTimeoutSeconds: 10 });
  assert.deepEqual(resolve("11", "33"), { liveVoiceInterruption: "pause", liveVoiceSilenceMs: 0, liveVoiceResumeTimeoutSeconds: 10 });
});

test("summary fields inherit independently across accounts, DMs and rooms", () => {
  const account = resolveAccount({ channels: { "fluxer-for-openclaw": {
    behavior: { statusCard: { summary: { showTools: false, showCompaction: true } } },
    accounts: { alpha: {
      dm: { policy: "pairing", behavior: { statusCard: { summary: { showCompaction: false } } } },
      communities: { "11": { channels: { "33": { behavior: { statusCard: { summary: { showTools: true } } } } } } },
    } },
  } } }, {}, "alpha");
  assert.deepEqual(inboundTrigger(dm, account, "55")?.behavior?.fluxer?.summary, { showTools: false, showCompaction: false });
  assert.deepEqual(behaviorOverrides(account.behaviorConfig, { guildId: "11", channelId: "33",
    metadata: { kind: "text", textVisibility: "visible" } }).fluxer?.summary, { showTools: true, showCompaction: true });
});
