import assert from "node:assert/strict";
import test from "node:test";
import type { GreetingMessage } from "../src/behavior.ts";
import { renderGreeting } from "../src/greeting-text.ts";

const member = { username: "sam", globalName: "Sam Lee", nickname: "Sunny", communityName: "Garden" };
const options = {
  now: new Date("2026-07-12T10:07:00Z"),
  nextIndex: () => assert.fail("unexpected rotation"),
  generate: async () => assert.fail("unexpected agent call"),
};

test("templates default to UTC and expand only the original placeholders", async () => {
  const text = "{salutation}, {displayName} ({username})! Welcome to {communityName} at {time}.";
  assert.equal(await renderGreeting({ text }, member, options), "Good morning, Sunny (sam)! Welcome to Garden at 10:07.");
  const name = { mode: "template", text: "{displayName} / {displayName}" } as const;
  assert.equal(await renderGreeting(name, { ...member, nickname: " " }, options), "Sam Lee / Sam Lee");
  assert.equal(await renderGreeting(name, { username: "sam" }, options), "sam / sam");
  assert.equal(await renderGreeting(name, { username: "{communityName}" }, options), "{communityName} / {communityName}");
});

test("salutation boundaries use the configured local clock", async () => {
  for (const [utc, expected] of [
    ["02:59", "04:59 Good evening"], ["03:00", "05:00 Good morning"],
    ["09:59", "11:59 Good morning"], ["10:00", "12:00 Good afternoon"],
    ["15:59", "17:59 Good afternoon"], ["16:00", "18:00 Good evening"],
  ]) {
    const now = new Date(`2026-07-12T${utc}:00Z`);
    assert.equal(await renderGreeting({ text: "{time} {salutation}" }, member, {
      ...options, now, timeZone: "Europe/Berlin",
    }), expected);
  }
});

test("pools default to random; only roundRobin requests a rotation index", async () => {
  const pool: GreetingMessage = { mode: "pool", items: [{ text: "Hi {username}" }, { text: "Hi {displayName}" }] };
  for (const selection of [undefined, "random"] as const) {
    const text = await renderGreeting({ ...pool, selection }, member, options);
    assert.ok(["Hi sam", "Hi Sunny"].includes(text));
  }
  const sizes: number[] = [];
  assert.equal(await renderGreeting({ ...pool, selection: "roundRobin" }, member, {
    ...options, nextIndex: size => { sizes.push(size); return 1; },
  }), "Hi Sunny");
  assert.deepEqual(sizes, [2]);
});

test("timeOfDay uses the first matching half-open local window including overnight", async () => {
  const message: GreetingMessage = {
    mode: "pool", selection: "timeOfDay", items: [
      { from: "21:30", until: "06:15", text: "Night {time}" },
      { from: "06:15", until: "22:00", text: "Day {time}" },
    ],
  };
  for (const [utc, expected] of [
    ["19:29", "Day 21:29"], ["19:30", "Night 21:30"], ["22:00", "Night 00:00"],
    ["04:14", "Night 06:14"], ["04:15", "Day 06:15"],
  ]) {
    const now = new Date(`2026-07-12T${utc}:00Z`);
    assert.equal(await renderGreeting(message, member, { ...options, now, timeZone: "Europe/Berlin" }), expected);
  }
});

test("agent receives literal prompt and only explicitly selected context; output is not re-expanded", async () => {
  const message: GreetingMessage = { mode: "agent", prompt: "Greet {username}" };
  const calls: unknown[] = [];
  const agent: Parameters<typeof renderGreeting>[2] = {
    ...options, timeZone: "Europe/Berlin",
    generate: async (prompt, context) => { calls.push([prompt, context]); return "Hello {username}"; },
  };
  assert.equal(await renderGreeting(message, member, agent), "Hello {username}");
  await renderGreeting({ ...message, context: ["displayName", "communityName", "time", "salutation"] }, member, agent);
  assert.deepEqual(calls, [
    ["Greet {username}", {}],
    ["Greet {username}", { displayName: "Sunny", communityName: "Garden", time: "12:07", salutation: "Good afternoon" }],
  ]);
});

test("missing community name fails only where requested and before generation", async () => {
  const user = { username: "sam" };
  assert.equal(await renderGreeting({ text: "{username}" }, user, options), "sam");
  await assert.rejects(renderGreeting({ text: "{communityName}" }, user, options), /communityName/);
  await assert.rejects(renderGreeting({
    mode: "agent", prompt: "Hello", context: ["communityName"],
  }, user, options), /communityName/);
});

test("incomplete or invalid messages and empty agent results never fall back to another mode", async () => {
  const pool: GreetingMessage = { mode: "pool", selection: "timeOfDay", text: "fallback" };
  for (const message of [
    {}, { text: " " }, { mode: "pool", text: "fallback", items: [] },
    { mode: "pool", items: [{ text: "ok" }, { text: " " }] },
    { ...pool, items: [{ text: "no window" }] },
    { ...pool, items: [{ text: "invalid", from: "00:00", until: "24:00" }] },
    { ...pool, items: [{ text: "empty", from: "10:00", until: "10:00" }] },
    { ...pool, items: [{ text: "gap", from: "09:00", until: "10:07" }] },
    { mode: "agent", text: "fallback" },
  ] satisfies GreetingMessage[]) {
    await assert.rejects(renderGreeting(message, member, options), /greeting/);
  }
  await assert.rejects(renderGreeting({ mode: "agent", prompt: "Hi", text: "fallback" }, member, {
    ...options, generate: async () => " ",
  }), /agent output/);
  await assert.rejects(renderGreeting({ text: "{time}" }, member, { ...options, timeZone: "bad/zone" }), RangeError);
});
