import assert from "node:assert/strict";
import test from "node:test";
import { behaviorOverrides } from "../src/behavior.ts";
import { inboundTrigger, resolveAccount, resolveInboundTrigger } from "../src/channel.ts";

const config = {
  defaults: { linkPreview: true, replyToMode: "off" },
  account: { streaming: { mode: "partial" } },
  communities: { "11": {
    behavior: { requireMention: true },
    channelClasses: { privateText: { requireMention: false }, text: { replyToMode: "first" }, voice: { linkPreview: false } },
    categories: { "22": { behavior: { streaming: { mode: "progress" } } } },
    rooms: { "33": { behavior: { streaming: { mode: "off" } } } },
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
  const account = namedAccount({ linkPreview: true, requireMention: true }, {
    linkPreview: false, channels: { "33": { requireMention: false } },
    communities: { "11": { behavior: { requireMention: true } } },
  });
  const result = inboundTrigger(msg, account, "55");
  assert.equal(result?.requireMention, false);
  assert.equal(result?.behavior?.linkPreview, false);
  const updated = namedAccount({ linkPreview: true, requireMention: true }, {
    linkPreview: false, channels: { "33": { requireMention: false } },
    behavior: { linkPreview: true },
    communities: { "11": { rooms: { "33": { behavior: { requireMention: true } } } } },
  });
  assert.equal(inboundTrigger(msg, updated, "55"), undefined);
  assert.equal(inboundTrigger({ ...msg, mentionedIds: ["55"] }, updated, "55")?.behavior?.linkPreview, true);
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
      communities: { "11": { channelClasses: { text: { streaming: { mode: "progress" } } } } },
    });
    for (const mentionedIds of [[], ["55"]]) {
      assert.equal((await resolveInboundTrigger({ ...msg, mentionedIds }, account, transport))?.behavior?.streaming, undefined);
    }
  }
  assert.deepEqual(calls, [true, true, true, true]);
});

