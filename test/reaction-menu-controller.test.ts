import test from "node:test";
import assert from "node:assert/strict";
import { createReactionMenuController, type MenuCommand } from "../src/reaction-menu-controller.ts";

const source = { channelId: "20", guildId: "10", userId: "30", messageId: "1" };
function fixture() {
  let sessionId = "session-a";
  let allowed = true;
  const abort = new AbortController();
  const posts: string[] = [];
  const applied: string[] = [];
  const controller = createReactionMenuController({
    signal: abort.signal,
    async resolve(_, stage) {
      if (!allowed) return;
      const values = stage.provider ? ["model-a", "model-b"] : stage.command === "model" ? ["provider-a"] : ["off", "on"];
      return {
        owner: { ...source, sessionKey: "route", sessionId },
        title: stage.provider ?? stage.command,
        choices: values.map(value => ({ value, label: value })),
      };
    },
    async send(_, text) { posts.push(text); return String(posts.length + 100); },
    async apply(_, stage, value) { applied.push([stage.command, stage.provider, value].filter(Boolean).join(" ")); },
  });
  return { ...controller, applied, posts, stop: () => abort.abort(),
    revoke: () => { allowed = false; }, reset: () => { sessionId = "session-b"; } };
}
const reaction = { ...source, messageId: "101", emoji: "1️⃣" };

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
