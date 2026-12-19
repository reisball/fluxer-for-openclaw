import assert from "node:assert/strict";
import test from "node:test";
import { behaviorOverrides, resolveJoinGreeting, type JoinGreeting } from "../src/behavior.ts";
import { resolveAccount } from "../src/channel.ts";

const behavior = (communityJoin: JoinGreeting) => ({ greetings: { communityJoin } });

test("join settings inherit per leaf, including explicit false and whole list replacements", () => {
  assert.deepEqual(resolveJoinGreeting(undefined, "11"), {});
  const shared: JoinGreeting = {
    enabled: true, delivery: "both", timeZone: "UTC",
    channel: { channelId: "22", message: { mode: "pool", selection: "random", items: [{ text: "A" }, { text: "B" }] } },
    dm: { message: { mode: "agent", prompt: "Say hello", context: ["username", "time"] } },
  };
  const config = {
    defaults: behavior(shared),
    account: behavior({ delivery: "separate", channel: { message: { selection: "roundRobin" } },
      dm: { message: { prompt: "Offer a tip", context: ["displayName"] } } }),
    communities: {
      "11": { behavior: behavior({ timeZone: "Europe/Berlin", channel: { message: { items: [{ text: "C" }] } },
        dm: { message: { context: [] } } }) },
      "12": { behavior: behavior({ enabled: false }) },
    },
  };
  const before = structuredClone(config);
  assert.deepEqual(resolveJoinGreeting(config, "11"), {
    enabled: true, delivery: "separate", timeZone: "Europe/Berlin",
    channel: { channelId: "22", message: { mode: "pool", selection: "roundRobin", items: [{ text: "C" }] } },
    dm: { message: { mode: "agent", prompt: "Offer a tip", context: [] } },
  });
  assert.equal(resolveJoinGreeting(config, "12").enabled, false);
  assert.deepEqual(resolveJoinGreeting(config, "13"), {
    ...shared, delivery: "separate",
    channel: { channelId: "22", message: { ...shared.channel?.message, selection: "roundRobin" } },
    dm: { message: { mode: "agent", prompt: "Offer a tip", context: ["displayName"] } },
  });
  assert.deepEqual(config, before);
});

test("join settings and ordinary conversation settings never cross over", () => {
  const destination = { behavior: behavior({ enabled: false, delivery: "dm" }) };
  const { behaviorConfig } = resolveAccount({ channels: { "fluxer-for-openclaw": {
    behavior: behavior({ enabled: true, channel: { message: { text: "Hello" } } }), dm: destination,
    accounts: { alpha: {
      behavior: behavior({ channel: { channelId: "22" } }), dm: destination, channelTypes: { privateText: destination },
      communities: { "11": {
        behavior: behavior({ channel: { channelId: "33" } }), channels: { "33": destination },
        channelTypes: { text: destination }, categories: { "44": destination },
      } },
    } },
  } } }, {}, "alpha");
  assert.deepEqual(resolveJoinGreeting(behaviorConfig, "11"), {
    enabled: true, channel: { channelId: "33", message: { text: "Hello" } },
  });
  assert.deepEqual(behaviorOverrides(behaviorConfig, { guildId: "11", channelId: "33",
    metadata: { kind: "text", textVisibility: "visible", categoryId: "44" } }), {});
  assert.deepEqual(behaviorOverrides(behaviorConfig, { direct: true, channelId: "55" }), {});
});
