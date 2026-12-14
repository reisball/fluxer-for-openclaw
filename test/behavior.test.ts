import assert from "node:assert/strict";
import test from "node:test";
import { behaviorOverrides } from "../src/behavior.ts";
import { inboundTrigger, resolveAccount } from "../src/channel.ts";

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
  assert.deepEqual(behaviorOverrides(config, { ...target, privateText: true }), {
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
  assert.equal(inboundTrigger(msg, account, "55", "private")?.requireMention, false);
  assert.equal(inboundTrigger({ ...msg, channelId: "34" }, account, "55", "private"), undefined);
  assert.equal(inboundTrigger({ ...msg, senderId: "45" }, account, "55", "private"), undefined);
});
