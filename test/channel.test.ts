import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { acceptsChannel, configurationError, createLogger, createQueue, dispatchInbound, inboundTrigger, normalizeTarget, resolveAccount, resolveChannelAccount } from "../src/channel.ts";
import type { FluxerMessage } from "../src/transport.ts";

const config = { channels: { fluxer: { enabled: true, origin: "https://fluxer.example", guildId: "11", channelId: "22", agentId: "example-agent" } } };
const account = resolveAccount(config, { FLUXER_BOT_TOKEN: "fixture.token" });
const message: FluxerMessage = {
  id: "101", guildId: "11", channelId: "22", senderId: "33", senderName: "Example", senderIsBot: false,
  text: "<@44> One", mentionedIds: ["44"],
};

test("only scoped human mentions or verified bot replies trigger", () => {
  assert.deepEqual(inboundTrigger(message, account, "44"), { body: "One", mention: true, reply: false, requireMention: true });
  assert.deepEqual(inboundTrigger({ ...message, text: "Two", mentionedIds: [], referenceId: "99", referencedAuthorId: "44" }, account, "44"),
    { body: "Two", mention: false, reply: true, requireMention: true });
  for (const patch of [
    { guildId: undefined }, { guildId: "99" }, { channelId: "99" }, { senderId: "44" },
    { senderIsBot: true }, { senderIsBot: undefined }, { mentionedIds: [] },
    { mentionedIds: [], referenceId: "99", referencedAuthorId: "77" },
    { mentionedIds: [], referencedAuthorId: "44" }, { text: "<@44>" },
  ]) assert.equal(inboundTrigger({ ...message, ...patch } as FluxerMessage, account, "44"), undefined);
});

test("configuration rejects unsafe origins, missing tokens and nonnumeric targets", () => {
  assert.equal(configurationError(account), undefined);
  for (const origin of ["http://fluxer.example", "https://u:p@fluxer.example", "https://fluxer.example/api",
    "https://fluxer.example?b", "https://fluxer.example/#a"]) {
    assert.match(configurationError({ ...account, origin })!, /^origin/);
  }
  assert.match(configurationError({ ...account, token: undefined })!, /^FLUXER_BOT_TOKEN/);
  assert.equal(normalizeTarget("fluxer:22"), "22");
  assert.equal(normalizeTarget("matrix:22"), undefined);
});

test("two near-simultaneous authors keep native identities and reply targets in order", async () => {
  const sent: unknown[][] = [];
  const contexts: any[] = [];
  const binding = { agentId: account.agentId, sessionKey: "agent:example-agent:fluxer:channel:22", matchedBy: "binding.peer" };
  let dispatchedSecond!: () => void;
  const second = new Promise<void>(resolve => dispatchedSecond = resolve);
  let typingCount = 0;
  const controller = new AbortController();
  const transport = { botId: "44", signal: controller.signal, downloadVoice: async () => undefined, typing: async () => { typingCount++; }, stop: async () => {},
    inGuild: async () => true, downloadImages: async () => [],
    send: async (...args: unknown[]) => { sent.push(args); return "999"; } };
  const ctx = {
    account, cfg: config,
    channelRuntime: {
      routing: { resolveAgentRoute: (input: any) => {
        assert.deepEqual(input.peer, { kind: "channel", id: "22" });
        assert.equal(input.guildId, "11");
        return binding;
      } },
      inbound: {
        buildContext: (facts: any) => (contexts.push(facts), facts),
        dispatch: async (params: any) => {
          assert.equal(params.route.sessionKey, binding.sessionKey);
          await setImmediate();
          await params.delivery.deliver({ text: "Reply for " + params.ctxPayload.sender.id });
          if (params.ctxPayload.messageId === "102") dispatchedSecond();
        },
      },
      text: { chunkText: (text: string) => [text] },
    },
  };
  const reports: string[] = [];
  const log = (_level: string, event: string) => { reports.push(event); };
  const queue = createQueue(transport.signal, msg => dispatchInbound(ctx, transport, msg, log), log);
  queue(message);
  queue(message);
  queue({ ...message, id: "102", senderId: "55", text: "Follow-up", mentionedIds: [], referenceId: "91", referencedAuthorId: "44" });
  await second;
  assert.deepEqual(sent, [["22", "Reply for 33", "101"], ["22", "Reply for 55", "102"]]);
  assert.deepEqual(contexts.map(f => f.sender.id), ["33", "55"]);
  assert.ok(contexts.every(f => f.access.commands.authorized === false));
  assert.equal(contexts[1].reply.replyToId, "91");
  assert.equal(typingCount, 2);
  assert.ok(!reports.includes("inbound_dispatch_failed"));
});

