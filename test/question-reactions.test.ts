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
import { nativeWav } from "./fixtures/voice.ts";
import { normalizeVoiceAttachment } from "../src/inbound-voice.ts";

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
  for (const [line, expected] of [
    ["Expired", "⌛ Question expired."], ["Cancelled", "🚫 Question cancelled."],
    ["Answered: private answer", "✅ Question answered."], ["Unknown answer", "Question closed here."],
  ]) await t.test("only the exact terminal prompt changes: " + line, async t => {
    const signal = new AbortController().signal;
    const engine = createReactionEngine({ signal, botId: "99", async setOwnReaction() {} });
    const questions = createQuestionReactions(engine, () => version, () => true);
    let finalize!: (line: string) => void;
    const closed: string[] = [];
    const states: string[] = [];
    t.mock.method(sdk, "registerChannelDelivery", (p: any) => { finalize = p.finalize; });
    const questionId = "ask_" + "d".repeat(32);
    await questions.deliver({ text: "Which?", channelData: { askUser: { questionId } } },
      { cfg, message: msg, accountId: "lab", senderId: "40", sessionKey, signal, authorize: async () => true,
        onWaiting: () => { states.push("waiting"); return label => { states.push(label); return true; }; },
        onClosed: label => closed.push(label), onAnswered: () => assert.fail("not a local receipt") },
      async () => "101");
    assert.deepEqual(states, ["waiting"]);
    finalize(line);
    finalize("Cancelled");
    assert.deepEqual(states, ["waiting", expected]);
    assert.deepEqual(closed, [expected]);
    assert.equal(questions.reply({ ...msg, referenceId: "101" }, "1"), undefined);
  });

  for (const order of ["finalizer first", "receipt first", "cancelled"]) await t.test("one outcome: " + order, async t => {
    const signal = new AbortController().signal;
    const engine = createReactionEngine({ signal, botId: "99", async setOwnReaction() {} });
    const questions = createQuestionReactions(engine, () => version, () => true);
    let finalize!: (line: string) => void;
    const updates: string[] = [];
    const resolve = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    t.mock.method(sdk, "registerChannelDelivery", (p: any) => { finalize = p.finalize; });
    t.mock.method(sdk, "resolveOption", async () => {
      started.resolve();
      await resolve.promise;
      return { status: order === "cancelled" ? "already-terminal" : "answered" };
    });
    const questionId = "ask_" + "f".repeat(32);
    const buttons = ["A", "B"].map(label => ({
      label, action: { type: "question" as const, questionId, optionValue: label },
    }));
    await questions.deliver({
      channelData: { askUser: { questionId } },
      presentation: { blocks: [{ type: "text", text: "Which?" }, { type: "buttons", buttons }] },
    }, { cfg, message: msg, accountId: "lab", senderId: "40", sessionKey, signal, authorize: async () => true,
      onWaiting: () => label => { updates.push(label); return true; },
      onClosed: label => updates.push("edit: " + label),
      onAnswered: onCard => updates.push("cleanup: " + onCard),
    }, async () => "101");
    const tap = engine.react(event);
    await started.promise;
    if (order === "finalizer first") finalize("Answered: private answer");
    assert.deepEqual(updates, []);
    if (order === "cancelled") finalize("Cancelled");
    resolve.resolve();
    await tap;
    finalize("Answered: private answer");
    await engine.react(event);
    assert.deepEqual(updates, order === "cancelled"
      ? ["🚫 Question cancelled.", "edit: 🚫 Question cancelled."] : ["✅ Answer received", "cleanup: true"]);
  });

  await t.test("a denied click can retry, a terminal question cannot", async t => {
    const signal = new AbortController().signal;
    const added: string[] = [];
    const transport = { signal, botId: "99", async setOwnReaction(_target: string, _id: string, emoji: string) {
      added.push(emoji);
    } };
    const engine = createReactionEngine(transport);
    const otherAccount = createReactionEngine(transport);
    const questions = createQuestionReactions(engine, () => version, () => true);
    const questionId = "ask_" + "b".repeat(32);
    const values: string[] = [];
    let cleanups = 0;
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
    }, { cfg, message: msg, accountId: "lab", senderId: "40", sessionKey, signal, authorize: async () => true,
      onAnswered: () => { cleanups++; } },
    async () => "101");
    await nextTurn();
    assert.deepEqual(added, ["1️⃣", "2️⃣", "3️⃣", "4️⃣"]);
    await otherAccount.react(event);
    await engine.react({ ...event, emoji: "4️⃣" });
    await engine.react(event);
    await engine.react(event);
    assert.deepEqual(values, ["D", "B"]);
    assert.equal(cleanups, 0);
  });
  await t.test("a senderless route requires the native participant contract", async t => {
    const signal = new AbortController().signal;
    const engine = createReactionEngine({ signal, botId: "99", async setOwnReaction() {} });
    let host = "";
    const questions = createQuestionReactions(engine, () => host, () => true);
    const questionId = "ask_" + "e".repeat(32);
    const buttons = ["Left", "Right"].map(label => ({
      label, action: { type: "question" as const, questionId, optionValue: label },
    }));
    const payload = {
      text: "Which?", presentationTextMode: "fallback" as const, channelData: { askUser: { questionId } },
      presentation: { blocks: [{ type: "text" as const, text: "Which?" }, { type: "buttons" as const, buttons }] },
    };
    t.mock.method(sdk, "registerChannelDelivery", () => {});
    for (host of ["", "2026.11.33", "2026.12.5", "2026.12.6-beta.2"]) {
      assert.equal(await questions.prepareRoute(payload, "20", sessionKey, undefined), undefined);
    }
    host = "2026.12.6-beta.3";
    const routed = await questions.prepareRoute(payload, "20", sessionKey, undefined);
    assert.ok(routed);
    assert.equal(await questions.claimRoute(routed, "21", sessionKey), undefined);
    const source = await questions.claimRoute(routed, "20", sessionKey);
    assert.ok(source);
    assert.equal(source.senderId, undefined);
    assert.equal(await questions.claimRoute(routed, "20", sessionKey), undefined);
  });
  await t.test("concurrent questions survive other chats opening and finishing", async t => {
    const controller = new AbortController();
    t.after(() => controller.abort());
    const { signal } = controller;
    const engine = createReactionEngine({ signal, botId: "99", async setOwnReaction() {} });
    const questions = createQuestionReactions(engine, () => version, () => true);
    const calls: string[] = [];
    const cleaned: string[] = [];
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
        authorize: async () => true, onAnswered: () => { cleaned.push(id); } }, async () => id);
      return questionId;
    };
    const first = await open(msg, "a", "101");
    const second = await open(other, "b", "102");
    await nextTurn();
    assert.equal(questions.reply({ ...other, referenceId: "101" }, "1"), undefined);
    await questions.reply({ ...msg, referenceId: "101" }, "1");
    assert.deepEqual(calls, [first]);
    assert.deepEqual(cleaned, ["101"]);
    questions.close(msg);
    await engine.react({ ...event, channelId: "21", messageId: "102" });
    assert.deepEqual(calls, [first, second]);
    assert.deepEqual(cleaned, ["101", "102"]);
    await open(msg, "c", "103");
    controller.abort();
    await engine.react({ ...event, messageId: "103" });
    assert.deepEqual(cleaned, ["101", "102"]);
  });
  await t.test("standalone text needs one current custom-input prompt; never retarget a captured answer", async t => {
    const controller = new AbortController();
    t.after(() => controller.abort());
    const { signal } = controller;
    const engine = createReactionEngine({ signal, botId: "99", async setOwnReaction() {} });
    const questions = createQuestionReactions(engine, () => version, () => true);
    const calls: string[][] = [];
    const cleaned: string[] = [];
    const finalizers = new Map<string, () => void>();
    t.mock.method(sdk, "registerChannelDelivery", (p: any) => finalizers.set(p.questionId, p.finalize));
    t.mock.method(sdk, "resolveOption", async (p: any) => {
      assert.ok(await p.authorize());
      calls.push([p.questionId, p.optionValue]);
      return { status: "answered" };
    });
    const open = async (id: string, letter: string, custom = true) => {
      const questionId = "ask_" + letter.repeat(32);
      const buttons = ["A", "B"].map(label => ({
        label, action: { type: "question" as const, questionId, optionValue: label },
      }));
      await questions.deliver({
        channelData: { askUser: { questionId } },
        presentation: { blocks: [{ type: "text", text: "Which?" }, { type: "buttons", buttons: [
          ...buttons, ...(custom ? [{ label: "Other", action: { type: "question" as const, questionId, intent: "custom-input" as const } }] : []),
        ] }] },
      }, { cfg, message: { ...msg }, accountId: "lab", senderId: "40", sessionKey, signal,
        authorize: async () => true, onAnswered: () => { cleaned.push(id); } }, async () => id);
      return questionId;
    };
    const first = await open("101", "a");
    const stale = questions.standalone(msg)!;
    assert.ok(stale);
    for (const change of [{ senderId: "41" }, { channelId: "21" }, { guildId: "31" }, { scope: "direct" as const }]) {
      assert.equal(questions.standalone({ ...msg, ...change }), undefined);
    }
    await stale("wrong session", sessionKey + "-other");
    const second = await open("102", "b");
    assert.equal(questions.standalone(msg), undefined);
    await questions.reply({ ...msg, referenceId: "102" }, "2");
    assert.deepEqual(calls, [[second, "B"]]);
    finalizers.get(first)!();
    const third = await open("103", "c");
    await stale("too late", sessionKey);
    const answer = questions.standalone(msg)!;
    await Promise.all([answer("Pause for now", sessionKey), engine.react({ ...event, messageId: "103" })]);
    assert.deepEqual(calls, [[second, "B"], [third, "Pause for now"]]);
    assert.deepEqual(cleaned, ["102", "103"]);
    const fixed = await open("104", "d", false);
    assert.equal(questions.standalone(msg), undefined);
    finalizers.get(fixed)!();
    await open("105", "e");
    const cancelled = questions.standalone(msg)!;
    controller.abort();
    await cancelled("too late", sessionKey);
    assert.equal(calls.length, 2);
    assert.deepEqual(cleaned, ["102", "103"]);
  });

  await t.test("ordinary ingress keeps commands, other people and unrelated replies out of standalone answers", async t => {
    const controller = new AbortController();
    t.after(() => controller.abort());
    const posts: string[] = [];
    const transport = {
      signal: controller.signal, botId: "99", async typing() {}, async setOwnReaction() {},
      async send(_: string, text: string) { posts.push(text); return "901"; },
    } as Transport;
    const questions = createQuestionReactions(createReactionEngine(transport), () => version, () => true);
    const questionId = "ask_" + "f".repeat(32);
    t.mock.method(sdk, "registerChannelDelivery", () => {});
    const calls: string[] = [];
    t.mock.method(sdk, "resolveOption", async (params: any) => {
      calls.push(params.optionValue);
      return { status: "answered" };
    });
    const buttons = options.map(({ label }) => ({ label, action: { type: "question" as const, questionId, optionValue: label } }));
    await questions.deliver({
      channelData: { askUser: { questionId } },
      presentation: { blocks: [{ type: "text", text: "Which?" }, { type: "buttons", buttons: [
        ...buttons, { label: "Other", action: { type: "question", questionId, intent: "custom-input" } },
      ] }] },
    }, { cfg, message: msg, accountId: "lab", senderId: "40", sessionKey, signal: controller.signal,
      authorize: async () => true }, async () => "801");
    const received: string[] = [];
    const ctx = { cfg, account: resolveAccount(cfg, {}, "lab"), channelRuntime: {
      routing: { resolveAgentRoute: () => ({ sessionKey, agentId: "fixture", matchedBy: "binding.channel" }) },
      inbound: {
        buildContext: (input: any) => ({ SessionKey: sessionKey, body: input.message.rawBody }),
        async dispatch({ ctxPayload }: any) { received.push(ctxPayload.body); },
      },
    } };
    const enqueue = createInboundQueue(ctx, transport, () => {}, () => false, undefined, undefined,
      { questions, readConfig: () => cfg });
    const unrelated = [
      { text: "/followup later" }, { text: "!other" }, { text: "someone else", senderId: "42" },
      { text: "quoted", referenceId: "700", referencedAuthorId: "99" },
      { text: "<@42> hello", mentionedIds: ["42"] },
    ];
    unrelated.forEach((change, i) => enqueue({ ...msg, ...change, id: String(20 + i) }));
    enqueue({ ...msg, id: "30", text: "bot", senderIsBot: true });
    await nextTurn();
    assert.deepEqual(received, unrelated.map(item => item.text));
    assert.deepEqual(calls, []);
    assert.deepEqual(posts, []);
    enqueue({ ...msg, id: "31", text: "<@99> What now?", mentionedIds: ["99"] });
    await nextTurn();
    assert.deepEqual(calls, ["What now?"]);
  });

  const legacy = /^2026\.(11\.|12\.([1-5]$|6-beta\.[12]$))/.test(version);
  const modes = ["standalone", "direct standalone", "click", "direct", "direct text", "missing permissions", "multi-select", "split", "expired"];
  if (!legacy) modes.push("participant click", "participant reply", "participant after voice note");
  for (const direct of [false, true]) {
    const cases = ["reload", "reset", "reroute", "denied", "terminal", "uncertain"];
    if (!direct && !legacy) cases.push("denied tap", "accepted tap");
    for (const scenario of cases) await t.test(`standalone ingress: ${direct ? "DM" : "channel"} ${scenario}`, async t => {
      const controller = new AbortController();
      const done = Promise.withResolvers<void>();
      const sent = Promise.withResolvers<void>();
      const tapping = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      t.after(() => { release.resolve(); done.resolve(); controller.abort(); });
      const transport = {
        signal: controller.signal, botId: "99", async typing() {}, async setOwnReaction() {},
        async isHumanReviewer() { return true; }, async send() { return "101"; }, async deleteMessage() {},
      } as Transport;
      const engine = createReactionEngine(transport);
      const questions = createQuestionReactions(engine, () => version, () => true);
      const questionId = "ask_" + "f".repeat(32);
      const calls: string[] = [], received: string[] = [], warnings: string[] = [];
      const message: FluxerMessage = direct ? { ...msg, scope: "direct", guildId: undefined } : msg;
      let key = direct ? "agent:fixture:fluxer-for-openclaw:lab:direct:40" : sessionKey;
      let config = cfg, revision = "one";
      t.mock.method(sdk, "registerChannelDelivery", () => {});
      t.mock.method(sdk, "resolveOption", async (params: any) => {
        assert.equal(params.questionId, questionId);
        calls.push(params.optionValue);
        if (params.caller?.senderId === "42") {
          tapping.resolve();
          await release.promise;
          return { status: scenario === "denied tap" ? "denied" : "answered" };
        }
        if (scenario === "uncertain") throw new Error("receipt unavailable");
        if (scenario === "terminal") return { status: "already-terminal" };
        return { status: scenario === "denied" ? "denied" : "answered" };
      });
      const ctx = { cfg, account: resolveAccount(cfg, {}, "lab"), channelRuntime: {
        routing: { resolveAgentRoute: () => ({ sessionKey: key,
          agentId: config.channels[channel].accounts.lab.agentId, matchedBy: "binding.channel" }) },
        inbound: {
          ingress: { resolveStable: async () => ({ ingress: { admission: "dispatch" } }) },
          buildContext: (input: any) => ({ SessionKey: key, body: input.message.rawBody }),
          async dispatch({ delivery, replyOptions, ctxPayload }: any) {
            await replyOptions.turnAdoptionLifecycle.onAdopted();
            if (ctxPayload.body !== msg.text) { received.push(ctxPayload.body); return; }
            await delivery.deliver({
              channelData: { askUser: { questionId } },
              presentation: { blocks: [{ type: "text", text: "Which?" }, { type: "buttons", buttons: [
                ...options.map(({ label }) => ({ label, action: { type: "question", questionId, optionValue: label } })),
                { label: "Other", action: { type: "question", questionId, intent: "custom-input" } },
              ] }] },
            }, { kind: "tool" });
            sent.resolve();
            await done.promise;
          },
        },
      } };
      const enqueue = createInboundQueue(ctx, transport, (_, event) => { warnings.push(event); }, () => false,
        undefined, undefined, { questions, readConfig: () => config,
          readSession: async () => ({ sessionId: "one", lifecycleRevision: revision }) });
      enqueue(message);
      await sent.promise;
      assert.ok(questions.standalone(message));
      if (scenario === "reload") config = { ...cfg };
      if (scenario === "reset") revision = "two";
      if (scenario === "reroute") {
        config = structuredClone(cfg);
        config.channels[channel].accounts.lab.agentId = "other";
        key = key.replace("agent:fixture:", "agent:other:");
      }
      const tap = scenario.endsWith(" tap") ? engine.react({ ...event, userId: "42" }) : undefined;
      if (tap) await tapping.promise;
      const answer = { ...message, id: "11", text: "What now?" };
      enqueue(answer);
      enqueue(answer);
      await nextTurn();
      if (tap) {
        assert.deepEqual(calls, ["Green"]);
        assert.deepEqual(received, []);
        release.resolve();
        await tap;
        await nextTurn();
        assert.deepEqual(calls, scenario === "denied tap" ? ["Green", answer.text] : ["Green"]);
        assert.deepEqual(received, []);
      } else if (scenario === "terminal" || scenario === "uncertain") {
        assert.deepEqual(calls, [answer.text]);
        assert.deepEqual(received, []);
        assert.equal(warnings.includes("question_answer_failed"), scenario === "uncertain");
      } else {
        enqueue({ ...message, id: "12", text: "Next request" });
        await nextTurn();
        assert.deepEqual(received, [answer.text, "Next request"]);
        assert.deepEqual(calls, scenario === "denied" ? received : []);
      }
      done.resolve();
      await nextTurn();
    });
  }
  for (const mode of modes) await t.test(mode, async t => {
    const free = mode === "standalone" ? "What would that change?" : mode === "direct standalone" ? "Wait, let’s discuss the budget first." : undefined;
    let dispatches = 0;
    const participant = mode.startsWith("participant");
    const direct = mode.startsWith("direct");
    const split = mode === "split";
    const sessionKey = direct ? "agent:fixture:fluxer-for-openclaw:lab:direct:40" : "agent:fixture:fluxer-for-openclaw:channel:lab-20";
    let admitted = true;
    const message: FluxerMessage = direct ? { ...msg, scope: "direct", guildId: undefined } : { ...msg };
    const voiceNote = mode === "participant after voice note";
    if (voiceNote) {
      const origin = "https://example.invalid";
      const attachment = normalizeVoiceAttachment({
        id: "55", url: origin + "/media/attachments/20/55/voice.wav", filename: "voice.wav",
        content_type: "audio/wav", size: nativeWav().length,
      }, { mediaOrigins: [origin], apiBases: [origin + "/api"], api: origin + "/api/v1" },
      { channelId: "20", messageId: "10" });
      assert.ok(attachment);
      message.text = "";
      message.voiceMessage = { attachment };
    }
    const click = { ...event, guildId: message.guildId, messageId: split ? "102" : "101" };
    const controller = new AbortController();
    t.after(() => controller.abort());
    const posts: string[] = [];
    const references: (string | undefined)[] = [];
    const removed: string[] = [];
    const warnings: string[] = [];
    const reactions: unknown[] = [];
    const calls: any[] = [];
    const waiting = Promise.withResolvers<any>();
    const sent = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<any>();
    const entry = { sessionId: "one", lifecycleRevision: "rev" };
    let request: any, finalize: () => void;
    const transport = {
      signal: controller.signal, botId: "99", async typing() {},
      async downloadVoice() { return { format: "wav", bytes: nativeWav() }; },
      async isHumanReviewer(room: string, guild: string | undefined, user: string) {
        return room === "20" && guild === "30" && user === "42";
      },
      async send(id: string, text: string, replyToId?: string) {
        assert.equal(id, "20");
        posts.push(text);
        references.push(replyToId);
        return String(99 + posts.length);
      },
      async deleteMessage(target: string, id: string) {
        removed.push(target + ":" + id);
        if (split && id === "101") throw new Error("Forbidden");
      },
      async setOwnReaction(...args: unknown[]) {
        reactions.push(args);
        if (mode === "missing permissions") throw new Error("Forbidden");
      },
    } as Transport;
    const engine = createReactionEngine(transport);
    const questions = createQuestionReactions(engine, () => version, () => !controller.signal.aborted);
    t.mock.method(sdk, "registerChannelDelivery", (delivery: any) => {
      assert.equal(delivery.questionId, request.id);
      finalize = delivery.finalize;
    });
    t.mock.method(sdk, "resolveOption", async (params: any) => {
      calls.push(params);
      assert.equal(params.questionId, request.id);
      assert.equal(await params.authorize(), true);
      if (participant && calls.length === 1) return { status: "denied" };
      const answers = { answers: { [request.questions[0].questionId]: [params.optionValue] } };
      if (split) finalize(); // SDK finalization can race the resolution receipt.
      waiting.resolve({ status: "answered", answers });
      return { status: "answered" };
    });
    const qualified = mode === "participant reply";
    const settings = cfg.channels[channel];
    const config = qualified ? { ...cfg, channels: { [channel]: { accounts: {
      ...settings.accounts, other: { ...settings.accounts.lab, origin: "https://other.invalid" },
    } } } } : cfg;
    const participantId = qualified ? "lab:42" : "42";
    const ctx = { cfg: config, account: resolveAccount(config, {}, "lab"), channelRuntime: {
      routing: { resolveAgentRoute: () => ({ sessionKey, agentId: "fixture", matchedBy: "binding.channel" }) },
      inbound: {
        ingress: { resolveStable: async () => ({ ingress: { admission: admitted ? "dispatch" : "denied" } }) },
        buildContext: () => ({ SessionKey: sessionKey }),
        async dispatch({ delivery }: any) {
          if (++dispatches > 1) {
            finished.reject(new Error("a question answer started another turn"));
            return;
          }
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
              const prompt = split ? { ...payload as object, presentationTextMode: "fallback",
                text: "x".repeat(4000) + " Green paint" } : payload;
              const result = await delivery.deliver(prompt, { kind: "tool" });
              const ids = split ? ["101", "102"] : ["101"];
              assert.deepEqual(result.messageIds, ids);
              assert.deepEqual(result.receipt.parts.map((p: any) => [p.platformMessageId, p.kind, p.index, p.replyToId, p.threadId]),
                ids.map((id, i) => [id, "text", i, references[i + 1], undefined]));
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
      if (event === "question_cleanup_failed") warnings.push(event);
      if (level === "error" || event === "question_answer_failed") {
        const error = new Error(event);
        sent.reject(error);
        finished.reject(error);
      }
    }, () => false, undefined, undefined, { questions, readConfig: () => config, readSession: async () => entry },
    voiceNote ? async () => ({ text: "Which color?" }) : undefined);
    enqueue(message);
    await sent.promise;
    await nextTurn();
    assert.equal(posts.length, split ? 3 : 2);
    assert.match(posts.at(-1)!, /Green paint/);
    const multi = mode === "multi-select";
    assert.deepEqual(reactions, multi ? [] : ["1️⃣", "2️⃣", "3️⃣"].map(emoji => ["20", click.messageId, emoji, false]));
    for (const change of [{ userId: "41" }, { userId: "99" }, { guildId: "33" }, { channelId: "21" },
      { messageId: "100" }, { emoji: "4️⃣" }, { emoji: "2" }, { emoji: "👍" }]) {
      await engine.react({ ...click, ...change });
    }
    const other = { ...message, id: "12", senderId: "42", referenceId: "101", referencedAuthorId: "99" };
    assert.equal(questions.reply(other, "Green"), undefined);
    if (direct || legacy || multi) {
      assert.equal(questions.reply(other, "2"), undefined);
      await engine.react({ ...click, userId: "42" });
    }
    if (free) {
      assert.match(posts.at(-1)!, /below or type your answer here/);
      assert.doesNotMatch(posts.at(-1)!, /Other: reply|Reply with the number/);
    }
    entry.lifecycleRevision = "new";
    if (free) {
      await questions.standalone(message)!("stale", sessionKey);
      assert.deepEqual(calls, []);
    }
    await engine.react({ ...click, userId: "42" });
    await engine.react(click);
    entry.lifecycleRevision = "rev";
    if (direct) {
      admitted = false;
      await engine.react(click);
      admitted = true;
    }
    assert.equal(calls.length, 0);
    assert.deepEqual(removed, []);
    if (mode === "expired") {
      finalize!();
      await engine.react(event);
      waiting.resolve({ status: "expired" });
      assert.equal((await finished.promise).status, "no_answer");
      assert.equal(calls.length, 0);
      assert.deepEqual(removed, []);
      return;
    }
    if (free) {
      enqueue({ ...message, id: "11", text: free });
    } else if (participant) {
      await engine.react({ ...click, userId: "42", emoji: "1️⃣" });
      assert.equal(calls.length, 1);
      assert.equal(calls[0].version, 2);
      assert.deepEqual(calls[0].caller, { channelId: channel, accountId: "lab", senderId: participantId });
      assert.deepEqual(removed, []);
      if (mode === "participant click" || voiceNote) await engine.react({ ...click, userId: "42" });
      else enqueue({ ...other, text: "2" });
    } else if (mode === "click" || mode === "direct" || split) {
      await Promise.all([engine.react({ ...click, emoji: "2⃣", guildId: undefined }), engine.react(click)]);
    } else {
      enqueue({ ...message, id: "11", referenceId: "101", referencedAuthorId: "99", text: multi ? "1, 3" : direct ? "Green" : "2" });
    }
    assert.deepEqual(await finished.promise, { status: "answered", answers: { answers: {
      color: multi ? ["Red", "Blue"] : [free ?? "Green"],
    } } });
    await engine.react(click);
    finalize!();
    await nextTurn();
    assert.deepEqual(removed, split ? ["20:101", "20:102"] : ["20:101"]);
    assert.deepEqual(warnings, split ? ["question_cleanup_failed"] : []);
    if (free) {
      assert.equal(calls[0].optionValue, free);
      assert.equal(calls[0].questionId, request.id);
      enqueue({ ...message, id: "11", text: free });
      await nextTurn();
      assert.equal(dispatches, 1);
    }
    const textAnswer = multi || mode === "direct text";
    assert.equal(calls.length, textAnswer ? 0 : participant ? 2 : 1);
    if (!textAnswer) {
      if (legacy) assert.equal(calls[0].senderId, "40");
      else assert.deepEqual(calls.at(-1).caller, { channelId: channel, accountId: "lab", senderId: participant ? participantId : "40" });
    }
  });
});
