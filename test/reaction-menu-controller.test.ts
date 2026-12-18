import { createReactionEngine } from "../src/reaction-engine.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { createReactionMenuController, type MenuCommand } from "../src/reaction-menu-controller.ts";

const source = { channelId: "20", guildId: "10", userId: "30", messageId: "1" };
function fixture(options: { failSend?: () => boolean; count?: number; addReaction?: (emoji: string) => Promise<void> } = {}) {
  let sessionId = "session-a";
  let allowed = true;
  const abort = new AbortController();
  const posts: string[] = [];
  const applied: string[] = [];
  const reactions: string[][] = [];
  const engine = createReactionEngine({
    signal: abort.signal,
    botId: "99",
    async setOwnReaction(channelId, messageId, emoji) {
      reactions.push([channelId, messageId, emoji]);
      await options.addReaction?.(emoji);
    },
  });
  const controller = createReactionMenuController({
    signal: abort.signal, engine,
    async resolve(_, stage) {
      if (!allowed) return;
      const values = options.count ? Array.from({ length: options.count }, (_, i) => String(i)) :
        stage.provider ? ["model-a", "model-b"] : stage.command === "model" ? ["provider-a"] : ["off", "on"];
      return {
        owner: { ...source, sessionKey: "route", sessionId },
        title: stage.provider ?? stage.command,
        choices: values.map(value => ({ value, label: value })),
      };
    },
    async send(_, text) {
      if (options.failSend?.()) throw new Error("fixture send failed");
      posts.push(text);
      return String(posts.length + 100);
    },
    async apply(_, stage, value) { applied.push([stage.command, stage.provider, value].filter(Boolean).join(" ")); },
  });
  return { ...controller, react: engine.react, applied, posts, reactions, stop: () => abort.abort(),
    revoke: () => { allowed = false; }, reset: () => { sessionId = "session-b"; } };
}
const reaction = { ...source, messageId: "101", emoji: "1️⃣" };

test("adds only visible numbers in order on first, middle, last and revisited pages", async () => {
  const menu = fixture({ count: 18 });
  const choices = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣"];
  await menu.open(source, "think", undefined);
  for (const [index, numbers] of [
    [...choices, "🔟"], [...choices, "9️⃣", "🔟"], ["1️⃣", "2️⃣", "9️⃣"], [...choices, "9️⃣", "🔟"],
  ].entries()) {
    const messageId = String(101 + index);
    await setImmediate();
    assert.deepEqual(menu.reactions.splice(0), numbers.map(emoji => ["20", messageId, emoji]));
    for (const emoji of numbers) await menu.react({ ...reaction, messageId, emoji, userId: "99" });
    assert.equal(menu.posts.length, index + 1);
    assert.deepEqual(menu.applied, []);
    await menu.react({ ...reaction, messageId, emoji: ["🔟", "🔟", "9️⃣", "2️⃣"][index] });
  }
  assert.deepEqual(menu.applied, ["think 9"]);
});

test("a failed addition leaves manual selection available and later numbers are still attempted", async () => {
  const menu = fixture({ async addReaction(emoji) {
    if (emoji === "1️⃣") throw new Error("forbidden");
  } });
  await menu.open(source, "reasoning", undefined);
  await setImmediate();
  assert.deepEqual(menu.reactions, [["20", "101", "1️⃣"], ["20", "101", "2️⃣"]]);
  await menu.react({ ...reaction, emoji: "1⃣" });
  assert.deepEqual(menu.applied, ["reasoning off"]);
});

test("a pending addition allows immediate selection and stops after claim, expiry or shutdown", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  for (const mode of ["claim", "expire", "stop"]) {
    const pending = Promise.withResolvers<void>();
    const menu = fixture({ addReaction: () => pending.promise });
    await menu.open({ ...source, timeoutSeconds: 1 }, "verbose", undefined);
    assert.equal(menu.reactions.length, 1);
    if (mode === "claim") await menu.react({ ...reaction, emoji: "2️⃣" });
    if (mode === "expire") t.mock.timers.tick(1000);
    if (mode === "stop") menu.stop();
    pending.resolve();
    await setImmediate();
    assert.equal(menu.reactions.length, 1, mode);
    await menu.react(reaction);
    assert.deepEqual(menu.applied, mode === "claim" ? ["verbose on"] : [], mode);
  }
});

test("numbered model menu browses providers before it changes a model", async () => {
  const menu = fixture();
  assert.equal(await menu.open(source, "model", undefined), true);
  assert.match(menu.posts[0], /provider-a/);
  await menu.react({ ...reaction, userId: "31" });
  await menu.react({ ...reaction, guildId: "11" });
  assert.equal(menu.posts.length, 1);
  await Promise.all([menu.react(reaction), menu.react(reaction)]);
  assert.equal(menu.posts.length, 2);
  assert.match(menu.posts[1], /model-b/);
  assert.deepEqual(menu.applied, []);
  await menu.react({ ...reaction, messageId: "102", emoji: "2️⃣" });
  assert.deepEqual(menu.applied, ["model provider-a model-b"]);
});

test("applies each setting once; revoked, stopped and reset sessions do not apply", async () => {
  for (const command of ["think", "reasoning", "verbose"] as MenuCommand[]) {
    const menu = fixture();
    await menu.open(source, command, undefined);
    await menu.react(reaction);
    await menu.react(reaction);
    assert.deepEqual(menu.applied, [command + " off"]);
  }
  for (const mode of ["reset", "stop", "revoke"] as const) {
    const menu = fixture();
    await menu.open(source, "verbose", undefined);
    menu[mode]();
    await menu.react(reaction);
    assert.deepEqual(menu.applied, []);
  }
});

test("capacity is reserved before posting; over-capacity menus never appear", async () => {
  const menu = fixture();
  for (let i = 0; i < 255; i++) await menu.open(source, "verbose", undefined);
  await Promise.all([menu.open(source, "verbose", undefined), menu.open(source, "verbose", undefined)]);
  assert.equal(menu.posts.filter(post => post.startsWith("verbose")).length, 256);
  assert.equal(menu.posts.filter(post => post.startsWith("Too many")).length, 1);
  await setImmediate();
  assert.equal(menu.reactions.length, 256 * 2);
});

test("timeouts apply independently to each message, including a model submenu", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const menu = fixture();
  await menu.open({ ...source, timeoutSeconds: 2 }, "model", undefined);
  await menu.open({ ...source, timeoutSeconds: 5 }, "verbose", undefined);
  t.mock.timers.tick(1500);
  await menu.react(reaction);
  assert.equal(menu.posts.length, 3);
  t.mock.timers.tick(2000);
  await menu.react({ ...reaction, messageId: "103" });
  await menu.react({ ...reaction, messageId: "102" });
  assert.deepEqual(menu.applied, ["verbose off"]);
});

test("a failed post releases its reservation without seeding a phantom menu", async () => {
  let fail = false;
  const menu = fixture({ failSend: () => fail });
  for (let i = 0; i < 255; i++) await menu.open(source, "verbose", undefined);
  fail = true;
  await assert.rejects(menu.open(source, "verbose", undefined), /fixture send failed/);
  fail = false;
  assert.equal(await menu.open(source, "verbose", undefined), true);
  await setImmediate();
  assert.equal(menu.posts.length, 256);
  assert.match(menu.posts.at(-1)!, /^verbose/);
  assert.equal(menu.reactions.length, 512);
  await menu.react({ ...reaction, messageId: "356" });
  assert.deepEqual(menu.applied, ["verbose off"]);
});