test("missing or mismatched bindings fail closed before context, typing or dispatch", async () => {
  for (const route of [{ agentId: "example-agent", matchedBy: "default" }, { agentId: "other", matchedBy: "binding.peer" }]) {
    const failures: string[] = [];
    const ctx = { account,
      channelRuntime: { routing: { resolveAgentRoute: () => route } } };
    await dispatchInbound(ctx, { botId: "44", signal: new AbortController().signal } as any, message, (_level, event) => failures.push(event));
    assert.deepEqual(failures, ["agent_binding_missing_or_mismatched"]);
  }
});

test("queue bounds work and drops pending deliveries on abort", async () => {
  const ctl = new AbortController();
  const ran: string[] = [];
  const events: string[] = [];
  let done!: () => void;
  const pending = new Promise<void>(resolve => done = resolve);
  const queue = createQueue(ctl.signal, async m => { ran.push(m.id); await pending; }, (_level, event) => events.push(event));
  for (let n = 200; n < 235; n++) queue({ ...message, id: String(n) });
  assert.deepEqual(events, ["inbound_queue_full", "inbound_queue_full"]);
  ctl.abort();
  done();
  await setImmediate();
  assert.deepEqual(ran, ["200"]);
});

test("success and failure logs are parseable, gated and omit secrets", () => {
  const lines: string[] = [];
  const capture = (line: string) => { lines.push(line); };
  const log = createLogger({ account, log: { info: capture, warn: capture, debug: capture } });
  log("debug", "test_hidden"); log("info", "gateway_ready"); log("warn", "transport_event_failed");
  const fields = lines.map(line => JSON.parse(line));
  assert.deepEqual(fields.map(e => [e.level, e.event]), [["info", "gateway_ready"], ["warn", "transport_event_failed"]]);
  assert.ok(fields.every(e => Number.isFinite(Date.parse(e.timestamp))));
  assert.ok(!lines.join("").includes("fixture.token"));
});

test("SDK account resolution uses the environment, not its positional account ID", () => {
  const prior = process.env.FLUXER_BOT_TOKEN;
  process.env.FLUXER_BOT_TOKEN = "fixture.token";
  try {
    assert.equal(configurationError(resolveChannelAccount(config, "default")), undefined);
  } finally {
    if (prior === undefined) delete process.env.FLUXER_BOT_TOKEN;
    else process.env.FLUXER_BOT_TOKEN = prior;
  }
});

test("community defaults accept humans in any channel without a mention", () => {
  const wide = { ...account, channelId: undefined, requireMention: false };
  const plain = { ...message, channelId: "100", text: "hello", mentionedIds: [] };
  assert.ok(inboundTrigger(plain, wide, "44"));
  assert.equal(inboundTrigger({ ...plain, guildId: "400" }, wide, "44"), undefined);
  const limited = { ...wide, channels: { "100": { requireMention: true } } };
  assert.equal(inboundTrigger(plain, limited, "44"), undefined);
  assert.equal(acceptsChannel(limited, "200"), false);
  assert.equal(acceptsChannel({ ...wide, channels: {} }, "100"), false);
});

test("bots require exact IDs and have an independent mention policy", () => {
  const bot = { ...message, senderIsBot: true, text: "hello", mentionedIds: [] };
  const wide = { ...account, channelId: undefined, requireMention: false };
  assert.equal(inboundTrigger(bot, wide, "44"), undefined);
  const admitted = { ...wide, botAllowFrom: ["33", "44"] };
  assert.equal(inboundTrigger(bot, admitted, "44"), undefined);
  assert.ok(inboundTrigger({ ...bot, mentionedIds: ["44"] }, admitted, "44"));
  assert.ok(inboundTrigger(bot, { ...admitted, botRequireMention: false }, "44"));
  assert.equal(inboundTrigger({ ...bot, senderId: "44" }, { ...admitted, botRequireMention: false }, "44"), undefined);
});

