import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createInboundQueue, resolveAccount } from "../src/channel.ts";
import { channel } from "../src/identity.ts";
import { createQuestionReactions } from "../src/question-reactions.ts";
import { createReactionEngine } from "../src/reaction-engine.ts";
import type { FluxerMessage, Transport } from "../src/transport.ts";
import { nativeFixture } from "./fixtures/sdk-bindings.mjs";

let root: string | undefined;
try { root = fileURLToPath(new URL("../../", import.meta.resolve("openclaw/plugin-sdk/question-gateway-runtime"))); }
catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
}

test("Fluxer ask_user", { skip: !root && !process.env.OPENCLAW_SDK_ROOT, timeout: 30_000 }, async t => {
  assert.ok(root);
  const bind = await nativeFixture(root);
  const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const createAskUserTool = await bind("ask-user-tool", "createAskUserTool");
  const { questionGatewayRuntime: sdk } = await import("openclaw/plugin-sdk/question-gateway-runtime");
  const { plugin } = await import("../src/index.ts");
  assert.equal(plugin.agentPrompt.questionInputMode, "buttons");
  const sessionKey = "agent:fixture:" + channel + ":channel:lab-20";
  const cfg = {
    channels: { [channel]: { accounts: { lab: { enabled: true, token: "test", behavior: { requireMention: false }, origin: "https://example.invalid", agentId: "fixture",
      dm: { policy: "allowlist", allowFrom: ["40"] } } } } },
    messages: { ackReactionScope: "off" },
  };
  const msg: FluxerMessage = { id: "10", channelId: "20", guildId: "30", senderId: "40",
    senderIsBot: false, text: "Which color?", mentionedIds: [] };
  const event = { channelId: "20", messageId: "101", guildId: "30", userId: "40", emoji: "2️⃣" };
  const options = ["Red", "Green", "Blue"].map(label => ({ label, description: label + " paint" }));
  await t.test("a denied click can retry, a terminal question cannot", async t => {
    const signal = new AbortController().signal;
    const added: string[] = [];
    const transport = { signal, botId: "99", async setOwnReaction(_target: string, _id: string, emoji: string) {
      added.push(emoji);
    } };
    const engine = createReactionEngine(transport);
    const otherAccount = createReactionEngine(transport);
    const questions = createQuestionReactions(engine, version, () => true);
    const questionId = "ask_" + "b".repeat(32);
    const values: string[] = [];
    t.mock.method(sdk, "resolveOption", async (params: any) => {
      values.push(params.optionValue);
      return { status: values.length === 1 ? "denied" : "already-terminal" };
    });
    const buttons = ["A", "B", "C", "D"].map(label => ({
      label, action: { type: "question" as const, questionId, optionValue: label },
    }));
    await questions.deliver({
      channelData: { askUser: { questionId } },
      presentation: { blocks: [{ type: "text", text: "Which?" }, { type: "buttons", buttons }] },
    }, { cfg, message: msg, accountId: "lab", senderId: "40", sessionKey, signal, authorize: async () => true },
    async () => "101");
    await nextTurn();
    assert.deepEqual(added, ["1️⃣", "2️⃣", "3️⃣", "4️⃣"]);
    await otherAccount.react(event);
    await engine.react({ ...event, emoji: "4️⃣" });
    await engine.react(event);
    await engine.react(event);
    assert.deepEqual(values, ["D", "B"]);
  });
  await t.test("concurrent questions survive other chats opening and finishing", async t => {
    const controller = new AbortController();
    t.after(() => controller.abort());
    const { signal } = controller;
    const engine = createReactionEngine({ signal, botId: "99", async setOwnReaction() {} });
    const questions = createQuestionReactions(engine, version, () => true);
    const calls: string[] = [];
    t.mock.method(sdk, "registerChannelDelivery", () => {});
    t.mock.method(sdk, "resolveOption", async ({ questionId }: any) => {
      calls.push(questionId);
      return { status: "answered" };
    });
    const other = { ...msg, channelId: "21", id: "11" };
    const open = async (message: FluxerMessage, letter: string, id: string) => {
      const questionId = "ask_" + letter.repeat(32);
      const buttons = ["A", "B"].map(label => ({
        label, action: { type: "question" as const, questionId, optionValue: label },
      }));
      await questions.deliver({
        channelData: { askUser: { questionId } },
        presentation: { blocks: [{ type: "text", text: "Which?" }, { type: "buttons", buttons }] },
      }, { cfg, message, accountId: "lab", senderId: "40", sessionKey: sessionKey + id, signal,
        authorize: async () => true }, async () => id);
      return questionId;
    };
    const first = await open(msg, "a", "101");
    const second = await open(other, "b", "102");
    await nextTurn();
    assert.equal(questions.reply({ ...other, referenceId: "101" }, "1"), undefined);
    await questions.reply({ ...msg, referenceId: "101" }, "1");
    assert.deepEqual(calls, [first]);
    questions.close(msg);
    await engine.react({ ...event, channelId: "21", messageId: "102" });
    assert.deepEqual(calls, [first, second]);
  });
  for (const mode of ["click", "direct", "missing permissions", "multi-select", "expired"]) await t.test(mode, async t => {
    const direct = mode === "direct";
    const sessionKey = direct ? "agent:fixture:fluxer-for-openclaw:lab:direct:40" : "agent:fixture:fluxer-for-openclaw:channel:lab-20";
    let admitted = true;
    const message = direct ? { ...msg, scope: "direct" as const, guildId: undefined } : msg;
    const click = { ...event, guildId: message.guildId };
    const controller = new AbortController();
    t.after(() => controller.abort());
    const posts: string[] = [];
    const reactions: unknown[] = [];
    const calls: any[] = [];
    const waiting = Promise.withResolvers<any>();
    const sent = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<any>();
    const entry = { sessionId: "one", lifecycleRevision: "rev" };
    let request: any, finalize: () => void;
    const transport = {
      signal: controller.signal, botId: "99", async typing() {},
      async send(id: string, text: string) { assert.equal(id, "20"); posts.push(text); return String(99 + posts.length); },
      async setOwnReaction(...args: unknown[]) {
        reactions.push(args);
        if (mode === "missing permissions") throw new Error("Forbidden");
      },
    } as Transport;
    const engine = createReactionEngine(transport);
    const questions = createQuestionReactions(engine, version, () => !controller.signal.aborted);
    t.mock.method(sdk, "registerChannelDelivery", (delivery: any) => {
      assert.equal(delivery.questionId, request.id);
      finalize = delivery.finalize;
    });
    t.mock.method(sdk, "resolveOption", async (params: any) => {
      calls.push(params);
      assert.equal(params.questionId, request.id);
      assert.equal(await params.authorize(), true);
      const answers = { answers: { [request.questions[0].questionId]: [params.optionValue] } };
      waiting.resolve({ status: "answered", answers });
      return { status: "answered" };
    });
    const ctx = { cfg, account: resolveAccount(cfg), channelRuntime: {
      routing: { resolveAgentRoute: () => ({ sessionKey, agentId: "fixture", matchedBy: "binding.channel" }) },
      inbound: {
        ingress: { resolveStable: async () => ({ ingress: { admission: admitted ? "dispatch" : "denied" } }) },
        buildContext: () => ({ SessionKey: sessionKey }),
        async dispatch({ delivery }: any) {
          await delivery.deliver({ text: "1. Red\n2. Green\n3. Blue" }, { kind: "block" });
          const tool = createAskUserTool({
            sessionKey,
            async gatewayCall(method: string, _options: unknown, params: any) {
              if (method === "question.request") return request = params;
              if (method === "question.waitAnswer") return waiting.promise;
              if (method === "question.resolve") {
                assert.equal(params.id, request.id);
                waiting.resolve({ status: "answered", answers: params.answers });
                return {};
              }
              assert.fail(method);
            },
            questionPrompt: { async send(payload: unknown) {
              const result = await delivery.deliver(payload, { kind: "tool" });
              assert.equal(result.receipt.parts[0].platformMessageId, "101");
              sent.resolve();
            } },
          });
          const result = await tool.execute("color_" + mode, { questions: [{
            id: "color", header: "Color", question: "Which color?", options, multiSelect: mode === "multi-select",
          }] });
          finished.resolve(result.details);
        },
      },
    } };
    const enqueue = createInboundQueue(ctx, transport, (level, event) => {
      if (level === "error" || event === "question_answer_failed") {
        const error = new Error(event);
        sent.reject(error);
        finished.reject(error);
      }
    }, () => false, undefined, undefined, { questions, readConfig: () => cfg, readSession: async () => entry });
    enqueue(message);
    await sent.promise;
    await nextTurn();
    assert.equal(posts.length, 2);
    assert.match(posts[1], /Green paint/);
    const multi = mode === "multi-select";
    assert.deepEqual(reactions, multi ? [] : ["1️⃣", "2️⃣", "3️⃣"].map(emoji => ["20", "101", emoji, false]));
    for (const change of [{ userId: "41" }, { userId: "99" }, { guildId: "33" }, { channelId: "21" },
      { messageId: "100" }, { emoji: "4️⃣" }, { emoji: "2" }, { emoji: "👍" }]) {
      await engine.react({ ...click, ...change });
    }
    entry.lifecycleRevision = "new";
    await engine.react(click);
    entry.lifecycleRevision = "rev";
    if (direct) {
      admitted = false;
      await engine.react(click);
      admitted = true;
    }
    assert.equal(calls.length, 0);
    if (mode === "expired") {
      finalize!();
      await engine.react(event);
      waiting.resolve({ status: "expired" });
      assert.equal((await finished.promise).status, "no_answer");
      assert.equal(calls.length, 0);
      return;
    }
    if (mode === "click" || direct) {
      await Promise.all([engine.react({ ...click, emoji: "2⃣", guildId: undefined }), engine.react(click)]);
    } else {
      enqueue({ ...msg, id: "11", referenceId: "101", referencedAuthorId: "99", text: multi ? "1, 3" : "2" });
    }
    assert.deepEqual(await finished.promise, { status: "answered", answers: { answers: {
      color: multi ? ["Red", "Blue"] : ["Green"],
    } } });
    await engine.react(click);
    assert.equal(calls.length, multi ? 0 : 1);
    if (!multi) {
      if (/^2026\.(11\.|12\.([1-5]$|6-beta\.[12]$))/.test(version)) assert.equal(calls[0].senderId, "40");
      else assert.deepEqual(calls[0].caller, { channelId: channel, accountId: "lab", senderId: "40" });
    }
  });
});