test("failed metadata ignores class and category but preserves explicit room settings", async () => {
  const account = namedAccount({}, {
    communities: { "11": {
      behavior: { requireMention: true, streaming: { mode: "off" } },
      channelClasses: { privateText: { requireMention: false }, text: { requireMention: false } },
      categories: { "22": { behavior: { streaming: { mode: "progress" } } } },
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
    { requireMention: true, streaming: { mode: "off" }, linkPreview: false });
});

test("explicit room tool progress overrides inherited false", () => {
  const account = namedAccount({ fluxer: { toolProgressMessages: false } }, {
    requireMention: false,
    communities: { "11": { rooms: { "33": { behavior: { fluxer: { toolProgressMessages: true } } } } } },
  });
  assert.equal(inboundTrigger(msg, account, "55")?.behavior?.fluxer?.toolProgressMessages, true);
  assert.equal(inboundTrigger({ ...msg, channelId: "34" }, account, "55")?.behavior?.fluxer?.toolProgressMessages, false);
});

const dm = { ...msg, scope: "direct" as const, guildId: undefined };
test("plan visibility inherits independently across accounts, DMs, communities and rooms", () => {
  const cfg = { channels: { "fluxer-for-openclaw": {
    behavior: { fluxer: { plan: false, clock: true } },
    dm: { behavior: { fluxer: { plan: true } } },
    accounts: {
      alpha: { dmPolicy: "pairing", behavior: { fluxer: { plan: true } },
        dm: { behavior: { fluxer: { plan: false } } },
        communities: { "11": {
          behavior: { fluxer: { plan: false } },
          rooms: { "33": { behavior: { fluxer: { plan: true } } } },
        } },
      },
      beta: { dmPolicy: "pairing" },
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
    behavior: { linkPreview: true, streaming: { mode: "off" } },
    dm: { behavior: { replyToMode: "off", linkPreview: false, showVoiceTranscript: true } },
    accounts: { alpha: {
      dmPolicy: "pairing", includeReplyContext: true,
      behavior: { replyToMode: "all", linkPreview: true, streaming: { mode: "progress" } },
      dm: { behavior: { replyToMode: "first", showVoiceTranscript: false } },
    } },
  } } }, {}, "alpha");
  const ordinary = { replyToMode: "all", linkPreview: true, streaming: { mode: "progress" }, includeReplyContext: true };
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

test("Fluxer settings inherit per field, including false and independent summary placement", () => {
  const account = resolveAccount({ channels: { "fluxer-for-openclaw": {
    behavior: { fluxer: { clock: true, model: true, summary: { enabled: true, placement: "append" } } },
    dm: { behavior: { fluxer: { summary: { placement: "reply" } } } },
    accounts: { alpha: {
      behavior: { fluxer: { reply: true, recap: true } },
      dmPolicy: "pairing", dm: { behavior: { fluxer: { reply: false, summary: { enabled: false } } } },
      communities: { "11": {
        behavior: { fluxer: { clock: false } },
        channelClasses: { text: { fluxer: { model: false } } },
        categories: { "22": { behavior: { fluxer: { summary: { enabled: false } } } } },
        rooms: { "33": { behavior: { fluxer: { recap: false, summary: { placement: "reply" } } } } },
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
    behavior: { fluxer: { model: true, reactionMenus: { enabled: true, verbose: false, timeoutSeconds: 30 } } },
    dm: { behavior: { fluxer: { reactionMenus: { think: false } } } },
    accounts: { alpha: {
      behavior: { fluxer: { reactionMenus: { model: false } } },
      dm: { behavior: { fluxer: { reactionMenus: { verbose: true } } } },
      communities: { "11": {
        behavior: { fluxer: { reactionMenus: { reasoning: false } } },
        channelClasses: { text: { fluxer: { reactionMenus: { timeoutSeconds: 60 } } } },
        categories: { "22": { behavior: { fluxer: { reactionMenus: { think: true } } } } },
        rooms: { "33": { behavior: { fluxer: { reactionMenus: { enabled: false, think: false } } } } },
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
  assert.deepEqual(behaviorOverrides({ account: { fluxer: { reactionMenus: { model: true } } } }, { channelId: "33" }),
    { fluxer: { reactionMenus: { model: true } } });
});

test("Fluxer status inherits per field and explicit false hides an inherited icon", () => {
  const account = resolveAccount({ channels: { "fluxer-for-openclaw": {
    behavior: { fluxer: { status: { mode: "list", icon: "💬" } } },
    dm: { behavior: { fluxer: { status: { timestamp: "time" } } } },
    accounts: { alpha: {
      behavior: { fluxer: { status: { maxLines: 5 } } },
      dmPolicy: "pairing", dm: { behavior: { fluxer: { status: { icon: false } } } },
      communities: { "11": {
        behavior: { fluxer: { status: { timestamp: "elapsed" } } },
        channelClasses: { text: { fluxer: { status: { maxLines: 8 } } } },
        categories: { "22": { behavior: { fluxer: { status: { icon: "⚙️" } } } } },
        rooms: { "33": { behavior: { fluxer: { status: { icon: false, timestamp: "off" } } } } },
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
      behavior: { streaming: { progress: { maxLines: 12 } } }, dmPolicy: "pairing",
      dm: { behavior: { streaming: { progress: { narration: false, commentary: false } } } },
      communities: { "11": {
        behavior: { streaming: { progress: { maxLineChars: 80 } } },
        channelClasses: { text: { streaming: { progress: { commandText: "status" } } } },
        categories: { "22": { behavior: { streaming: { progress: { commentary: false } } } } },
        rooms: { "33": { behavior: { streaming: { mode: "off" } } } },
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
      rooms: {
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
      fluxer: { minimal: true, delegated: true },
      statusReactions: { enabled: true, emojis: { done: "✅" }, timing: { debounceMs: 200 } },
    },
    dm: { behavior: {
      streaming: { preview: { chunk: { minChars: 100 } } },
      statusReactions: { emojis: { done: "🏁" }, timing: { debounceMs: 0 } },
    } },
    accounts: { alpha: {
      dmPolicy: "pairing",
      behavior: {
        streaming: { preview: { toolProgress: false, chunk: { maxChars: 400 } } },
        statusReactions: { emojis: { thinking: "🤔" }, timing: { doneHoldMs: 500 } },
      },
      dm: { behavior: {
        streaming: { preview: { chunk: { breakPreference: "sentence" } } },
        statusReactions: { emojis: { thinking: "💡" }, timing: { doneHoldMs: 0 } },
      } },
      communities: { "11": {
        behavior: { fluxer: { minimal: false }, statusReactions: { enabled: false } },
        rooms: { "33": { behavior: {
          streaming: { preview: { chunk: { breakPreference: "newline" } } },
          fluxer: { delegated: false },
          statusReactions: { emojis: { done: "👍" }, timing: { debounceMs: 0 } },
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
  const off = { behavior: { fluxer: { patchSummary: false } } };
  const bot = namedAccount({ fluxer: { patchSummary: true } }, {
    dmPolicy: "pairing", dm: off, requireMention: false,
    communities: { "11": { rooms: { "33": off } }, "12": off },
  });
  const enabled = (message: typeof msg) => inboundTrigger(message, bot, "55")?.behavior?.fluxer?.patchSummary;
  assert.equal(enabled(dm), false);
  assert.equal(enabled(msg), false);
  assert.equal(enabled({ ...msg, channelId: "34" }), true);
  assert.equal(enabled({ ...msg, guildId: "12" }), false);
  const inherited = namedAccount({ fluxer: { patchSummary: true } }, { dmPolicy: "pairing" });
  assert.equal(inboundTrigger(dm, inherited, "55")?.behavior?.fluxer?.patchSummary, true);
});

test("tool status icons are opt-in and inherit independently of patch counts in DMs and rooms", () => {
  const unset = namedAccount({ fluxer: { patchSummary: true } }, { dmPolicy: "pairing" });
  assert.deepEqual(inboundTrigger(dm, unset, "55")?.behavior?.fluxer, { patchSummary: true });

  const off = { behavior: { fluxer: { toolStatusIcons: false } } };
  const bot = namedAccount({ fluxer: { toolStatusIcons: true } }, {
    behavior: { fluxer: { patchSummary: true } },
    dmPolicy: "pairing", dm: off, requireMention: false,
    communities: { "11": { rooms: { "33": off } } },
  });
  const expected = { toolStatusIcons: false, patchSummary: true };
  assert.deepEqual(inboundTrigger(dm, bot, "55")?.behavior?.fluxer, expected);
  assert.deepEqual(inboundTrigger(msg, bot, "55")?.behavior?.fluxer, expected);
  assert.deepEqual(inboundTrigger({ ...msg, channelId: "34" }, bot, "55")?.behavior?.fluxer,
    { toolStatusIcons: true, patchSummary: true });
});

test("tool status icons follow account, community, channel class, category and room precedence", () => {
  const on = { fluxer: { toolStatusIcons: true } };
  const off = { fluxer: { toolStatusIcons: false } };
  const settings = { defaults: on, account: off, communities: { "11": {
    behavior: on, channelClasses: { text: off },
    categories: { "22": { behavior: on } }, rooms: { "33": { behavior: off } },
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
  const account = namedAccount({ voice: { aloneTimeoutSeconds: 30, leaveWhenAlone: true } }, {
    behavior: { voice: { stopShareWhenAlone: false } },
    communities: { "11": {
      behavior: { voice: { aloneTimeoutSeconds: 21 } },
      channelClasses: { voice: { voice: { leaveWhenAlone: false } } },
      categories: { "22": { behavior: { voice: { stopShareWhenAlone: true } } } },
      rooms: { "33": { behavior: { voice: { aloneTimeoutSeconds: 0 } } } },
    } },
  });
  const resolve = (guildId: string, channelId: string, categoryId?: string) =>
    behaviorOverrides(account.behaviorConfig, { guildId, channelId, metadata: { kind: "voice", categoryId } }).voice;
  assert.deepEqual(resolve("12", "34"), { aloneTimeoutSeconds: 30, leaveWhenAlone: true, stopShareWhenAlone: false });
  assert.deepEqual(resolve("11", "34"), { aloneTimeoutSeconds: 21, leaveWhenAlone: false, stopShareWhenAlone: false });
  assert.deepEqual(resolve("11", "33", "22"), { aloneTimeoutSeconds: 0, leaveWhenAlone: false, stopShareWhenAlone: true });
});

test("live transcript style inherits independently through all voice scopes", () => {
  const account = namedAccount({ liveTranscriptStyle: "quote", showVoiceTranscript: true }, {
    behavior: { liveTranscriptStyle: "embed" },
    communities: { "11": {
      behavior: { liveTranscriptStyle: "quote" },
      channelClasses: { voice: { liveTranscriptStyle: "embed" } },
      categories: { "22": { behavior: { liveTranscriptStyle: "quote" } } },
      rooms: { "33": { behavior: { liveTranscriptStyle: "embed" } } },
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
  const flat = namedAccount({ liveTranscriptStyle: "quote" }, { liveTranscriptStyle: "text" });
  assert.equal(flat.liveTranscriptStyle, "text");
  assert.equal(behaviorOverrides(flat.behaviorConfig, { channelId: "34" }).liveTranscriptStyle, "text");
  const inherited = namedAccount({ liveTranscriptStyle: "quote" }, {});
  assert.equal(behaviorOverrides(inherited.behaviorConfig, { channelId: "34" }).liveTranscriptStyle, "quote");
});

test("voice note style inherits independently in rooms and DMs", () => {
  const account = namedAccount({ voiceTranscriptStyle: "text" }, {
    behavior: { liveTranscriptStyle: "embed" }, dm: { behavior: { voiceTranscriptStyle: "quote" } },
    communities: { "11": { rooms: { "33": { behavior: { voiceTranscriptStyle: "embed" } } } } },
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
  const account = namedAccount({ liveVoiceOutput: "call" }, {
    behavior: { liveVoiceOutput: "both" },
    communities: { "11": {
      behavior: { liveVoiceOutput: "text" },
      channelClasses: { voice: { liveVoiceOutput: "voice" } },
      categories: { "22": { behavior: { liveVoiceOutput: "call" } } },
      rooms: { "33": { behavior: { liveVoiceOutput: "both" } } },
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
  const account = namedAccount({ liveVoiceSilenceMs: 1800, liveVoiceResumeTimeoutSeconds: 30 }, {
    behavior: { liveVoiceInterruption: "ignore" },
    communities: { "11": {
      behavior: { liveVoiceInterruption: "cancel" },
      channelClasses: { voice: { liveVoiceSilenceMs: 2000 } },
      categories: { "22": { behavior: { liveVoiceResumeTimeoutSeconds: 10 } } },
      rooms: { "33": { behavior: { liveVoiceInterruption: "pause", liveVoiceSilenceMs: 0 } } },
    } },
  });
  const resolve = (guildId: string, channelId: string) => behaviorOverrides(account.behaviorConfig, {
    guildId, channelId, metadata: { kind: "voice", categoryId: "22" },
  });
  assert.deepEqual(resolve("12", "34"), { liveVoiceInterruption: "ignore", liveVoiceSilenceMs: 1800, liveVoiceResumeTimeoutSeconds: 30 });
  assert.deepEqual(resolve("11", "34"), { liveVoiceInterruption: "cancel", liveVoiceSilenceMs: 2000, liveVoiceResumeTimeoutSeconds: 10 });
  assert.deepEqual(resolve("11", "33"), { liveVoiceInterruption: "pause", liveVoiceSilenceMs: 0, liveVoiceResumeTimeoutSeconds: 10 });
});