test("status options default off and reject invalid account settings", () => {
  assert.equal(account.statusCard, "off");
  assert.equal(account.statusCardRecap, false);
  assert.equal(account.statusCardMaxToolRows, 5);
  const withLimit = (limit: unknown) => resolveAccount({
    channels: { fluxer: { ...config.channels.fluxer, statusCardMaxToolRows: limit } },
  }, { FLUXER_BOT_TOKEN: "fixture-token" });
  for (const limit of [1, 8, 12]) {
    assert.equal(withLimit(limit).statusCardMaxToolRows, limit);
    assert.equal(configurationError(withLimit(limit)), undefined);
  }
  for (const limit of [null, "8", 0, 1.5, 13]) {
    assert.match(configurationError(withLimit(limit))!, /status card tool row limit/);
  }
  assert.equal(configurationError({ ...account, statusCard: "detailed" }), undefined);
  assert.match(configurationError({ ...account, statusCard: null })!, /status card/);
  assert.match(configurationError({ ...account, statusCard: "other" })!, /status card/);
  assert.match(configurationError({ ...account, statusCardRecap: "true" })!, /status card/);
});

test("inbound status writes stay bound to their own destination and never block ordinary replies on failure", async () => {
  const sent: string[][] = [];
  const edited: string[][] = [];
  const reports: string[] = [];
  const transport = {
    botId: "44", signal: new AbortController().signal, typing: async () => {},
    async send(target: string, text: string, reply: string) {
      sent.push([target, text, reply]);
      if (target === "23" && text.startsWith("OpenClaw")) throw new Error("fixture private info");
      return target === "22" ? "202" : "203";
    },
    async editText(...args: string[]) { edited.push(args); },
  } as any;
  const makeContext = (statusCard: string) => ({
    account: { ...account, statusCard, channelId: undefined }, cfg: config,
    channelRuntime: {
      routing: { resolveAgentRoute: ({ peer }: any) => ({
        agentId: account.agentId, matchedBy: "binding.peer", sessionKey: "fixture:" + peer.id,
      }) },
      inbound: {
        buildContext: (facts: any) => facts,
        dispatch: async ({ replyOptions, delivery, ctxPayload }: any) => {
          assert.equal(Boolean(replyOptions.onItemEvent), statusCard !== "off");
          if (replyOptions.onItemEvent) {
            assert.equal(replyOptions.progressRequiresReply, true);
            assert.equal(replyOptions.allowProgressCallbacksWhenSourceDeliverySuppressed, undefined);
            replyOptions.onPreparedAgentRunStart({ runId: ctxPayload.messageId, transcriptStart: null });
            replyOptions.onItemEvent({ kind: "tool", toolCallId: "reused", name: ctxPayload.messageId, phase: "start", status: "running" });
            await setImmediate();
            replyOptions.onAgentRunTerminalOutcome("completed");
          }
          await delivery.deliver({ text: "Reply " + ctxPayload.messageId });
        },
      },
      text: { chunkText: (text: string) => [text] },
    },
  });
  const run = (channelId: string, id: string, mode: string) =>
    dispatchInbound(makeContext(mode), transport, { ...message, channelId, id },
      (_level, event) => reports.push(event), undefined, undefined, name => ({ label: name }));
  await Promise.all([run("22", "101", "plain"), run("23", "102", "icons"), run("24", "103", "off")]);
  assert.deepEqual(sent.filter(e => e[1].startsWith("Reply")).sort(), [
    ["22", "Reply 101", "101"], ["23", "Reply 102", "102"], ["24", "Reply 103", "103"],
  ]);
  assert.deepEqual(sent.filter(e => e[1].startsWith("OpenClaw")).map(([target, , reply]) => [target, reply]).sort(), [
    ["22", "101"], ["23", "102"],
  ]);
  assert.equal(edited.length, 1);
  assert.deepEqual(edited[0].slice(0, 2), ["22", "202"]);
  assert.match(edited[0][2], /101/);
  assert.doesNotMatch(edited[0][2], /102/);
  assert.equal(reports.filter(e => e === "status_card_delivery_failed").length, 1);
  assert.ok(!reports.includes("reply_delivery_failed"));
});
