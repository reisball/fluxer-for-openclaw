import "./offline-routing.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { storeAttachments } from "../src/inbound-attachments.ts";
import { registerHooks } from "node:module";
import { setImmediate } from "node:timers/promises";
import { acceptsChannel, configurationError, createInboundQueue, createLogger, createQueue, dispatchInbound, inboundTrigger, listAccountIds, normalizeTarget, resolveAccount, resolveChannelAccount } from "../src/channel.ts";
import { SendRejectedError, type FluxerMessage } from "../src/transport.ts";
import { channel } from "../src/identity.ts";
import { transferClock } from "./fixtures/transfer-clock.ts";
import { nativeWav } from "./fixtures/voice.ts";

const lab = {
  enabled: true, origin: "https://fluxer.example", token: "fixture.token", agentId: "example-agent",
  access: { communityIds: ["11"], channelIds: ["22"] },
};
function labConfig(settings: object) {
  return { channels: { [channel]: { accounts: { lab: { ...lab, ...settings } } } } };
}
const config = labConfig({});
const account = resolveAccount(config);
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
  assert.match(configurationError({ ...account, token: undefined })!, /resolved bot token/);
  assert.equal(normalizeTarget("22"), "22");
  assert.equal(normalizeTarget("fluxer-for-openclaw:22"), "22");
  assert.equal(normalizeTarget("fluxer:22"), undefined);
  assert.equal(normalizeTarget("fluxer-for-openclaw:fluxer-for-openclaw:22"), undefined);
  assert.equal(normalizeTarget("matrix:22"), undefined);
});

test("outbound recipient grants accept exact user IDs only and are account-local", () => {
  const root = { accounts: { alpha: { ...lab, dm: { outboundRecipients: ["22"] } }, lab } };
  const cfg = { channels: { [channel]: root } };
  assert.deepEqual(resolveAccount(cfg, {}, "alpha").outboundDmRecipients, ["22"]);
  assert.deepEqual(resolveAccount(cfg, {}, "lab").outboundDmRecipients, []);
  for (const bad of [null, "*", ["*"], ["user:22"], ["name"], [22]]) {
    assert.match(configurationError({ ...account, outboundDmRecipients: bad as string[] })!, /dm\.outboundRecipients/);
  }
  for (const target of ["user:22", channel + ":user:22"]) assert.equal(normalizeTarget(target), "user:22");
  for (const target of ["user:022", "user:*", "user:Alice", "user:", "user:user:22"]) assert.equal(normalizeTarget(target), undefined);
});

test("optional community, channel and sender filters are independent and combine by intersection", () => {
  const plain = { ...message, text: "Hello", mentionedIds: [] };
  const withoutFilters = { ...account, guildIds: undefined, channelIds: undefined, requireMention: false };
  const allows = (filters: Partial<typeof account>, fields: Partial<FluxerMessage> = {}) =>
    !!inboundTrigger({ ...plain, ...fields }, { ...withoutFilters, ...filters }, "44");

  assert.equal(configurationError(withoutFilters), undefined);
  assert.ok(allows({}));
  assert.ok(allows({}, { guildId: "12", channelId: "23", senderId: "34" }));
  for (const guildId of [undefined, "", "0", "011", "not-a-community"]) {
    assert.equal(allows({}, { guildId }), false, String(guildId));
  }
  assert.ok(allows({ guildIds: ["11"] }, { channelId: "23" }));
  assert.equal(allows({ guildIds: ["12"] }), false);
  assert.ok(allows({ channelIds: ["22"] }, { guildId: "12" }));
  assert.equal(allows({ channelIds: ["2"] }), false);

  const guildIds = ["11", "12"], channelIds = ["22", "23"];
  const channelAllowFrom = { "22": ["33", "34"], "23": [] };
  assert.ok(allows({ guildIds }, { guildId: "12" }));
  assert.equal(allows({ guildIds }, { guildId: "1" }), false);
  assert.equal(allows({ guildIds, channelIds: ["23"] }), false);
  assert.equal(allows({ guildIds: ["12"], channelIds }), false);
  assert.ok(allows({ guildIds, channelIds }));
  assert.ok(allows({ channelIds }));
  assert.ok(allows({ channelIds }, { channelId: "23" }));
  assert.ok(allows({ channelIds }, { channelId: "23", mentionedIds: ["44"] }));
  assert.equal(allows({ channelIds }, { channelId: "24" }), false);
  assert.ok(allows({ channelAllowFrom }));
  assert.ok(allows({ channelAllowFrom }, { senderId: "34" }));
  assert.equal(allows({ channelAllowFrom }, { senderId: "3" }), false);
  assert.ok(allows({ channelAllowFrom }, { channelId: "24", senderId: "3" }));
  assert.equal(allows({ channelAllowFrom }, { channelId: "23" }), false);
  assert.equal(allows({ channelAllowFrom }, { senderIsBot: true }), false);
  assert.ok(allows({ channelAllowFrom, botAllowFrom: ["33"] }, { senderIsBot: true, mentionedIds: ["44"] }));
  assert.equal(allows({ channelAllowFrom, botAllowFrom: ["35"] }, { senderId: "35", senderIsBot: true, mentionedIds: ["44"] }), false);

  const all = { guildIds, channelIds, channelAllowFrom };
  assert.ok(allows(all, { guildId: "12", senderId: "34" }));
  assert.equal(allows(all, { guildId: "13" }), false);
  assert.equal(allows(all, { channelId: "24" }), false);
  assert.equal(allows(all, { senderId: "35" }), false);
  assert.equal(allows({ guildIds: [] }), false);
  assert.equal(allows({ channelIds: [] }), false);
});

test("per-channel sender lists are exact and compose with an explicit channel allowlist", () => {
  const parentChannelId = "22";
  const separateChannelId = "23"; // A thread's own ID is separate from the parent's.
  const scope = {
    ...account,
    channelIds: undefined,
    requireMention: false,
    channelAllowFrom: { [parentChannelId]: ["33"] },
  };
  const allowed = { ...message, text: "Hello", mentionedIds: [] };
  const excluded = { ...allowed, senderId: "34" };
  assert.ok(inboundTrigger(allowed, scope, "44"));
  assert.equal(inboundTrigger(excluded, scope, "44"), undefined);
  assert.ok(inboundTrigger({ ...allowed, channelId: separateChannelId }, scope, "44"));
  assert.equal(inboundTrigger({ ...allowed, channelId: separateChannelId },
    { ...scope, channelIds: [parentChannelId] }, "44"), undefined);
  assert.equal(inboundTrigger({ ...excluded, channelId: separateChannelId },
    { ...scope, channelIds: [parentChannelId, separateChannelId],
      channelAllowFrom: { ...scope.channelAllowFrom, [separateChannelId]: ["33"] } }, "44"), undefined);
});

test("routing filters validate exact ID strings and never relax the default mention gate", () => {
  const resolved = (access: object) => resolveAccount(labConfig({ access }));
  for (const access of [{}, { channelIds: ["22"] }, { communityIds: ["11", "12"], channelAllowFrom: { "22": ["33", "34"] } }]) {
    const bot = resolved(access);
    assert.equal(bot.requireMention, true);
    assert.equal(inboundTrigger({ ...message, text: "hello", mentionedIds: [] }, bot, "44"), undefined);
    assert.ok(inboundTrigger(message, bot, "44"));
  }
  for (const key of ["communityIds", "channelIds"]) {
    for (const invalid of [null, 11, "11", ["*"], ["011"], [11]]) {
      assert.ok(configurationError(resolved({ [key]: invalid })), key + ": " + JSON.stringify(invalid));
    }
    assert.equal(inboundTrigger(message, resolved({ [key]: [] }), "44"), undefined);
  }
  for (const testCase of [
    { channelAllowFrom: null }, { channelAllowFrom: [] }, { channelAllowFrom: { "*": ["33"] } },
    { channelAllowFrom: { "22": "33" } }, { channelAllowFrom: { "22": [33] } },
  ]) assert.ok(configurationError(resolved(testCase)), JSON.stringify(testCase));
  const ids = Array.from({ length: 300 }, (_, i) => String(i + 100));
  assert.equal(configurationError(resolved({ communityIds: ids, channelIds: ids, channelAllowFrom: { "22": ids } })), undefined);
});

test("reply options default to legacy outgoing references and no incoming quote text", () => {
  assert.equal(account.replyToMode, undefined);
  assert.equal(account.includeReplyContext, false);
  for (const mode of ["off", "first", "all"]) {
    assert.equal(configurationError({ ...account, replyToMode: mode, includeReplyContext: true }), undefined);
  }
  assert.equal(configurationError({ ...account, replyToMode: "batched" }), "invalid behavior.messages.replyToMode");
  assert.equal(configurationError({ ...account, replyToMode: null }), "invalid behavior.messages.replyToMode");
  assert.equal(configurationError({ ...account, includeReplyContext: "true" as any }), "invalid behavior.messages.includeReplyContext");
});

test("outbound link previews do not override automatic reply behavior or vice versa", () => {
  for (const linkPreview of [true, false]) {
    const bot = resolveAccount(labConfig({
      outbound: { linkPreview }, behavior: { messages: { linkPreview: !linkPreview } },
    }));
    assert.equal(bot.linkPreview, linkPreview);
    assert.equal(inboundTrigger(message, bot, "44")?.behavior?.linkPreview, !linkPreview);
  }
  const defaults = resolveAccount(labConfig({}));
  assert.equal(defaults.linkPreview, false);
  assert.equal(defaults.vetoLinkPreview, false);
  assert.equal(resolveAccount(labConfig({ outbound: { linkPreview: false } })).vetoLinkPreview, true);
  assert.equal(resolveAccount(labConfig({ behavior: { messages: { linkPreview: true } } })).linkPreview, false);
});

test("the legacy configuration key does not enable the renamed channel", () => {
  const legacyOnly = { channels: { fluxer: config.channels["fluxer-for-openclaw"] } };
  const legacy = resolveAccount(legacyOnly, { FLUXER_BOT_TOKEN: "fixture.token" });
  assert.equal(legacy.enabled, false);
  assert.equal(legacy.guildIds, undefined);
});

test("two near-simultaneous authors keep native identities and reply targets in order", async () => {
  const sent: unknown[][] = [];
  const contexts: any[] = [];
  const binding = { agentId: account.agentId, sessionKey: "agent:example-agent:fluxer-for-openclaw:channel:lab-22", matchedBy: "binding.peer" };
  let dispatchedSecond!: () => void;
  const second = new Promise<void>(resolve => dispatchedSecond = resolve);
  let typingCount = 0;
  const controller = new AbortController();
  const transport = { botId: "44", signal: controller.signal, downloadVoice: async () => undefined, typing: async () => { typingCount++; }, stop: async () => {},
    resolveOutboundChannel: async () => ({ kind: "community", guildId: "11" }), storeAttachments: async () => ({ stored: [], failures: new Set() }),
    send: async (...args: unknown[]) => { sent.push(args); return "999"; } };
  const ctx = {
    account, cfg: config,
    channelRuntime: {
      routing: { resolveAgentRoute: (input: any) => {
        assert.equal(input.channel, "fluxer-for-openclaw");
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
  for (const context of contexts) {
    assert.equal(context.channel, "fluxer-for-openclaw");
    assert.equal(context.from, "fluxer-for-openclaw:22");
    assert.equal(context.reply.to, context.from);
    assert.equal(context.reply.originatingTo, "fluxer-for-openclaw:channel:22");
    assert.equal(context.reply.nativeChannelId, "22");
  }
  assert.equal(typingCount, 2);
  assert.ok(!reports.includes("inbound_dispatch_failed"));
});

test("pre-dispatch abort removes only attachments still owned by this turn", async t => {
  const dir = await mkdtemp(join(tmpdir(), "fluxer-abort-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  t.mock.method(globalThis, "fetch", async () => new Response("a"));
  const origin = "https://fluxer.example";
  const attachments = ["31", "32"].map(id => ({
    kind: "file" as const, id, fileName: id + ".txt", size: 1, contentType: "text/plain",
    url: origin + "/media/attachments/22/" + id + "/" + id + ".txt",
  }));
  const ctl = new AbortController();
  const first = join(dir, "31.txt");
  const second = join(dir, "32.txt");
  const buildContext = async () => {
    await unlink(second);
    await writeFile(second, "replacement");
    ctl.abort();
    return {};
  };
  const ctx = { account, cfg: config, channelRuntime: {
    routing: { resolveAgentRoute: () => ({ agentId: account.agentId, matchedBy: "binding.peer" }) },
    inbound: { buildContext, dispatch: () => assert.fail("aborted turn was dispatched") },
  } };
  const transport = {
    botId: "44", signal: ctl.signal,
    storeAttachments: () => storeAttachments(attachments, [origin], "22", ctl.signal,
      async (stream, contentType, _dir, _limit, name) => {
        for await (const _ of stream) { /* consume */ }
        const path = join(dir, name!);
        await writeFile(path, "a");
        return { id: name!, path, size: 1, contentType };
      }),
  };
  await dispatchInbound(ctx, transport as any, { ...message, inboundAttachments: {
    attachments, failures: new Set(),
  } }, () => {});
  assert.equal(await readFile(second, "utf8"), "replacement");
  await assert.rejects(readFile(first), { code: "ENOENT" });
});

test("a failed attachment notice is not retried and does not drop the caption", async t => {
  const send = t.mock.fn(async () => { throw new Error("private response"); });
  const log = t.mock.fn();
  const context = t.mock.fn((facts: unknown) => facts);
  const dispatch = t.mock.fn(async () => {});
  const ctx = { account, cfg: config, channelRuntime: {
    routing: { resolveAgentRoute: () => ({ agentId: account.agentId, matchedBy: "binding.peer" }) },
    inbound: { buildContext: context, dispatch },
  } };
  const transport = {
    botId: "44", signal: new AbortController().signal, send, typing: async () => {},
  };
  await dispatchInbound(ctx, transport as any, { ...message, inboundAttachments: {
    attachments: [], failures: new Set(["unreadable"]),
  } }, log);
  assert.equal(send.mock.callCount(), 1);
  assert.equal(dispatch.mock.callCount(), 1);
  assert.deepEqual((context.mock.calls[0].arguments[0] as any).message, { body: "One", rawBody: "One", bodyForAgent: "One" });
  assert.ok(log.mock.calls.some(call => call.arguments[1] === "inbound_attachment_notice_failed"));
  assert.doesNotMatch(JSON.stringify(log.mock.calls.map(call => call.arguments)), /private response/);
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
  assert.ok(fields.every(e => e.service === "fluxer-for-openclaw"));
  assert.ok(!lines.join("").includes("fixture.token"));
});

test("named accounts resolve their own settings and credentials without legacy fallback", () => {
  const name = "fluxer-for-openclaw";
  const env = { FLUXER_BOT_TOKEN: "legacy-token" };
  const cfg = { channels: { [name]: {
    accounts: {
      beta: { enabled: true, origin: "https://beta.invalid", access: { communityIds: ["31"] }, token: " beta-token ",
        behavior: { messages: { replyToMode: "first" }, voiceNote: { showTranscript: true } },
        attachments: { inbound: { maxCount: 2 } } },
      alpha: { enabled: true, origin: "https://alpha.invalid", access: { communityIds: ["32"] },
        token: { source: "env", provider: "default", id: "ALPHA_TOKEN" } },
    },
  } } };
  assert.deepEqual(listAccountIds(cfg), ["alpha", "beta"]);
  assert.equal(resolveAccount(cfg, env).accountId, "default");
  assert.equal(resolveAccount(cfg, env).token, undefined);
  assert.equal(resolveAccount(cfg, env).enabled, false);
  assert.equal(resolveAccount(cfg, env, "beta").enabled, true);
  const disabled = { channels: { [name]: { ...cfg.channels[name], enabled: false } } };
  assert.equal(resolveAccount(disabled, env, "beta").enabled, false);
  const beta = resolveAccount(cfg, env, "beta");
  assert.equal(configurationError(beta), undefined);
  assert.equal(beta.token, "beta-token");
  assert.equal(beta.agentId, undefined);
  assert.equal(beta.channelIds, undefined);
  assert.deepEqual(beta.guildIds, ["31"]);
  assert.equal(beta.replyToMode, "first");
  assert.equal(beta.showVoiceTranscript, true);
  assert.equal(beta.inboundAttachmentLimits?.maxCount, 2);
  const alpha = resolveAccount(cfg, env, "alpha");
  assert.equal(alpha.replyToMode, undefined);
  assert.equal(alpha.token, undefined);
  assert.match(configurationError(alpha) ?? "", /resolved bot token/);
  for (const id of ["default", "unknown", "toString", "constructor", "prototype", "BETA"]) {
    const unknown = resolveAccount(cfg, env, id);
    assert.equal(unknown.enabled, false);
    assert.equal(unknown.token, undefined);
  }
});

test("only an omitted account ID selects a sole account; default is always inert", () => {
  const legacyOnly = { channels: { [channel]: { enabled: true, origin: lab.origin } } };
  for (const cfg of [{}, legacyOnly, { channels: { [channel]: { enabled: true, accounts: {} } } }]) {
    assert.deepEqual(listAccountIds(cfg), []);
    const empty = resolveAccount(cfg, { FLUXER_BOT_TOKEN: "legacy" });
    assert.equal(empty.accountId, "default");
    assert.equal(empty.enabled, false);
    assert.equal(empty.token, undefined);
  }
  assert.deepEqual(listAccountIds(config), ["lab"]);
  for (const bot of [account, resolveChannelAccount(config), resolveChannelAccount(config, "lab")]) {
    assert.equal(bot.accountId, "lab");
    assert.equal(bot.named, true);
    assert.equal(bot.token, lab.token);
    assert.equal(configurationError(bot), undefined);
  }
  for (const id of ["default", "unknown"]) {
    const bot = resolveChannelAccount(config, id);
    assert.equal(bot.enabled, false);
    assert.equal(bot.token, undefined);
  }
  const disabled = labConfig({ enabled: false });
  assert.equal(resolveChannelAccount(disabled).accountId, "lab");
  assert.equal(resolveChannelAccount(disabled).enabled, false);
  assert.equal(resolveAccount(labConfig({ token: undefined }), { FLUXER_BOT_TOKEN: "legacy" }).token, undefined);
});

test("explicit mention opt-out admits humans except where a channel override requires it", () => {
  const wide = { ...account, channelIds: undefined, requireMention: false };
  const plain = { ...message, channelId: "100", text: "hello", mentionedIds: [] };
  assert.ok(inboundTrigger(plain, wide, "44"));
  assert.equal(inboundTrigger({ ...plain, guildId: "400" }, wide, "44"), undefined);
  const limited = resolveAccount(labConfig({
    access: { communityIds: ["11"], channelIds: ["100"] }, behavior: { requireMention: false },
    communities: { "11": { channels: { "100": { behavior: { requireMention: true } } } } },
  }));
  assert.ok(inboundTrigger({ ...plain, mentionedIds: ["44"] }, limited, "44"));
  assert.equal(inboundTrigger(plain, limited, "44"), undefined);
  assert.equal(acceptsChannel(limited, "200"), false);
  assert.equal(acceptsChannel({ ...wide, channelIds: [] }, "100"), false);
});

test("bots require exact IDs and have an independent mention policy", () => {
  const bot = { ...message, senderIsBot: true, text: "hello", mentionedIds: [] };
  const resolve = (bots?: object) => resolveAccount(labConfig({
    access: { communityIds: ["11"], bots }, behavior: { requireMention: false },
  }));
  assert.equal(inboundTrigger(bot, resolve(), "44"), undefined);
  const allowFrom = ["33", "44"];
  const admitted = resolve({ allowFrom });
  assert.equal(inboundTrigger(bot, admitted, "44"), undefined);
  assert.ok(inboundTrigger({ ...bot, mentionedIds: ["44"] }, admitted, "44"));
  const mentionFree = resolve({ allowFrom, requireMention: false });
  assert.ok(inboundTrigger(bot, mentionFree, "44"));
  assert.equal(inboundTrigger({ ...bot, senderId: "44" }, mentionFree, "44"), undefined);
  assert.equal(inboundTrigger({ ...bot, guildId: "12" }, mentionFree, "44"), undefined);
});

test("no card is enabled by default or by removed account keys", () => {
  for (const extra of [{}, { statusCard: "icons", statusCardReply: true }]) {
    const resolved = resolveAccount(labConfig(extra));
    const behavior = inboundTrigger(message, resolved, "44")?.behavior;
    assert.equal(behavior?.streaming, undefined);
    assert.equal(behavior?.fluxer, undefined);
  }
});

let hasProgressSdk = true;
try {
  import.meta.resolve("openclaw/plugin-sdk/channel-outbound");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
  hasProgressSdk = false;
}

test("typing starts immediately, skips busy ticks and stops per conversation", { skip: !hasProgressSdk }, async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const slow = Promise.withResolvers<void>();
  const calls: string[] = [];
  const failures: unknown[][] = [];
  const send = t.mock.fn();
  const typing = async (target: string) => {
    calls.push(target);
    if (target === "22") await slow.promise;
    else if (calls.filter(id => id === "23").length <= 3) throw new Error("private response");
  };
  const run = async (channelId: string) => {
    const controller = new AbortController();
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    t.after(() => finish.resolve());
    const ctx = {
      account: { ...account, channelIds: undefined }, cfg: config,
      channelRuntime: {
        routing: { resolveAgentRoute: () => ({ agentId: account.agentId, matchedBy: "binding.peer", sessionKey: "fixture:" + channelId }) },
        inbound: {
          buildContext: (facts: unknown) => facts,
          async dispatch() {
            entered.resolve();
            await finish.promise;
            return { dispatchResult: { deliberateSilentTerminalReply: true } };
          },
        },
      },
    };
    const done = dispatchInbound(ctx, { signal: controller.signal, botId: "44", typing, send } as any,
      { ...message, channelId }, (...args) => { if (args[1] === "typing_failed") failures.push(args); });
    await Promise.race([entered.promise, done.then(() => assert.fail("dispatch not reached"))]);
    return { controller, finish, done };
  };
  const advance = async (ms: number) => {
    t.mock.timers.tick(ms);
    await setImmediate();
  };
  const first = await run("22");
  const second = await run("23");
  assert.deepEqual(calls, ["22", "23"]);
  await advance(6999);
  assert.deepEqual(calls, ["22", "23"]);
  await advance(1);
  assert.deepEqual(calls, ["22", "23", "23"]);
  await advance(1000);
  slow.resolve();
  await setImmediate();
  await advance(6000);
  assert.deepEqual(calls, ["22", "23", "23", "22", "23"]);
  assert.deepEqual(failures, Array(3).fill(["debug", "typing_failed"]));
  first.controller.abort();
  await advance(7000);
  assert.deepEqual(calls.slice(5), ["23"]);
  first.finish.resolve();
  second.finish.resolve();
  await Promise.all([first.done, second.done]);
  await advance(14000);
  assert.deepEqual(calls.slice(5), ["23"]);
  assert.equal(send.mock.callCount(), 0);
});

test("inbound status writes stay bound to their own destination and never block ordinary replies on failure", { skip: !hasProgressSdk, timeout: 30000 }, async t => {
  const sent: string[][] = [];
  const deleted: string[][] = [];
  const reports: string[] = [];
  const transport = {
    botId: "44", signal: new AbortController().signal, typing: async () => {},
    async send(target: string, text: string, reply: string, options?: { silent: boolean }) {
      sent.push([target, text, reply]);
      if (target === "23" && options?.silent) throw new Error("fixture private info");
      return target === "22" ? "202" : "203";
    },
    async deleteMessage(...args: string[]) { deleted.push(args); },
  } as any;
  const makeContext = (mode: string, toolProgressMessages?: boolean) => ({
    account: { ...account, channelIds: undefined,
      behaviorConfig: { account: { streaming: { mode, progress: { toolProgress: true }, toolProgressMessages },
        statusCard: { summary: { enabled: false } } } } }, cfg: config,
    channelRuntime: {
      routing: { resolveAgentRoute: ({ peer }: any) => ({
        agentId: account.agentId, matchedBy: "binding.peer", sessionKey: "fixture:" + peer.id,
      }) },
      inbound: {
        buildContext: (facts: any) => facts,
        dispatch: async ({ replyOptions, delivery, ctxPayload }: any) => {
          assert.equal(Boolean(replyOptions.onItemEvent), mode !== "off");
          assert.equal(replyOptions.suppressToolProgressMessages, toolProgressMessages === undefined
            ? mode !== "off" : !toolProgressMessages);
          if (replyOptions.onItemEvent) {
            assert.equal(replyOptions.progressRequiresReply, true);
            assert.equal(replyOptions.allowProgressCallbacksWhenSourceDeliverySuppressed, mode === "progress" ? true : undefined);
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
  const run = (channelId: string, id: string, mode: string, toolProgressMessages?: boolean) =>
    dispatchInbound(makeContext(mode, toolProgressMessages), transport, { ...message, channelId, id },
      (_level, event) => reports.push(event), undefined, undefined, name => ({ label: name }));
  await Promise.all([run("22", "101", "progress"), run("23", "102", "progress"), run("24", "103", "off")]);
  assert.deepEqual(sent.filter(e => e[1].startsWith("Reply")).sort(), [
    ["22", "Reply 101", "101"], ["23", "Reply 102", "102"], ["24", "Reply 103", "103"],
  ]);
  assert.deepEqual(sent.filter(e => !e[1].startsWith("Reply")).map(([target, , reply]) => [target, reply]).sort(), [
    ["22", undefined], ["23", undefined],
  ]);
  assert.deepEqual(deleted, [["22", "202"]]);
  assert.equal(reports.filter(e => e === "status_card_delivery_failed").length, 1);
  assert.ok(!reports.includes("reply_delivery_failed"));
  // Use one account queue and hold both turns at dispatch, not just independent calls.
  sent.length = deleted.length = 0;
  const queued = makeContext("progress");
  const deliver = queued.channelRuntime.inbound.dispatch;
  const done = Promise.withResolvers<void>();
  let delivered = 0;
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  const ids: string[] = [];
  queued.channelRuntime.inbound.dispatch = async input => {
    ids.push(input.ctxPayload.messageId);
    await release.promise;
    await deliver(input).catch(done.reject);
    if (++delivered === 2) done.resolve();
  };
  const enqueue = createInboundQueue(queued, transport, (_level, event) => reports.push(event),
    () => false, undefined, name => ({ label: name }));
  enqueue(message);
  enqueue({ ...message, id: "102", channelId: "23" });
  await setImmediate();
  assert.deepEqual(ids.sort(), ["101", "102"]);
  release.resolve();
  await done.promise;
  await setImmediate();
  assert.deepEqual(sent.filter(e => e[1].startsWith("Reply")).sort(), [
    ["22", "Reply 101", "101"], ["23", "Reply 102", "102"],
  ]);
  assert.deepEqual(deleted, [["22", "202"]]);

  for (const mode of ["off", "progress"]) {
    for (const enabled of [false, true]) await run("22", "104", mode, enabled);
  }
});

function mockMultipartDeliverySdk(t: { after: (fn: () => void) => void }) {
  const fixtures: Record<string, string> = {
    "openclaw/plugin-sdk/reply-payload": `
      export function isReplyPayloadTerminalContent(payload) {
        return !payload.isReasoning && !payload.isCommentary && !payload.fixtureNotice;
      }`,
  };
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "openclaw/plugin-sdk/reply-chunking") return { url: new URL("./fixtures/reply-chunking.mjs", import.meta.url).href, shortCircuit: true };
      if (!Object.hasOwn(fixtures, specifier)) return next(specifier, context);
      return { url: "data:text/javascript," + encodeURIComponent(fixtures[specifier]), shortCircuit: true };
    },
  });
  t.after(() => hooks.deregister());
  const wavUrl = "data:application/octet-stream;base64," + nativeWav().toString("base64");
  fixtures["openclaw/plugin-sdk/outbound-media"] = `
    export function resolveOutboundMediaAccessForConfig() { return { localRoots: ["/fixture"] }; }
    export async function loadOutboundMediaFromUrl(url) { return { buffer: Buffer.from(url.split(",")[1], "base64") }; }
  `;
  return wavUrl;
}

test("summary follows the last SDK-confirmed final and only includes enabled sections", { skip: !hasProgressSdk }, async t => {
  const wavUrl = mockMultipartDeliverySdk(t);
  for (const scenario of [
    "default", "both", "details only", "neither", "no progress", "pending", "queued", "no final", "notice only",
    "empty", "partial final", "failed final", "missing settled receipt", "dispatch throws", "delete fails",
    "append", "append and recap", "append without summary", "append exact limit", "append overflow",
    "append ambiguous edit", "append mismatched receipt", "append voice", "append voice with caption",
  ] as const) {
    await t.test(scenario, async () => {
      const actions: string[] = [];
      const reports: string[] = [];
      const response = Promise.withResolvers<void>();
      const enteredLastSend = Promise.withResolvers<void>();
      let summaryText: string | undefined;
      let summaryReplyTo: string | undefined;
      let postedId = 0;
      const edits: { id: string; text: string }[] = [];
      const cardReply = scenario === "both";
      const append = scenario.startsWith("append") || ["pending", "queued", "partial final", "failed final",
        "missing settled receipt", "dispatch throws"].includes(scenario);
      const voice = scenario === "append voice" || scenario === "append voice with caption";
      const fits = scenario === "append exact limit";
      const overflows = scenario === "append overflow";
      const summaryLineLength = "⏱️ 00:00 · 1 call".length;
      const last = fits || overflows ? "x".repeat(3900 - 2 - summaryLineLength + Number(overflows)) :
        voice ? "caption" : " last ";
      const final = { delivered: 0, failedBeforeSend: 0, failedAfterSend: 0 };
      const controller = new AbortController();
      const transport = {
        botId: "44", signal: controller.signal, typing: async () => {},
        voiceLimits: { maxBytes: 1_000_000, maxSeconds: 30 },
        async sendVoice(target: string, _bytes: Buffer, _metadata: unknown, replyTo: string) {
          assert.equal(target, "22");
          assert.equal(replyTo, message.id);
          actions.push("voice");
          if (scenario === "append voice") {
            enteredLastSend.resolve();
            await response.promise;
          }
          return String(300 + ++postedId);
        },
        async editText(target: string, id: string, text: string) {
          assert.equal(target, "22");
          edits.push({ id, text });
          actions.push("edit final");
          if (scenario === "append ambiguous edit") throw new Error("unconfirmed edit");
        },
        async send(_target: string, text: string, replyTo: string, options?: { silent?: boolean }) {
          if (options?.silent) {
            if (/^⏳ [0-9:]+ · Working/.test(text)) {
              assert.equal(replyTo, cardReply ? message.id : undefined);
              actions.push("card");
              return "201";
            }
            summaryText = text;
            summaryReplyTo = replyTo;
            actions.push("summary");
            return "202";
          }
          assert.equal(replyTo, voice && text === last ? undefined : message.id);
          actions.push(text);
          if (text === last) {
            enteredLastSend.resolve();
            await response.promise;
            if (scenario === "partial final" || scenario === "failed final") throw new Error("fixture delivery failure");
          }
          return String(300 + ++postedId);
        },
        async deleteMessage(target: string, id: string) {
          assert.deepEqual([target, id], ["22", "201"]);
          actions.push("delete card");
          if (scenario === "delete fails") throw new Error("fixture deletion failure");
        },
      } as any;
      const ctx = {
        account: { ...account, behaviorConfig: { account: {
          streaming: { mode: "progress", progress: { toolProgress: true } },
          statusCard: {
            replyToMessage: cardReply, showClock: true,
            summary: {
              enabled: !["details only", "neither", "append without summary"].includes(scenario),
              placement: scenario === "append" ? undefined : append ? "append" : "reply",
            },
            showRecap: ["both", "details only", "append and recap", "append ambiguous edit"].includes(scenario),
          },
        } } },
        cfg: config,
        channelRuntime: {
          routing: { resolveAgentRoute: () => ({
            agentId: account.agentId, sessionKey: "fixture", matchedBy: "binding.peer",
          }) },
          text: { chunkText: (text: string) => [text] },
          inbound: {
            buildContext: (facts: unknown) => facts,
            async dispatch({ replyOptions, delivery }: any) {
              replyOptions.onPreparedAgentRunStart({ runId: "fixture", transcriptStart: null });
              if (scenario !== "no progress") {
                replyOptions.onItemEvent({ kind: "tool", toolCallId: "fixture-tool", name: "Read",
                  phase: "end", status: "completed" });
                await setImmediate();
              }
              if (scenario === "queued") await replyOptions.onQueuedFollowupAdmitted();
              replyOptions.onAgentRunTerminalOutcome("completed");
              const deliver = async (kind: string, payload: {
                text?: string; fixtureNotice?: boolean; mediaUrl?: string; audioAsVoice?: boolean;
              }) => {
                const info = { kind };
                try {
                  const result = await delivery.deliver(payload, info);
                  const observerResult = scenario === "append mismatched receipt" && payload.text?.endsWith(last)
                    ? { ...result, messageIds: [result.messageIds[0]] } : result;
                  await delivery.onDelivered?.(payload, info, observerResult);
                  if (kind === "final" && result?.visibleReplySent !== false) final.delivered++;
                } catch (error: any) {
                  if (error.deliveryResult) {
                    assert.equal(error.deliveryResult.messageIds.length, 1);
                    final.failedAfterSend++;
                  } else {
                    final.failedBeforeSend++;
                  }
                  delivery.onError(error, info);
                }
              };
              // The SDK can deliver a supplemental notice in its final lane.
              await deliver("final", { text: "notice", fixtureNotice: true });
              if (scenario === "no final") await deliver("block", { text: "not a final" });
              else if (scenario === "empty") await deliver("final", {});
              else if (scenario !== "notice only") {
                await deliver("final", { text: "first final" });
                await deliver("final", voice ? {
                  text: scenario === "append voice with caption" ? last : undefined, mediaUrl: wavUrl, audioAsVoice: true,
                } : { text: scenario === "failed final" ? last : "a".repeat(3900) + last });
                await deliver("final", { text: "trailing notice", fixtureNotice: true });
              }
              if (scenario === "dispatch throws") throw new Error("fixture dispatch failure");
              if (scenario === "missing settled receipt") return { dispatchResult: { counts: { final: 3 }, queuedFinal: true } };
              return { dispatchResult: { queuedFinal: true,
                settledReceipt: { counts: { final }, hasPendingDelivery: scenario === "pending" } } };
            },
          },
        },
      };
      const run = dispatchInbound(ctx, transport, message, (_level, event) => reports.push(event),
        undefined, undefined, name => ({ label: name }));
      const expectsFinal = !["no final", "notice only", "empty"].includes(scenario);
      if (expectsFinal) {
        await enteredLastSend.promise;
        assert.equal(actions.includes("delete card"), scenario === "queued");
        assert.ok(!actions.includes("summary") && !actions.includes("edit final"));
        response.resolve();
      }
      if (scenario === "dispatch throws") await assert.rejects(run, /dispatch failure/);
      else await run;
      const shouldEdit = ["append", "append and recap", "append exact limit", "append ambiguous edit"].includes(scenario);
      assert.equal(edits.length, Number(shouldEdit));
      if (shouldEdit) {
        assert.equal(edits[0].id, "304"); // the actual last regular text chunk, not a notice or an earlier chunk
        assert.match(edits[0].text.slice(last.length), /^\n\n⏱️ [0-9:]+ · 1 call$/);
        assert.equal(edits[0].text.slice(0, last.length), last);
        assert.equal(actions.indexOf("edit final"), actions.indexOf("delete card") + 1);
        if (fits) assert.equal(edits[0].text.length, 3900);
      }
      const recapOnly = ["append and recap", "append ambiguous edit"].includes(scenario);
      const appendFallback = voice || overflows || scenario === "append mismatched receipt";
      const shouldSummarize = recapOnly || appendFallback ||
        ["default", "both", "details only", "no progress", "delete fails"].includes(scenario);
      assert.equal(actions.filter(x => x === "summary").length, Number(shouldSummarize));
      assert.equal(actions.filter(x => x === "delete card").length, Number(scenario !== "no progress"));
      if (shouldSummarize) {
        assert.equal(actions.at(-1), "summary");
        // ID 303 is the voice-only receipt, or the receipt narrowed by the SDK fixture to the first chunk.
        assert.equal(summaryReplyTo, scenario === "append voice" || scenario === "append mismatched receipt" ? "303" : "304");
      }
      if (scenario === "default" || scenario === "both" || scenario === "no progress") {
        assert.match(summaryText!, scenario === "no progress" ? /0 calls/ : /1 call\b/);
      }
      if (scenario === "both" || scenario === "details only") assert.match(summaryText!, /✅ Read ×1/);
      if (scenario === "default") assert.doesNotMatch(summaryText!, /Tool recap|Read/);
      if (scenario === "details only" || recapOnly) assert.doesNotMatch(summaryText!, /⏱️|calls/);
      if (recapOnly) assert.match(summaryText!, /^📋 Tool recap\n.*✅ Read ×1/);
      if (appendFallback) assert.match(summaryText!, /^⏱️ [0-9:]+ · 1 call$/);
      if (scenario === "append ambiguous edit") {
        assert.deepEqual(reports, ["inbound_dispatched", "status_card_summary_edit_failed"]);
      }
      if (scenario === "partial final") assert.equal(final.failedAfterSend, 1);
      if (scenario === "failed final") assert.equal(final.failedBeforeSend, 1);
      if (scenario === "delete fails") assert.deepEqual(reports, ["inbound_dispatched", "status_card_delete_failed"]);
    });
  }
});

test("inbound attachment overrides preserve defaults and reject invalid settings", () => {
  const resolve = (inbound: unknown) => resolveAccount(labConfig({ attachments: { inbound } }));
  assert.deepEqual(account.inboundAttachmentLimits, { maxCount: 50, maxFileBytes: 50_000_000, maxTotalBytes: 200_000_000 });
  const valid = { maxCount: 50, maxFileBytes: 500_000_000, maxTotalBytes: 500_000_000 };
  assert.deepEqual(resolve(valid).inboundAttachmentLimits, valid);
  assert.equal(configurationError(resolve(valid)), undefined);
  assert.deepEqual(resolve({ maxCount: 1 }).inboundAttachmentLimits,
    { maxCount: 1, maxFileBytes: 50_000_000, maxTotalBytes: 200_000_000 });
  assert.equal(configurationError(resolve({ maxFileBytes: 1, maxTotalBytes: 1 })), undefined);
  for (const invalid of [
    null, [], "unlimited", { maxExtra: 1 }, { maxCount: 0 }, { maxCount: 51 },
    { maxCount: 1.5 }, { maxFileBytes: "5" }, { maxFileBytes: null }, { maxFileBytes: 0 },
    { maxFileBytes: Infinity }, { maxFileBytes: 500_000_001 }, { maxTotalBytes: 500_000_001 },
    { maxTotalBytes: 0 }, { maxTotalBytes: 50_000_000 - 1 }, { maxFileBytes: 2, maxTotalBytes: 1 },
  ]) assert.match(configurationError(resolve(invalid))!, /^invalid attachments\.inbound/);
});

test("native voice media load timeout is a bounded integer scoped to the selected account", () => {
  const makeConfig = (first: unknown, second: unknown) => ({ channels: { [channel]: { accounts: {
    lab: { ...lab, attachments: { voice: { loadTimeoutSeconds: first } } },
    beta: { ...lab, token: "fixture.beta", attachments: { voice: { loadTimeoutSeconds: second } } },
  } } } });
  assert.equal(account.voiceMediaLoadTimeoutSeconds, 15);
  const split = makeConfig(1, 2_147_483);
  for (const [id, seconds] of [["lab", 1], ["beta", 2_147_483]] as const) {
    const resolved = resolveAccount(split, {}, id);
    assert.equal(resolved.voiceMediaLoadTimeoutSeconds, seconds);
    assert.equal(configurationError(resolved), undefined);
  }
  assert.equal(resolveChannelAccount(makeConfig(31, undefined), "beta").voiceMediaLoadTimeoutSeconds, 15);
  for (const invalid of [null, 0, -1, 1.5, "15", true, NaN, Infinity, 2_147_484]) {
    const cfg = makeConfig(invalid, invalid);
    assert.match(configurationError(resolveAccount(cfg, {}, "lab"))!, /^invalid attachments\.voice\.loadTimeoutSeconds/);
    assert.match(configurationError(resolveChannelAccount(cfg, "beta"))!, /^invalid attachments\.voice\.loadTimeoutSeconds/);
  }
});

test("outbound deadline settings accept only integers in the supported ranges", () => {
  const resolve = (outbound: unknown) => resolveAccount(labConfig({ attachments: { outbound } }));
  assert.deepEqual(account.outboundAttachmentSettings, {
    ...account.inboundAttachmentLimits,
    preparationTimeoutSeconds: 300, uploadBaseTimeoutSeconds: 30, assumedUploadBitsPerSecond: 2_000_000,
  });
  const overrides = { maxCount: 2, preparationTimeoutSeconds: 17,
    uploadBaseTimeoutSeconds: 7, assumedUploadBitsPerSecond: 4_000 };
  assert.deepEqual(resolve(overrides).outboundAttachmentSettings, { ...account.outboundAttachmentSettings, ...overrides });
  for (const invalid of [
    { preparationTimeoutSeconds: 0 }, { preparationTimeoutSeconds: 2_147_484 },
    { uploadBaseTimeoutSeconds: "7" }, { uploadBaseTimeoutSeconds: 2_147_484 },
    { assumedUploadBitsPerSecond: 1.5 }, { assumedUploadBitsPerSecond: Number.MAX_SAFE_INTEGER + 1 },
    { invalidTimeout: 1 }, { maxFileBytes: 2, maxTotalBytes: 1 },
  ]) assert.match(configurationError(resolve(invalid))!, /^invalid attachments\.outbound/);
});

test("one-to-one DMs use native admission and the sender's direct route before any contact", async () => {
  const dm = { ...message, scope: "direct" as const, guildId: undefined, channelId: "77", mentionedIds: [] };
  assert.equal(inboundTrigger(dm, account, "44"), undefined, "existing config stays DM-disabled");
  const cfg = {
    ...labConfig({ dm: { policy: "allowlist", allowFrom: ["33"] } }),
    commands: { allowFrom: { [channel]: ["*"] } },
  };
  const dmAccount = resolveAccount(cfg);
  assert.equal(configurationError(dmAccount), undefined);
  assert.equal(inboundTrigger({ ...dm, senderIsBot: true }, dmAccount, "44"), undefined);
  assert.equal(inboundTrigger({ ...dm, scope: undefined }, dmAccount, "44"), undefined);
  assert.equal(inboundTrigger({ ...dm, guildId: "11" }, dmAccount, "44"), undefined);
  const sent: unknown[][] = [];
  let contexts = 0;
  let ingressCalls = 0;
  const routedSenders: string[] = [];
  let typing = 0;
  const sessionFor = (id: string) => "agent:example-agent:fluxer-for-openclaw:lab:direct:" + id;
  const transport = {
    botId: "44", signal: new AbortController().signal,
    typing: async () => { typing++; },
    send: async (...args: unknown[]) => { sent.push(args); return "99"; },
    downloadVoice: async () => { assert.fail("denied DM cannot initiate media processing"); },
  } as any;
  const ingress = { ingress: { admission: "drop" } };
  const ctx = {
    account: dmAccount, cfg,
    channelRuntime: {
      routing: { resolveAgentRoute: (input: any) => {
        assert.equal(input.peer.kind, "direct");
        routedSenders.push(input.peer.id);
        assert.ok(!Object.hasOwn(input, "guildId"));
        return { agentId: dmAccount.agentId, sessionKey: "agent:example-agent:main", matchedBy: "binding.peer" };
      } },
      inbound: {
        ingress: { resolveStable: async (input: any) => {
          ingressCalls++;
          assert.equal(input.channelId, channel);
          assert.equal(input.accountId, "lab");
          assert.deepEqual(input.allowFrom, ["33"]);
          assert.equal(input.dmPolicy, "allowlist");
          assert.deepEqual(input.conversation, { kind: "direct", id: "77" });
          assert.deepEqual(input.contextBinding, {
            agentId: dmAccount.agentId, sessionKey: sessionFor(routedSenders.at(-1)!), messageId: dm.id,
            nativeChannelId: "77", inboundEventKind: "user_request",
          });
          return ingress;
        } },
        buildContext: (facts: any) => {
          contexts++;
          assert.equal(facts.channelIngress, ingress);
          assert.deepEqual(facts.conversation.routePeer, { kind: "direct", id: "33" });
          assert.equal(facts.reply.nativeChannelId, "77");
          assert.equal(facts.reply.to, channel + ":77");
          assert.equal(facts.access.commands.authorized, false);
          return facts;
        },
        dispatch: async ({ route, delivery }: any) => {
          assert.equal(route.sessionKey, sessionFor("33"));
          await delivery.deliver({ text: "Reply in the DM" });
        },
      },
      text: { chunkText: (text: string) => [text] },
    },
  };
  const quiet = () => {};
  await dispatchInbound(ctx, transport, { ...dm, senderId: "55", voiceMessage: { attachment: {} } } as any, quiet);
  assert.equal(ingressCalls, 1);
  assert.equal(contexts, 0);
  assert.equal(typing, 0);
  assert.deepEqual(sent, []);
  ingress.ingress.admission = "dispatch";
  await dispatchInbound(ctx, transport, dm, quiet);
  assert.equal(ingressCalls, 2);
  assert.deepEqual(routedSenders, ["55", "33"]);
  assert.equal(contexts, 1);
  assert.deepEqual(sent, [["77", "Reply in the DM", dm.id]]);
});

test("DM behavior controls references across text chunks and voice, and tool progress", async t => {
  // Named DM routes and reply planning use the real peer SDK.
  try {
    import.meta.resolve("openclaw/plugin-sdk/routing");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
    return t.skip("Requires an installed OpenClaw peer SDK");
  }
  const mediaUrl = mockMultipartDeliverySdk(t);
  const dm = { ...message, scope: "direct" as const, guildId: undefined, channelId: "77", mentionedIds: [] };
  for (const [mode, shared, local, refs, suppress] of [
    ["unset", { streaming: { toolProgressMessages: false } }, {}, [dm.id, dm.id, dm.id], true],
    ["off", { messages: { replyToMode: "off" } }, {}, [undefined, undefined, undefined], false],
    ["first", { messages: { replyToMode: "all" } }, { messages: { replyToMode: "first" } }, [dm.id, undefined, undefined], false],
    ["all", { messages: { replyToMode: "off" }, streaming: { toolProgressMessages: false } },
      { messages: { replyToMode: "all" }, streaming: { toolProgressMessages: true } }, [dm.id, dm.id, dm.id], false],
  ] as const) {
    await t.test(mode, async () => {
      const cfg = { channels: { [channel]: {
        dm: { behavior: shared },
        accounts: { lab: { ...lab, ...(mode === "all" ? { behavior: { messages: { replyToMode: "off" } } } : {}),
          dm: { policy: "allowlist", allowFrom: ["33"], behavior: local } } },
      } } };
      const resolved = resolveAccount(cfg, {}, "lab");
      const sent: unknown[][] = [];
      const record = (target: string, part: number | "voice", replyTo?: string) => {
        sent.push([target, part, replyTo]);
        return String(200 + sent.length);
      };
      const transport = {
        botId: "44", signal: new AbortController().signal, typing: async () => {},
        voiceLimits: { maxBytes: 1_000_000, maxSeconds: 30 },
        send: async (target: string, text: string, replyTo?: string) => record(target, text.length, replyTo),
        sendVoice: async (target: string, _bytes: Buffer, _metadata: unknown, replyTo?: string) =>
          record(target, "voice", replyTo),
      };
      let suppressed: boolean | undefined;
      const ctx = { cfg, account: resolved, channelRuntime: {
        routing: { resolveAgentRoute: () => ({ agentId: resolved.agentId, sessionKey: "fixture", matchedBy: "binding.peer" }) },
        text: { chunkText: (text: string) => [text] },
        inbound: {
          ingress: { resolveStable: async () => ({ ingress: { admission: "dispatch" } }) },
          buildContext: (facts: any) => {
            assert.equal(facts.extra.ReplyToMode, mode === "unset" ? undefined : mode);
            return facts;
          },
          dispatch: async ({ delivery, replyOptions }: any) => {
            suppressed = replyOptions.suppressToolProgressMessages;
            await delivery.deliver({ text: "a".repeat(3900) + "b" });
            await delivery.deliver({ mediaUrl, audioAsVoice: true });
          },
        },
      } };
      await dispatchInbound(ctx, transport as any, dm, () => {});
      assert.deepEqual(sent, [["77", 3900, refs[0]], ["77", 1, refs[1]], ["77", "voice", refs[2]]]);
      assert.equal(suppressed, suppress);
    });
  }
});

test("bot DMs require an exact bot ID, SDK admission, confirmed participant and loop budget", async () => {
  const dm = { ...message, scope: "direct" as const, guildId: undefined, channelId: "77",
    senderIsBot: true, text: "/stop", mentionedIds: [] };
  const ctx = { cfg: config, account: { ...account, botAllowFrom: ["33"], dmPolicy: "pairing" },
    channelRuntime: {
      routing: { resolveAgentRoute: () => ({ agentId: account.agentId, sessionKey: "fixture", matchedBy: "binding.peer" }) },
      inbound: {
        ingress: { resolveStable: async () => ({ ingress: { admission } }) },
        buildContext: (f: any) => { assert.equal(f.extra.CommandInterpretationSuppressed, true); return f; },
        dispatch: async () => { dispatched++; },
      },
    },
  };
  let admission = "pairing-required", participant = false, budget = false, dispatched = 0, checks = 0;
  const transport = { botId: "44", signal: new AbortController().signal, typing: async () => {},
    isDirectConversation: async (target: string, sender: string) => {
      checks++; assert.deepEqual([target, sender], ["77", "33"]); return participant;
    } } as any;
  const run = () => dispatchInbound(ctx, transport, dm, () => {}, () => budget);
  for (const botAllowFrom of [[], ["*"], ["333"]]) {
    assert.equal(inboundTrigger(dm, { ...account, dmPolicy: "open", allowFrom: ["*"], botAllowFrom }, "44"), undefined);
  }
  assert.equal(inboundTrigger(dm, { ...account, dmPolicy: "open", botAllowFrom: ["33"] }, "33"), undefined);
  await run(); // no pairing challenge or participant lookup
  assert.equal(checks, 0);
  admission = "dispatch";
  await run();
  assert.equal(checks, 1);
  participant = true;
  await run();
  assert.equal(dispatched, 0);
  budget = true;
  await run();
  assert.equal(dispatched, 1);
});

function queuedDmFixture(onDispatch?: (id: string) => void) {
  const controller = new AbortController();
  const waitingTurn = Promise.withResolvers<void>();
  const dispatched: string[] = [];
  const checked: string[] = [];
  const effects: string[] = [];
  const events: string[] = [];
  let approved = true;
  const dm: FluxerMessage = {
    ...message, id: "501", scope: "direct", guildId: undefined, channelId: "77", mentionedIds: [],
  };
  const ctx = {
    cfg: config, account: { ...account, dmPolicy: "pairing" },
    channelRuntime: {
      routing: { resolveAgentRoute: ({ peer }: any) => ({
        agentId: account.agentId, sessionKey: "fixture:" + peer.kind + ":" + peer.id, matchedBy: "binding.peer",
      }) },
      pairing: { upsertPairingRequest: async () => { effects.push("pairing"); return { created: true, code: "FIXTURE" }; } },
      inbound: {
        ingress: { resolveStable: async ({ contextBinding }: any) => {
          checked.push(contextBinding.messageId);
          return { ingress: { admission: approved ? "dispatch" : "pairing-required" } };
        } },
        buildContext: (facts: any) => facts,
        dispatch: async ({ ctxPayload }: any) => {
          dispatched.push(ctxPayload.messageId);
          onDispatch?.(ctxPayload.messageId);
          if (ctxPayload.messageId === message.id) await waitingTurn.promise;
        },
      },
    },
  };
  const transport = {
    botId: "44", signal: controller.signal,
    typing: async (target: string) => { if (target === dm.channelId) effects.push("typing"); },
    storeAttachments: async () => { effects.push("media"); return { stored: [], failures: new Set() }; },
    send: async () => { effects.push("send"); return "999"; },
  } as any;
  const enqueue = createInboundQueue(ctx, transport, (_level, event) => { events.push(event); }, () => false);
  return { ctx, controller, transport, waitingTurn, dispatched, checked, effects, events, dm, enqueue, revoke: () => { approved = false; } };
}

for (const [body, disposition] of [
  ["correction", "onAdopted"], ["/steer correction", "onAdopted"],
  ["/btw question", "onAdopted"], ["/followup later", "onDeferred"],
] as const) test(`same-session ${body} reaches Core after ${disposition}, before reply completion`, async t => {
  const f = queuedDmFixture();
  t.after(() => { f.controller.abort(); f.waitingTurn.resolve(); });
  let admission: any;
  const dispatch = f.ctx.channelRuntime.inbound.dispatch;
  f.ctx.channelRuntime.inbound.dispatch = async (input: any) => {
    if (input.ctxPayload.messageId === message.id) admission = input.replyOptions.turnAdoptionLifecycle;
    await dispatch(input);
  };
  const enqueue = createInboundQueue(f.ctx, f.transport, () => {}, () => false, undefined, undefined,
    { readConfig: () => f.ctx.cfg, authorize: async () => ({
      providerId: channel, isAuthorizedSender: true, ownerList: [], senderIsOwner: false, assertAuthorizedCurrent() {},
    }) });
  enqueue(message);
  const next = { ...message, id: "102", text: "<@44> " + body };
  enqueue(next);
  await setImmediate();
  assert.deepEqual(f.dispatched, [message.id]);
  assert.equal(admission?.admission, "exclusive");
  await admission[disposition]();
  await setImmediate();
  assert.deepEqual(f.dispatched, [message.id, next.id]);
  enqueue(message);
  f.waitingTurn.resolve();
  await setImmediate();
  assert.deepEqual(f.dispatched, [message.id, next.id]);
});

test("same-account DM reaches Core while a community turn is still held", async t => {
  const started = new Map<string, number>();
  const f = queuedDmFixture(id => started.set(id, performance.now()));
  t.after(() => { f.controller.abort(); f.waitingTurn.resolve(); });
  f.enqueue(message);
  await setImmediate();
  assert.deepEqual(f.dispatched, [message.id]);
  const arrived = performance.now();
  f.enqueue(f.dm);
  await setImmediate();
  assert.deepEqual(f.dispatched, [message.id, f.dm.id]);
  assert.deepEqual(f.checked, [f.dm.id, f.dm.id, f.dm.id]);
  assert.deepEqual(f.effects, ["typing"]);
  assert.deepEqual(f.events.filter(event => event !== "inbound_dispatched"), []);
  t.diagnostic(`DM enqueue to dispatch: ${(started.get(f.dm.id)! - arrived).toFixed(1)} ms before releasing A`);
});

test("shared session and native DM keys serialize without occupying unrelated slots", async t => {
  const f = queuedDmFixture();
  t.after(() => { f.controller.abort(); f.waitingTurn.resolve(); });
  f.ctx.cfg = { ...config, session: { identityLinks: { linked: ["33", "34"] } } };
  f.enqueue({ ...f.dm, id: message.id });
  await setImmediate();
  // Different channel, same resolved session. Then same native channel, different session.
  f.enqueue({ ...f.dm, id: "502", senderId: "34", channelId: "78" });
  f.enqueue({ ...f.dm, id: "503", senderId: "35", channelId: "78" });
  f.enqueue({ ...f.dm, id: "504", senderId: "35", channelId: "79" });
  f.enqueue({ ...f.dm, id: "505", senderId: "36", channelId: "80" });
  await setImmediate();
  assert.deepEqual(f.dispatched, [message.id, "505"]);
  f.waitingTurn.resolve();
  await setImmediate();
  assert.deepEqual(f.dispatched, [message.id, "505", "502", "503", "504"]);
});

test("independent media and text reach preparation or dispatch without a shared worker cap", async t => {
  const f = queuedDmFixture();
  const second = queuedDmFixture();
  const held = Promise.withResolvers<void>();
  t.after(() => { f.controller.abort(); second.controller.abort(); held.resolve(); });
  const starts: string[] = [];
  f.transport.storeAttachments = async (m: FluxerMessage) => {
    starts.push(m.id);
    await held.promise;
    return { stored: [], failures: new Set() };
  };
  f.ctx.channelRuntime.inbound.dispatch = async ({ ctxPayload }: any) => {
    f.dispatched.push(ctxPayload.messageId);
    await held.promise;
  };
  for (let i = 0; i < 8; i++) {
    const id = String(700 + i);
    const file = { id, kind: "file" as const, size: 1, fileName: "a.txt", contentType: "text/plain", url: "https://fluxer.example/a" };
    f.enqueue({ ...f.dm, id, senderId: String(800 + i), channelId: String(900 + i),
      ...(i < 3 ? { inboundAttachments: { attachments: [file], failures: new Set<never>() } } : {}) });
  }
  await setImmediate();
  assert.deepEqual(starts, ["700", "701", "702"]);
  assert.deepEqual(f.dispatched, ["703", "704", "705", "706", "707"]);
  second.enqueue({ ...second.dm, id: "705", senderId: "805", channelId: "905" });
  await setImmediate();
  assert.deepEqual(second.dispatched, ["705"]);
  f.enqueue({ ...f.dm, id: "708", senderId: "805", channelId: "905" });
  await setImmediate();
  f.controller.abort();
  held.resolve();
  await setImmediate();
  assert.deepEqual(starts, ["700", "701", "702"]);
  assert.deepEqual(f.dispatched, ["703", "704", "705", "706", "707"]);
});

test("queued DM rechecks pairing after revocation, before media, without a new challenge", async () => {
  const f = queuedDmFixture();
  try {
    f.enqueue({ ...f.dm, id: message.id });
    await setImmediate();
    assert.deepEqual(f.dispatched, [message.id]);
    assert.deepEqual(f.effects.splice(0), ["typing"]);
    assert.deepEqual(f.checked.splice(0), [message.id, message.id, message.id]);
    f.enqueue({
      ...f.dm,
      inboundAttachments: {
        attachments: [{
          id: "701", kind: "image", contentType: "image/png", size: 10,
          url: "https://fluxer.example/image.png", fileName: "image.png",
        }],
        failures: new Set(),
      },
    });
    await setImmediate();
    assert.deepEqual(f.checked, [f.dm.id]);
    assert.deepEqual(f.dispatched, [message.id]);
    f.revoke();
    f.enqueue({ ...message, id: "502" });
    f.waitingTurn.resolve();
    await setImmediate();
    assert.deepEqual(f.effects, []);
    assert.deepEqual(f.dispatched, [message.id, "502"]);
    assert.deepEqual(f.checked, [f.dm.id, f.dm.id]);
    assert.deepEqual(f.events.filter(event => event !== "inbound_dispatched"), []);
  } finally {
    f.controller.abort();
    f.waitingTurn.resolve();
  }
});

test("slowly progressing community files all finish at 400s while a DM starts at 5s", async t => {
  const dir = await mkdtemp(join(tmpdir(), "fluxer-batch-"));
  const clock = transferClock(t);
  let ms = 0, requests = 0;
  const started = new Map<string, number>();
  const f = queuedDmFixture(id => started.set(id, ms));
  t.after(async () => { f.controller.abort(); f.waitingTurn.resolve(); await rm(dir, { recursive: true, force: true }); });
  const origin = "https://fluxer.example";
  const attachments = Array.from({ length: 50 }, (_, i) => ({
    kind: "file" as const, id: String(701 + i), fileName: "file.bin", size: 2, contentType: "application/octet-stream",
    url: origin + "/attachments/22/" + (701 + i) + "/file.bin",
  }));
  let stream: ReadableStreamDefaultController<Uint8Array>;
  t.mock.method(globalThis, "fetch", async () => {
    requests++;
    return new Response(new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } }));
  });
  const notices: string[][] = [];
  f.transport.send = async (...args: string[]) => { notices.push(args.slice(0, 3)); return "1000"; };
  let saved = 0;
  f.transport.storeAttachments = (_message: FluxerMessage, signal: AbortSignal) =>
    storeAttachments(attachments, [origin], "22", signal, async body => {
      for await (const chunk of body) assert.equal(chunk.length, 1);
      return { path: join(dir, String(++saved)), size: 2 };
    });
  f.enqueue({ ...message, inboundAttachments: { attachments, failures: new Set() } });
  await setImmediate();
  for (let i = 1; i <= 100; i++) {
    ms = i * 4000;
    clock.tick(i === 2 ? 3000 : 4000);
    stream!.enqueue(new Uint8Array([1]));
    if (i % 2 === 0) stream!.close();
    await setImmediate();
    if (i === 1) {
      ms += 1000;
      clock.tick(1000);
      f.enqueue(f.dm);
      await setImmediate();
      assert.equal(started.get(f.dm.id), 5000);
    }
  }
  assert.deepEqual(f.dispatched, [f.dm.id, message.id]);
  assert.equal(started.get(message.id), 400000);
  assert.equal(saved, 50);
  assert.equal(requests, 50);
  assert.deepEqual(notices, []);
  t.diagnostic("DM dispatched at 5s, community at 400s; all 50 files completed");
});

for (const revoked of [false, true]) {
  test(`stalled DM media yields to a waiting community turn (pairing revoked: ${revoked})`, async t => {
    const clock = transferClock(t);
    const f = queuedDmFixture();
    t.after(() => f.controller.abort());
    const attempts = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let fetches = 0;
    t.mock.method(globalThis, "fetch", async (_url: string, { signal }: RequestInit) => {
      attempts[fetches++]?.resolve();
      return new Promise<Response>((_, reject) => {
        signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
      });
    });
    const origin = "https://fluxer.example";
    const attachments = ["701", "702", "703"].map(id => ({
      kind: "file" as const, id, fileName: "file.bin", size: 50_000_000, contentType: "application/octet-stream",
      url: origin + "/attachments/77/" + id + "/file.bin",
    }));
    f.transport.storeAttachments = (_message: FluxerMessage, signal: AbortSignal) =>
      storeAttachments(attachments, [origin], "77", signal, async () => assert.fail("unexpected writer"));
    f.enqueue({ ...f.dm, inboundAttachments: { attachments, failures: new Set() } });
    await attempts[0].promise;
    f.enqueue({ ...message, id: "502" });
    if (revoked) f.revoke();
    await setImmediate();
    assert.deepEqual(f.dispatched, ["502"], "independent text starts before any timeout");
    clock.tick(10_000);
    await attempts[1].promise;
    assert.deepEqual(f.dispatched, ["502"]);
    clock.tick(10_000);
    await setImmediate();
    assert.equal(fetches, 2);
    assert.deepEqual(f.dispatched, revoked ? ["502"] : ["502", f.dm.id]);
    assert.deepEqual(f.effects, revoked ? [] : ["send", "typing"]);
  });
}

test("a backlog in one chat neither drops an independent DM nor admits duplicate replays", async t => {
  const f = queuedDmFixture();
  t.after(() => { f.controller.abort(); f.waitingTurn.resolve(); });
  f.enqueue(message);
  const communityIds = Array.from({ length: 40 }, (_, i) => String(200 + i));
  for (const id of communityIds) f.enqueue({ ...message, id });
  f.enqueue(f.dm);
  f.enqueue(f.dm);
  await setImmediate();
  assert.deepEqual(f.dispatched, [message.id, f.dm.id]);
  assert.equal(f.events.includes("inbound_queue_full"), false);
  f.waitingTurn.resolve();
  await setImmediate();
  f.enqueue(f.dm);
  f.enqueue({ ...message, id: communityIds.at(-1)! });
  await setImmediate();
  assert.deepEqual(f.dispatched, [message.id, f.dm.id, ...communityIds]);
  assert.deepEqual(f.checked, [f.dm.id, f.dm.id, f.dm.id]);
  assert.deepEqual(f.effects, ["typing"]);
});

test("trace collected, observed and failed deliveries without granting another sender", async () => {
  const lines: string[] = [];
  let sends = 0;
  const secret = "PRIVATE-CONTENT-DO-NOT-LOG";
  const transport = { signal: new AbortController().signal, botId: "44", typing: async () => {},
    send: async () => { sends++; return "987654321"; } };
  const dispatch = async (id: string, mode: string) => {
    let opts: any;
    const ctx = {
      account: { ...account, logLevel: "info" }, cfg: config,
      isDiagnosticFlagEnabled: (flag: string) => mode !== "disabled" && flag === "fluxer.delivery",
      log: Object.fromEntries(["debug", "info", "warn", "error"].map(l => [l, (line: string) => lines.push(line)])),
      channelRuntime: {
        routing: { resolveAgentRoute: () => ({ agentId: account.agentId, sessionKey: secret, matchedBy: "binding.peer" }) },
        inbound: { buildContext: (facts: unknown) => facts, dispatch: async ({ delivery, replyOptions }: any) => {
          opts = replyOptions;
          assert.equal(delivery.observeMessageSent, true);
          const final = { delivered: 0, failedBeforeSend: 0, failedAfterSend: 0 };
          if (mode === "observed" || mode === "failed") {
            await opts.onObservedReplyDelivery();
            await opts.onObservedReplyDelivery();
          }
          if (mode === "failed") final.failedBeforeSend++;
          return { dispatchResult: { deferredToActiveRun: mode === "queued",
            settledReceipt: { counts: { final }, hasPendingDelivery: false } } };
        } },
      },
    };
    const start = lines.length;
    await dispatchInbound(ctx, transport as any, { ...message, id, text: "<@44> " + secret }, createLogger(ctx));
    if (mode === "disabled") {
      assert.equal(lines.length, start);
      return { opts, events: () => [] };
    }
    const correlation = JSON.parse(lines[start]).correlation;
    return { opts, events: () => lines.map(line => JSON.parse(line))
      .filter(row => row.correlation === correlation).map(row => row.event) };
  };
  const a = await dispatch("100000001", "queued");
  const b = await dispatch("100000002", "queued");
  const c = await dispatch("100000003", "queued");
  const [qa, qb, qc] = [a, b, c].map(x => x.opts.queuedDeliveryCorrelations[0]);
  const endA = qa.begin(), endB = qb.begin();
  qc.begin()({ visibleReplySent: false, failed: true });
  const payload = { text: secret };
  qa.onReplyDelivered(payload);
  qb.onReplyDelivered(payload);
  endB({ completed: true, visibleReplySent: true, failed: false });
  endA({ completed: true, visibleReplySent: true, failed: false });
  endA({ failed: true });
  assert.deepEqual(a.events(), ["dispatch_started", "delivery_deferred", "queued_delivery_started",
    "queued_reply_observed", "queued_delivery_visible"]);
  assert.deepEqual(b.events(), a.events());
  assert.deepEqual(c.events(), ["dispatch_started", "delivery_deferred", "queued_delivery_started", "queued_delivery_failed"]);
  const observed = await dispatch("100000004", "observed");
  assert.deepEqual(observed.events(), ["dispatch_started", "reply_delivery_observed"]);
  const failed = await dispatch("100000005", "failed");
  assert.deepEqual(failed.events(), ["dispatch_started", "reply_delivery_observed", "delivery_failed"]);
  const disabled = await dispatch("100000006", "disabled");
  assert.equal(disabled.opts.queuedDeliveryCorrelations, undefined);
  assert.equal(disabled.opts.onObservedReplyDelivery, undefined);
  assert.equal(sends, 0);
  assert.ok(lines.every(line => !line.includes(secret) && !line.includes("10000000") && !line.includes("987654321")));
});

test("final post confirmation requires this turn's complete, settled terminal receipt", async t => {
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (specifier === "openclaw/plugin-sdk/reply-chunking") return {
      url: new URL("./fixtures/reply-chunking.mjs", import.meta.url).href, shortCircuit: true,
    };
    if (specifier === "openclaw/plugin-sdk/reply-payload") return { shortCircuit: true,
      url: "data:text/javascript,export function isReplyPayloadTerminalContent(p){return !p.isStatusNotice}" };
    return next(specifier, context);
  } });
  t.after(() => hooks.deregister());
  for (const mode of ["success", "notice", "error", "pending", "wrong part", "wrong receipt", "later failure"]) {
    const lines: string[] = [];
    let posts = 0;
    const transport = { signal: new AbortController().signal, botId: "44", typing: async () => {},
      send: async () => String(987654321 + posts++) };
    const ctx = {
      account: { ...account, logLevel: "info" }, cfg: config, isDiagnosticFlagEnabled: () => true,
      log: Object.fromEntries(["debug", "info", "warn", "error"].map(l => [l, (line: string) => lines.push(line)])),
      channelRuntime: {
        routing: { resolveAgentRoute: () => ({ agentId: account.agentId, sessionKey: "fixture", matchedBy: "binding.peer" }) },
        inbound: { buildContext: (facts: unknown) => facts, dispatch: async ({ delivery }: any) => {
          const info = { kind: "final" };
          const payload = { text: "z".repeat(3910), isError: mode === "error", isStatusNotice: mode === "notice" };
          const result = await delivery.deliver(payload, info);
          assert.equal(result.messageIds.length, 2);
          if (mode === "wrong part") result.messageIds[0] = "123";
          await delivery.onDelivered(payload, info, mode === "wrong receipt" ? { ...result } : result);
          const final = { delivered: 1, failedBeforeSend: 0, failedAfterSend: Number(mode === "later failure") };
          return { dispatchResult: { settledReceipt: { counts: { final }, hasPendingDelivery: mode === "pending" } } };
        } },
      },
    };
    await dispatchInbound(ctx, transport as any, message, createLogger(ctx));
    assert.equal(posts, 2);
    const events = lines.map(line => JSON.parse(line).event);
    assert.deepEqual(events, ["dispatch_started", mode === "success" ? "final_post_confirmed" :
      mode === "pending" ? "delivery_pending" : mode === "later failure" ? "delivery_partial" : "delivery_confirmed"], mode);
    assert.ok(lines.every(line => !line.includes("98765432") && !line.includes("zzzz")));
  }
});

test("community delivery traces require opt-in and confirmed posts, and respect account filtering", async t => {
  // Use the real gate when the peer SDK is installed; ordinary unit CI omits it.
  const gate = await import("openclaw/plugin-sdk/diagnostic-flags").then(sdk =>
    (flag: string, cfg: typeof config) => sdk.isDiagnosticFlagEnabled(flag, cfg, {}),
    () => (flag: string, cfg: any) => cfg.diagnostics.flags.includes(flag));
  const chunkHook = registerHooks({ resolve(specifier, context, next) {
    return specifier === "openclaw/plugin-sdk/reply-chunking"
      ? { url: new URL("./fixtures/reply-chunking.mjs", import.meta.url).href, shortCircuit: true }
      : next(specifier, context);
  } });
  t.after(() => chunkHook.deregister());
  const correlationIds = new Set<string>();
  for (const [mode, enabled, level, expected] of [
    ["success", false, "debug", []],
    ["success", true, "info", ["dispatch_started", "delivery_confirmed"]],
    ["success", true, "warn", []],
    ["partial", true, "warn", ["delivery_partial"]],
    ["failed", true, "error", ["delivery_failed"]],
    ["missing", true, "info", ["dispatch_started", "delivery_receipt_missing"]],
    ["unconfirmed", true, "info", ["dispatch_started", "delivery_receipt_missing"]],
    ["pending", true, "warn", ["delivery_pending"]],
    ["unseen", true, "info", ["dispatch_started", "delivery_not_visible"]],
    ["voice", true, "warn", ["voice_download_failed"]],
  ] as const) {
    const lines: string[] = [];
    const secret = "PRIVATE-CONTENT-DO-NOT-LOG";
    let posts = 0;
    const transport = { signal: new AbortController().signal, botId: "44", typing: async () => {},
      downloadVoice: async () => { throw new Error(secret); },
      send: async () => {
        if (mode === "failed" || (mode === "partial" && posts)) throw new Error(secret);
        posts++;
        return "987654321";
      },
    };
    const cfg = { ...config, diagnostics: { flags: enabled ? ["fluxer.delivery"] : [] } };
    const ctx = {
      account: { ...account, logLevel: level }, cfg,
      isDiagnosticFlagEnabled: gate,
      log: Object.fromEntries(["debug", "info", "warn", "error"].map(l => [l, (line: string) => lines.push(line)])),
      channelRuntime: {
        routing: { resolveAgentRoute: () => ({ agentId: account.agentId, sessionKey: secret, matchedBy: "binding.peer" }) },
        inbound: { buildContext: (facts: unknown) => facts, dispatch: async ({ delivery }: any) => {
          const final = { delivered: 0, failedBeforeSend: 0, failedAfterSend: 0 };
          if (mode === "unconfirmed") final.delivered++;
          else try {
            const result = await delivery.deliver({ text: mode === "unseen" ? "" : mode === "partial" ? "x".repeat(3900) + secret : secret });
            if (result?.messageIds?.length) final.delivered++;
          } catch (error: any) {
            delivery.onError(error);
            if (error.deliveryResult?.messageIds?.length) final.failedAfterSend++;
            else final.failedBeforeSend++;
          }
          return { dispatchResult: { queuedFinal: true, settledReceipt: mode === "missing" ? undefined :
            { hasPendingDelivery: mode === "pending", counts: { final } } } };
        } },
      },
    };
    await dispatchInbound(ctx, transport as any, { ...message, text: "<@44> " + secret,
      ...(mode === "voice" ? { voiceMessage: { attachment: {} } } : {}) } as FluxerMessage, createLogger(ctx));
    assert.ok(lines.every(line => !line.includes(secret) && !line.includes("987654321")));
    const traces = lines.map(line => JSON.parse(line)).filter(row => row.correlation);
    assert.deepEqual(traces.map(row => row.event), expected, mode);
    if (!traces.length) continue;
    const id = traces[0].correlation;
    assert.match(id, /^[\da-f-]{36}$/);
    assert.equal(correlationIds.has(id), false);
    correlationIds.add(id);
    for (const row of traces) {
      const failure = ["delivery_failed", "delivery_partial", "voice_download_failed"].includes(row.event);
      assert.deepEqual(Object.keys(row).sort(), ["correlation", "elapsedMs", "event", "level", "service", "timestamp",
        ...(failure ? ["inputKind", "stage", "reason"] : [])].sort());
      if (failure) {
        assert.equal(row.reason, "unknown");
        assert.equal(row.stage, mode === "voice" ? "voice_download" : "delivery");
        assert.equal(row.inputKind, mode === "voice" ? "voice" : "text");
      }
      assert.equal(row.correlation, id);
      assert.ok(Number.isInteger(row.elapsedMs) && row.elapsedMs >= traces[0].elapsedMs);
    }
  }
});

const channelTypes = { privateText: { behavior: { requireMention: false } } };
const privateBot = resolveAccount(labConfig({ channelTypes, access: { communityIds: ["11"] } }));

test("private text opt-in dispatches two rooms separately and preserves sender and bot gates", async t => {
  const controller = new AbortController();
  t.after(() => controller.abort());
  const rooms = new Set(["22", "23"]);
  const lookedUp: string[] = [];
  const dispatched: [string, string][] = [];
  const local = { ...privateBot,
    botAllowFrom: ["77"], channelAllowFrom: { "22": ["33", "77"] } };
  const ctx = {
    cfg: config, account: local,
    channelRuntime: {
      routing: { resolveAgentRoute: ({ peer }: any) => ({
        agentId: account.agentId, sessionKey: "fixture:" + peer.id, matchedBy: "binding.peer",
      }) },
      inbound: {
        buildContext: (facts: any) => facts,
        dispatch: async ({ ctxPayload }: any) => {
          dispatched.push([ctxPayload.messageId, ctxPayload.route.routeSessionKey]);
        },
      },
    },
  };
  const transport = {
    botId: "44", signal: controller.signal, typing: async () => {},
    resolveCommunityChannelMetadata: async (id: string) => {
      lookedUp.push(id);
      return { kind: "text", textVisibility: rooms.has(id) ? "private" : "visible" };
    },
  } as any;
  const enqueue = createInboundQueue(ctx, transport, () => {}, () => false, () => true);
  const plain = { ...message, text: "hello", mentionedIds: [] };
  enqueue({ ...plain, id: "501" });
  enqueue({ ...plain, id: "502", channelId: "23" });
  enqueue({ ...plain, id: "503", senderId: "88" });
  enqueue({ ...plain, id: "504", senderId: "77", senderIsBot: true });
  await setImmediate();
  rooms.delete("22");
  enqueue({ ...plain, id: "505" });
  enqueue({ ...message, id: "506" });
  await setImmediate();
  // The explicit mention also resolves channel-type behavior, but requires no admission pass.
  assert.deepEqual(lookedUp.filter(id => id === "22"), ["22", "22", "22", "22", "22", "22"]);
  assert.deepEqual(lookedUp.filter(id => id === "23"), ["23", "23", "23"]);
  assert.equal(lookedUp.length, 9, "blocked senders and bots do not enter admission");
  const session = "agent:example-agent:fluxer-for-openclaw:channel:lab-";
  assert.deepEqual(dispatched, [["501", session + "22"], ["502", session + "23"], ["506", session + "22"]]);
});

test("unverified public chatter cannot fill the queue for genuine mentions", async t => {
  const f = queuedDmFixture();
  t.after(() => { f.controller.abort(); f.waitingTurn.resolve(); });
  const visibility = Promise.withResolvers<boolean>();
  f.transport.resolveCommunityChannelMetadata = async (id: string) => ({
    kind: "text", textVisibility: id === "23" && await visibility.promise ? "private" : "visible",
  });
  const ctx = { ...f.ctx, account: privateBot };
  const enqueue = createInboundQueue(ctx, f.transport, (_level, event) => { f.events.push(event); }, () => false);
  enqueue(message);
  await setImmediate();
  assert.deepEqual(f.dispatched, [message.id]);
  for (let i = 0; i < 40; i++) {
    enqueue({ ...message, id: String(600 + i), channelId: "23", text: "chatter", mentionedIds: [] });
  }
  enqueue({ ...message, id: "700" });
  f.waitingTurn.resolve();
  try {
    await setImmediate();
    assert.deepEqual(f.dispatched, [message.id, "700"], "mentions must not wait for classification in another channel");
    assert.ok(!f.events.includes("inbound_queue_full"), "only the admission queue may fill");
  } finally {
    visibility.resolve(false);
  }
  await setImmediate();
  assert.deepEqual(f.dispatched, [message.id, "700"]);
});

test("admitted private messages recheck visibility before dispatch", async t => {
  const f = queuedDmFixture();
  t.after(() => { f.controller.abort(); f.waitingTurn.resolve(); });
  let isPrivate = true;
  let lookups = 0;
  f.transport.resolveCommunityChannelMetadata = async () => {
    lookups++;
    return { kind: "text", textVisibility: isPrivate ? "private" : "visible" };
  };
  const ctx = { ...f.ctx, account: privateBot };
  const enqueue = createInboundQueue(ctx, f.transport, () => {}, () => false);
  enqueue(message);
  await setImmediate();
  assert.deepEqual(f.dispatched, [message.id]);
  assert.equal(lookups, 2, "resolve behavior at execution and recheck at handoff");
  enqueue({ ...message, id: "601", text: "hello", mentionedIds: [] });
  await setImmediate();
  assert.equal(lookups, 3, "admit before entering the dispatch queue");
  isPrivate = false;
  f.waitingTurn.resolve();
  await setImmediate();
  assert.equal(lookups, 4);
  assert.deepEqual(f.dispatched, [message.id]);
});

for (const finalVisibility of ["visible", "unknown", "unavailable", "private"] as const) {
  test(`private mention exception is re-evaluated at handoff: ${finalVisibility}`, async t => {
    const f = queuedDmFixture();
    t.after(() => { f.controller.abort(); f.waitingTurn.resolve(); });
    let lookups = 0;
    f.transport.resolveCommunityChannelMetadata = async () => {
      if (++lookups <= 2) return { kind: "text", textVisibility: "private" };
      if (finalVisibility === "unavailable") return;
      return { kind: "text", textVisibility: finalVisibility === "unknown" ? undefined : finalVisibility };
    };
    const warnings: unknown[] = [];
    const enqueue = createInboundQueue({ ...f.ctx, account: privateBot }, f.transport, (level, event, details) => {
      if (level === "warn") warnings.push({ event, details });
    }, () => false);
    enqueue({ ...message, text: "hello", mentionedIds: [] });
    await setImmediate();
    assert.equal(lookups, 3, "admission, execution and handoff");
    assert.deepEqual(f.dispatched, finalVisibility === "private" ? [message.id] : []);
    assert.deepEqual(warnings, finalVisibility === "unknown" || finalVisibility === "unavailable" ? [{
      event: "inbound_channel_metadata_unavailable", details: { inputKind: "text", stage: "preparation", reason: "unavailable" },
    }] : []);
  });
}

for (const scenario of ["routing", "preparation", "moved", "reload", "mentioned", "unchanged"]) {
  test(`community handoff with a category mention exception: ${scenario}`, async t => {
    const f = queuedDmFixture();
    t.after(() => { f.controller.abort(); f.waitingTurn.resolve(); });
    const cfg = labConfig({ communities: { "11": { categories: { "66": { behavior: { requireMention: false } } } } } });
    let live = cfg;
    let lookups = 0;
    const mentioned = scenario === "mentioned";
    f.transport.resolveCommunityChannelMetadata = async () => {
      ++lookups;
      if (scenario === "routing" && lookups === 2) return;
      if (lookups === (mentioned ? 2 : 3)) {
        if (scenario === "preparation" || mentioned) return;
        if (scenario === "moved") return { kind: "text", categoryId: "77" };
        if (scenario === "reload") live = labConfig({ access: { channelIds: ["23"] } });
      }
      return { kind: "text", categoryId: "66" };
    };
    const reports: unknown[] = [];
    const route = t.mock.method(f.ctx.channelRuntime.routing, "resolveAgentRoute");
    let preparedAt: number | undefined;
    f.ctx.channelRuntime.inbound.buildContext = facts => {
      preparedAt = route.mock.callCount();
      return facts;
    };
    const enqueue = createInboundQueue({ ...f.ctx, cfg, account: resolveAccount(cfg) }, f.transport,
      (level, event, details) => { if (level !== "debug") reports.push({ level, event, details }); },
      () => false, undefined, undefined, { readConfig: () => live });
    enqueue(mentioned ? message : { ...message, text: "private text", mentionedIds: [] });
    await setImmediate();
    assert.equal(lookups, mentioned ? 1 : scenario === "routing" ? 2 : 3);
    assert.deepEqual(f.dispatched, mentioned || scenario === "unchanged" ? [message.id] : []);
    assert.deepEqual(reports, scenario === "routing" || scenario === "preparation" ? [{
      level: "warn", event: "inbound_channel_metadata_unavailable",
      details: { inputKind: "text", stage: scenario, reason: "unavailable" },
    }] : scenario === "reload" ? [{ level: "error", event: "inbound_config_changed", details: undefined }] : []);
    if (scenario !== "routing") assert.equal(route.mock.callCount(), preparedAt, "no repeat route lookup on the dequeue snapshot");
  });
}

test("private mention mode can be scoped without changing other community rules", () => {
  const local = resolveAccount(labConfig({ access: {}, communities: { "11": { channelTypes } } }));
  const metadata = { kind: "text", textVisibility: "private" } as const;
  const plain = { ...message, text: "hello", mentionedIds: [] };
  assert.equal(inboundTrigger(plain, local, "44", "pending")?.needsPrivateVisibility, true);
  assert.equal(inboundTrigger(plain, local, "44", "private", metadata)?.requireMention, false);
  assert.equal(inboundTrigger(plain, local, "44", "unknown"), undefined);
  const other = { ...plain, guildId: "12" };
  assert.equal(inboundTrigger(other, local, "44", "private", metadata), undefined);
  assert.equal(inboundTrigger(other, { ...local, requireMention: false }, "44", "pending")?.needsPrivateVisibility, undefined);
  assert.equal(inboundTrigger(plain, account, "44", "pending"), undefined);
  const global = resolveAccount(labConfig({ access: {}, channelTypes }));
  assert.equal(inboundTrigger(other, global, "44", "private", metadata)?.requireMention, false);
});

test("only a confirmed failed original run with no visible delivery keeps its progress card", {
  skip: !hasProgressSdk,
}, async () => {
  for (const scenario of ["failed", "callback only", "result only", "no progress", "preview", "aborted", "completed",
    "queued", "replaced", "restart", "visible final", "visible error", "pending", "partial", "missing receipt",
    "message tool", "fallback delivered", "policy denied", "deferred", "queued final", "silent", "unknown"]) {
    const events: string[] = [];
    const transport = {
      signal: new AbortController().signal, botId: "44", async typing() {},
      async send(_target: string, text: string) {
        events.push(text === "Reply" ? text : "progress");
        return String(200 + events.length);
      },
      async editText(_target: string, id: string, text: string) { events.push(id + " " + text); },
      async deleteMessage(_target: string, id: string) { events.push("delete " + id); },
    } as any;
    const cfg = labConfig({ behavior: {
      streaming: { mode: scenario === "preview" ? "partial" : "progress", progress: { toolProgress: true } },
      statusCard: { summary: { enabled: false } },
    } });
    const ctx = {
      cfg, account: resolveAccount(cfg),
      channelRuntime: {
        routing: { resolveAgentRoute: () => ({ agentId: account.agentId, sessionKey: "fixture", matchedBy: "binding.peer" }) },
        inbound: {
          buildContext: (facts: unknown) => facts,
          async dispatch({ replyOptions: o, delivery }: any) {
            o.onPreparedAgentRunStart({ runId: "original" });
            if (scenario === "queued") await o.onQueuedFollowupAdmitted();
            if (scenario !== "no progress") {
              o.onItemEvent({ kind: "tool", phase: "start", name: "read", toolCallId: "a", status: "running" });
              await setImmediate();
            }
            if (scenario === "replaced") o.onPreparedAgentRunStart({ runId: "other" });
            if (scenario === "restart") await o.onRestartResumeSaved(new AbortController().signal);
            if (scenario !== "result only" && scenario !== "unknown") {
              o.onAgentRunTerminalOutcome(scenario === "aborted" ? "aborted" : "failed");
            }
            if (scenario === "visible final" || scenario === "visible error") {
              await delivery.deliver({ text: "Reply", isError: scenario === "visible error" },
                { kind: scenario === "visible error" ? "block" : "final" });
            }
            const final = { delivered: 0, failedBeforeSend: 0, failedAfterSend: Number(scenario === "partial") };
            return { dispatchResult: {
              [Symbol.for("openclaw.agentRunTerminalOutcome")]: scenario === "callback only" || scenario === "unknown"
                ? undefined : scenario === "completed" ? "completed" : "failed",
              [Symbol.for("openclaw.agentRunTerminalError")]: "private provider detail",
              queuedFinal: scenario === "queued final", observedReplyDelivery: scenario === "message tool",
              noVisibleReplyFallbackDelivered: scenario === "fallback delivered", sendPolicyDenied: scenario === "policy denied",
              deferredToActiveRun: scenario === "deferred", deliberateSilentTerminalReply: scenario === "silent",
              settledReceipt: scenario === "missing receipt" ? undefined : {
                counts: { final }, anyVisibleDelivered: scenario === "partial", hasPendingDelivery: scenario === "pending",
              },
            } };
          },
        },
      },
    };
    await dispatchInbound(ctx, transport, message, () => {}, undefined, undefined, name => ({ label: name }));
    const expected = ["failed", "callback only", "result only"].includes(scenario) ? ["progress", "201 ❌ Run failed."]
      : scenario === "no progress" ? [] : scenario === "restart" ? ["progress", "201 💾 Continuation saved for restart."]
      : ["visible final", "visible error"].includes(scenario) ? ["progress", "Reply", "delete 201"]
      : ["progress", "delete 201"];
    assert.deepEqual(events, expected, scenario);
  }
});

test("native restart saves stop typing and leave the next run to start its own progress", {
  skip: !hasProgressSdk,
}, async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const events: string[] = [];
  let typing = 0;
  const transport = {
    signal: new AbortController().signal, botId: "44", async typing() { typing++; },
    async send(_target: string, text: string) {
      events.push(text === "Final" ? text : "progress");
      return String(200 + events.length);
    },
    async editText(_target: string, id: string, text: string, signal: AbortSignal) {
      assert.equal(signal.aborted, false);
      events.push(id + " " + text);
    },
    async deleteMessage(_target: string, id: string) { events.push("delete " + id); },
  } as any;
  const cfg = { ...config, channels: { [channel]: { ...config.channels[channel],
    behavior: { streaming: { mode: "progress", progress: { toolProgress: true } }, statusCard: { summary: { enabled: false } } },
  } } };
  for (const runId of ["original", "resumed"]) {
    const ctx = {
      cfg, account: resolveAccount(cfg),
      channelRuntime: {
        routing: { resolveAgentRoute: () => ({ agentId: account.agentId, sessionKey: "fixture", matchedBy: "binding.peer" }) },
        inbound: {
          buildContext: (facts: unknown) => facts,
          async dispatch({ replyOptions: o, delivery }: any) {
            o.onPreparedAgentRunStart({ runId });
            o.onItemEvent({ kind: "tool", phase: "start", name: "read", toolCallId: "a", status: "running" });
            await setImmediate();
            const notice = new AbortController();
            if (runId === "original") {
              await o.onRestartResumeSaved(notice.signal);
              notice.abort();
              t.mock.timers.tick(15000);
              o.onAgentRunTerminalOutcome("aborted");
            } else {
              const final = delivery.deliver({ text: "Final" }, { kind: "final" });
              await o.onRestartResumeSaved(notice.signal);
              await final;
            }
          },
        },
      },
    };
    await dispatchInbound(ctx, transport, message, () => {}, undefined, undefined, name => ({ label: name }));
  }
  assert.equal(typing, 2);
  assert.deepEqual(events, ["progress", "201 💾 Continuation saved for restart.", "progress", "Final", "delete 203"]);
});

test("native progress observes fallback without replacing response prefixes or the real final", {
  skip: !hasProgressSdk,
}, async () => {
  for (const prefix of ["{model}", "{provider}"]) {
    const cfg = { ...config, messages: { responsePrefix: prefix }, channels: { [channel]: {
      ...config.channels[channel], behavior: { streaming: { mode: "progress", progress: { toolProgress: true }, toolProgressMessages: true },
        statusCard: { showModel: true, summary: { enabled: false } } },
    } } };
    const events: string[] = [];
    let retired: (() => void) | undefined;
    const transport = {
      signal: new AbortController().signal, botId: "44", async typing() {},
      async send(_target: string, text: string) { events.push(text); return String(200 + events.length); },
      async deleteMessage(_target: string, id: string) { events.push("delete " + id); },
    } as any;
    const ctx = {
      cfg, account: resolveAccount(cfg),
      channelRuntime: {
        routing: { resolveAgentRoute: () => ({ agentId: account.agentId, sessionKey: "fixture", matchedBy: "binding.peer" }) },
        inbound: {
          buildContext: (facts: unknown) => facts,
          async dispatch({ replyOptions: o, dispatcherOptions, delivery }: any) {
            assert.equal(o.suppressToolProgressMessages, false);
            o.onModelSelected({ model: "primary", provider: "host" });
            o.onPreparedAgentRunStart({ runId: "run" });
            o.onModelSelected({ model: "provider/fallback", provider: "second" });
            assert.equal(dispatcherOptions.resolveResponsePrefix(), prefix === "{model}" ? "fallback" : "second");
            o.onItemEvent({ kind: "tool", phase: "start", name: "read", toolCallId: "a", status: "running" });
            await setImmediate();
            o.onAgentRunTerminalOutcome("completed");
            const info = { kind: "final", adoptProgressDraft(draft: { retire: () => void }) {
              retired = draft.retire;
              return true;
            } };
            const accepted = await delivery.deliver({ text: "waiting" }, info);
            assert.equal(accepted.visibleReplySent, true);
            await delivery.deliver({ text: "Exec" }, { kind: "final" });
          },
        },
      },
    };
    await dispatchInbound(ctx, transport, message, () => {}, undefined, undefined, name => ({ label: name }));
    assert.equal(events.length, 2);
    assert.equal(events[0].includes("Model: fallback"), prefix !== "{model}");
    assert.doesNotMatch(events[0], /primary|provider\//);
    assert.equal(events[1], "Exec");
    assert.ok(retired);
    retired();
    await setImmediate();
    assert.equal(events[2], "delete 201");
  }
});

for (const mode of ["partial", "block"]) test(mode + " finalization respects reply references, chunk receipts and delivery failures", {
  skip: !hasProgressSdk,
}, async () => {
  for (const scenario of ["reuse", "long", "edit fails", "both fail", "no preview", "error", "unchanged", "interleaved", "timeout", "timeout same", "rejected", "edit rejected", "stale"]) {
    const cfg = { ...config, channels: { [channel]: { ...config.channels[channel], behavior: {
      messages: { replyToMode: ["interleaved", "stale"].includes(scenario) ? "all" : "first" },
      streaming: { mode, preview: { toolProgress: false, chunk: { minChars: 1, maxChars: 5 } } },
      statusCard: { summary: { enabled: false } },
    } } } };
    const events: string[] = [];
    let posts = 0;
    const transport = {
      signal: new AbortController().signal, botId: "44", async typing() {},
      async send(_target: string, text: string, ref?: string) {
        assert.equal(ref, posts && scenario === "long" ? undefined : message.id);
        events.push("post:" + text);
        if (scenario === "rejected" && text === "Draft") throw new SendRejectedError("fluxer_rate_limited");
        if (scenario.startsWith("timeout") && text === "Draft") throw new Error("timeout after POST");
        return String(201 + posts++);
      },
      async editText(_target: string, id: string, text: string) {
        assert.equal(id, "201");
        events.push("edit:" + text);
        if (scenario === "edit rejected") throw new SendRejectedError("fluxer_rate_limited");
        if (scenario === "edit fails" || scenario === "both fail") throw new Error("ambiguous");
      },
      async deleteMessage(_target: string, id: string) {
        events.push("delete:" + id);
        if (["both fail", "edit rejected", "stale"].includes(scenario)) throw new Error("unconfirmed deletion");
      },
    } as any;
    const ctx = {
      cfg, account: resolveAccount(cfg),
      channelRuntime: {
        routing: { resolveAgentRoute: () => ({ agentId: account.agentId, sessionKey: "fixture", matchedBy: "binding.peer" }) },
        inbound: {
          buildContext: (facts: unknown) => facts,
          async dispatch({ replyOptions: o, delivery }: any) {
            assert.equal(o.disableBlockStreaming, true);
            assert.equal(o.onRestartResumeSaved, undefined);
            o.onPreparedAgentRunStart({ runId: "run" });
            if (scenario !== "no preview") {
              await o.onPartialReply({ text: mode === "block" ? "Draft more" : "Draft" });
              await setImmediate();
            }
            o.onAgentRunTerminalOutcome("completed");
            if (["interleaved", "stale"].includes(scenario)) {
              await delivery.deliver({ text: "First", interactive: { buttons: [] } }, { kind: "final" });
            }
            const text = scenario === "long" ? "x".repeat(3900) + "tail" : ["unchanged", "timeout same"].includes(scenario) ? "Draft" : "Final";
            const result = delivery.deliver({ text, isError: scenario === "error" }, { kind: "final" });
            if (scenario === "timeout same") {
              await assert.rejects(result, /fluxer_preview_create_unconfirmed/);
              return;
            }
            if (scenario === "both fail") {
              await assert.rejects(result, /fluxer_preview_final_unconfirmed/);
              return;
            }
            const accepted = await result;
            assert.equal(accepted.receipt.replyToId, message.id);
            assert.deepEqual(accepted.messageIds, scenario === "long" ? ["201", "202"] :
              ["interleaved", "stale"].includes(scenario) ? ["203"] : ["error", "edit fails", "edit rejected"].includes(scenario) ? ["202"] : ["201"]);
            if (scenario === "long") assert.equal(accepted.receipt.parts[1].replyToId, undefined);
            await o.onPartialReply({ text: "late" });
          },
        },
      },
    };
    await dispatchInbound(ctx, transport, message, () => {}, undefined, undefined, name => ({ label: name }));
    assert.deepEqual(events, {
      reuse: ["post:Draft", "edit:Final"],
      long: ["post:Draft", "edit:" + "x".repeat(3900), "post:tail"],
      "edit fails": ["post:Draft", "edit:Final", "delete:201", "post:Final"],
      "both fail": ["post:Draft", "edit:Final", "delete:201"],
      "no preview": ["post:Final"],
      error: ["post:Draft", "post:Final", "delete:201"],
      unchanged: ["post:Draft"],
      interleaved: ["post:Draft", "post:First", "delete:201", "post:Final"],
      timeout: ["post:Draft", "post:Final"],
      "timeout same": ["post:Draft"],
      "edit rejected": ["post:Draft", "edit:Final", "delete:201", "post:Final"],
      stale: ["post:Draft", "post:First", "delete:201", "post:Final"],
      rejected: ["post:Draft", "post:Final"],
    }[scenario], scenario);
  }
});

test("only confirmed handoffs without visible progress get one source acknowledgement", {
  skip: !hasProgressSdk,
}, async t => {
  for (const [result, expected, mode = "progress", link = "all"] of [
    [{ deferredToActiveRun: "steer" }, "Your message was passed to the ongoing task."],
    [{ deferredToActiveRun: "followup" }, "Your message was queued for a separate turn."],
    [{}, ""],
    [{ deferredToActiveRun: "steer", sendPolicyDenied: true }, ""],
    [{ deferredToActiveRun: "steer", observedReplyDelivery: true }, ""],
    [{ deferredToActiveRun: "steer", settledReceipt: { anyVisibleDelivered: true } }, ""],
    [{ deferredToActiveRun: "steer", settledReceipt: { hasPendingDelivery: true } }, ""],
    [{ deferredToActiveRun: "steer" }, "", "off"],
    [{ deferredToActiveRun: "steer" }, "Your message was passed to the ongoing task.", "progress", "off"],
  ] as const) {
    const f = queuedDmFixture();
    t.after(() => f.controller.abort());
    const cfg = labConfig({ behavior: { streaming: { mode }, messages: { replyToMode: link } } });
    const ctx = { ...f.ctx, cfg, account: resolveAccount(cfg) };
    const posts: any[] = [];
    f.transport.send = async (...args: any[]) => { posts.push(args); return "800"; };
    let calls = 0;
    ctx.channelRuntime.inbound.dispatch = async () => {
      calls++;
      return { dispatchResult: result } as any;
    };
    const enqueue = createInboundQueue(ctx, f.transport, () => {}, () => false, undefined, name => ({ label: name }));
    enqueue(message);
    await setImmediate();
    enqueue(message);
    await setImmediate();
    assert.equal(calls, 1);
    assert.deepEqual(posts.map(args => args.slice(0, 3)), expected ? [[message.channelId, expected, link === "off" ? undefined : message.id]] : []);
    if (expected) assert.equal(posts[0][3].singleAttempt, true);
  }
});

test("handoff notices respect cancellation and do not retry failed sends", { skip: !hasProgressSdk }, async t => {
  for (const cancel of [true, false]) {
    const f = queuedDmFixture();
    t.after(() => f.controller.abort());
    const cfg = labConfig({ behavior: { streaming: { mode: "progress" } } });
    const ctx = { ...f.ctx, cfg, account: resolveAccount(cfg) };
    let calls = 0;
    f.transport.send = async () => { calls++; throw new Error("offline"); };
    ctx.channelRuntime.inbound.dispatch = async () => {
      if (cancel) f.controller.abort();
      return { dispatchResult: { deferredToActiveRun: "steer" } } as any;
    };
    const enqueue = createInboundQueue(ctx, f.transport, (_, event) => { f.events.push(event); },
      () => false, undefined, name => ({ label: name }));
    enqueue(message);
    await setImmediate();
    assert.equal(calls, cancel ? 0 : 1);
    assert.equal(f.events.includes("dispatch_notice_failed"), !cancel);
  }
});

test("steering does not add a post beside an already visible working card", {
  skip: !hasProgressSdk,
}, async t => {
  const f = queuedDmFixture();
  t.after(() => { f.waitingTurn.resolve(); f.controller.abort(); });
  const cfg = labConfig({ behavior: { streaming: { mode: "progress", progress: { toolProgress: true } } } });
  const ctx = { ...f.ctx, cfg, account: resolveAccount(cfg) };
  const posts: string[] = [];
  f.transport.send = async (_: string, text: string) => { posts.push(text); return "800"; };
  f.transport.deleteMessage = async () => {};
  const seen: string[] = [];
  ctx.channelRuntime.inbound.dispatch = async ({ ctxPayload, replyOptions: o }: any) => {
    seen.push(ctxPayload.messageId);
    if (seen.length === 2) return { dispatchResult: { deferredToActiveRun: "steer" } } as any;
    await o.turnAdoptionLifecycle.onAdopted();
    o.onPreparedAgentRunStart({ runId: "active" });
    o.onItemEvent({ kind: "tool", phase: "start", name: "read", toolCallId: "a", status: "running" });
    await f.waitingTurn.promise;
  };
  const enqueue = createInboundQueue(ctx, f.transport, () => {}, () => false, undefined, name => ({ label: name }));
  enqueue(message);
  await setImmediate();
  assert.equal(posts.length, 1);
  enqueue({ ...message, id: "102" });
  await setImmediate();
  assert.deepEqual(seen, ["101", "102"]);
  assert.equal(posts.length, 1);
  f.waitingTurn.resolve();
  await setImmediate();
});

test("late queue eviction replies once to A, not the sender B who displaced it", async () => {
  const f = queuedDmFixture();
  const posts: any[] = [];
  f.transport.send = async (...args: any[]) => { posts.push(args); return "800"; };
  let displaced!: (reason: string) => void;
  f.ctx.channelRuntime.inbound.dispatch = async ({ ctxPayload, replyOptions }: any) => {
    if (ctxPayload.messageId === "101") displaced = replyOptions.onFollowupQueueDisposition;
    else {
      displaced("queue-cap-old");
      displaced("queue-cap-old");
    }
  };
  f.enqueue(message);
  await setImmediate();
  assert.equal(typeof displaced, "function");
  assert.equal(posts.length, 0);
  f.enqueue({ ...message, id: "102", senderId: "34" });
  await setImmediate();
  assert.equal(posts.length, 1);
  assert.equal(posts[0][0], message.channelId);
  assert.match(posts[0][1], /queue.*full/i);
  assert.equal(posts[0][2], message.id);
  assert.equal(posts[0][3].singleAttempt, true);
});

test("leave inline and new drops to Core; do not retry failed notices or send after revocation", async () => {
  for (const scenario of ["inline", "new", "generic", "aborted", "revoked", "failed"]) {
    const f = queuedDmFixture();
    let notify!: (reason: string) => void;
    f.ctx.channelRuntime.inbound.dispatch = async ({ replyOptions }: any) => {
      notify = replyOptions.onFollowupQueueDisposition;
      if (scenario === "inline") notify("queue-cap-old");
    };
    let attempts = 0;
    f.transport.send = async () => { attempts++; throw Error("offline"); };
    f.enqueue(f.dm);
    await setImmediate();
    if (scenario === "revoked") f.revoke();
    if (scenario === "aborted") f.controller.abort();
    if (scenario !== "inline") notify(scenario === "new" ? "queue-cap-new" : scenario === "generic" ? "queue-cap" : "queue-cap-old");
    if (scenario === "failed") notify("queue-cap-old");
    await setImmediate();
    assert.equal(attempts, scenario === "failed" ? 1 : 0, scenario);
    assert.equal(f.events.includes("followup_notice_failed"), scenario === "failed");
  }
});

test("queued follow-up keeps its own delivery, references and card after late settlement", { timeout: 20000 }, async t => {
  if (!process.env.OPENCLAW_SDK_ROOT) {
    try { import.meta.resolve("openclaw/plugin-sdk/routing"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
      return t.skip("Requires an installed OpenClaw peer SDK");
    }
  }
  const mediaUrl = mockMultipartDeliverySdk(t);
  for (const direct of [false, true]) for (const failure of [false, true]) {
    const f = queuedDmFixture();
    const a = direct ? f.dm : message;
    const b = { ...a, id: "602", text: "<@44> Next" };
    const seen: string[] = [];
    const cards: string[] = [];
    const parts: unknown[] = [];
    const errors: unknown[] = [];
    const entered = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    let prior: any;
    const ctx = f.ctx as any;
    ctx.account = { ...ctx.account, behaviorConfig: { account: {
      streaming: { mode: "progress", progress: { toolProgress: true } },
      messages: { replyToMode: "all" }, statusCard: { replyToMessage: true, summary: { enabled: false } },
    } } };
    ctx.channelRuntime.text = { chunkText: (text: string) => [text] };
    const enqueue = createInboundQueue(ctx, f.transport, () => {}, () => false, undefined, name => ({ label: name }));
    const record = (target: string, value: string, replyTo: string) => {
      parts.push([target, value, replyTo]);
      if (failure && value === "z") throw new Error("unconfirmed second part");
      return String(800 + parts.length);
    };
    Object.assign(f.transport, {
      voiceLimits: { maxBytes: 1_000_000, maxSeconds: 30 },
      async send(to: string, text: string, ref: string, options: { silent?: boolean }) {
        if (options?.silent) {
          cards.push("open:" + ref);
          return String(700 + cards.length);
        }
        return record(to, text.length === 3900 ? "chunk" : text, ref);
      },
      async deleteMessage(_to: string, id: string) { cards.push("clear:" + id); },
      async editText() {},
      async sendAttachments(to: string, _files: unknown, _text: string, ref: string) { return record(to, "file", ref); },
      async sendVoice(to: string, _data: unknown, _meta: unknown, ref: string) { return record(to, "voice", ref); },
    });
    ctx.channelRuntime.inbound.dispatch = async ({ ctxPayload, replyOptions, delivery }: any) => {
      const id = ctxPayload.messageId;
      seen.push(id);
      try {
        replyOptions.onPreparedAgentRunStart({ runId: id, transcriptStart: null });
        replyOptions.onItemEvent({ kind: "tool", toolCallId: id, name: "Read", phase: "end", status: "completed" });
        await setImmediate();
        if (id === a.id) {
          prior = replyOptions;
          entered.resolve();
          await f.waitingTurn.promise;
          await delivery.deliver({ text: "first" });
        } else {
          // A is closed here: this checks an obsolete callback. The status-card
          // suite separately settles an admitted, still-active queued draft.
          await prior.onQueuedFollowupSettled();
          assert.deepEqual(cards, ["open:" + a.id, "clear:701", "open:" + b.id]);
          await delivery.deliver({ mediaUrl });
          await delivery.deliver({ mediaUrl, audioAsVoice: true });
          const split = delivery.deliver({ text: "x".repeat(3900) + "z" });
          if (failure) await assert.rejects(split);
          else await split;
        }
      } catch (error) { errors.push(error); }
      finally { if (id === a.id) entered.resolve(); else finished.resolve(); }
    };
    try {
      enqueue(a);
      await entered.promise;
      assert.deepEqual(errors, []);
      enqueue(b);
      await setImmediate();
      assert.deepEqual(seen, [a.id]);
      f.waitingTurn.resolve();
      await finished.promise;
      await setImmediate();
      assert.deepEqual(errors, []);
      assert.deepEqual(seen, [a.id, b.id]);
      assert.deepEqual(cards, ["open:" + a.id, "clear:701", "open:" + b.id, "clear:703"]);
      assert.deepEqual(parts, ["first", "file", "voice", "chunk", "z"].map((part, i) =>
        [a.channelId, part, i ? b.id : a.id]));
    } finally { f.waitingTurn.resolve(); f.controller.abort(); }
  }
});

test("compaction notices stay out of chat without hiding warnings or unmarked text", { skip: !hasProgressSdk }, async () => {
  const start = "🧹 Compacting context...";
  const end = "🧹 Compaction complete";
  for (const mode of ["progress", "off"]) {
    const cfg = labConfig({ behavior: { streaming: { mode }, statusCard: { summary: { enabled: false } } } });
    const chat: string[] = [];
    const cards: string[] = [];
    const transport = {
      signal: new AbortController().signal, botId: "44", async typing() {},
      async send(_target: string, text: string, _replyTo: string, options?: { silent?: boolean }) {
        (options?.silent ? cards : chat).push(text);
        return String(200 + chat.length + cards.length);
      },
      async editText(_target: string, _id: string, text: string) { cards.push(text); },
      async deleteMessage() {},
    } as any;
    const ctx = {
      cfg, account: resolveAccount(cfg), channelRuntime: {
        routing: { resolveAgentRoute: () => ({ agentId: account.agentId, sessionKey: "fixture", matchedBy: "binding.peer" }) },
        inbound: {
          buildContext: (facts: unknown) => facts,
          async dispatch({ replyOptions: o, delivery }: any) {
            o.onPreparedAgentRunStart?.({ runId: "fixture" });
            const notice = (text: string, fields = {}) => delivery.deliver({ text, isCompactionNotice: true, ...fields }, { kind: "block" });
            o.onCompactionStart?.();
            await setImmediate();
            assert.equal((await notice(start)).visibleReplySent, false);
            o.onCompactionEnd?.({ completed: true });
            assert.equal((await notice(end)).visibleReplySent, false);
            await notice("🧹 Compaction incomplete");
            await notice("⚠️ Compaction completed with a degraded summary.");
            await notice("Custom hook message");
            await notice(start, { isCompactionNotice: false });
            await notice(end, { isError: true });
            o.onAgentRunTerminalOutcome?.("completed");
          },
        },
      },
    };
    await dispatchInbound(ctx, transport, message, () => {}, undefined, undefined, name => ({ label: name }));
    assert.deepEqual(chat, ["🧹 Compaction incomplete", "⚠️ Compaction completed with a degraded summary.",
      "Custom hook message", start, end]);
    assert.equal(cards.length, mode === "off" ? 0 : 1);
  }
});

test("only host-marked verbose or prefixed compaction notices are absorbed", async t => {
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (specifier !== "openclaw/plugin-sdk/reply-payload") return next(specifier, context);
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(`
      export const stripReplyPayloadResponsePrefix = (payload, text) => text.slice(payload.prefixLength ?? 0);
      export const isHostNoticePayload = payload => payload.hostNotice === true;`) };
  } });
  t.after(() => hooks.deregister());
  const sent: string[] = [];
  const transport = {
    signal: new AbortController().signal, botId: "44", async typing() {},
    async send(_target: string, text: string) { sent.push(text); return "501"; },
  } as any;
  const verbose = "🧹 Auto-compaction complete (count 4).";
  const prefixed = "[bot] 🧹 Compaction complete";
  const ctx = { cfg: config, account, channelRuntime: {
    routing: { resolveAgentRoute: () => ({ agentId: account.agentId, sessionKey: "fixture", matchedBy: "binding.peer" }) },
    inbound: {
      buildContext: (facts: unknown) => facts,
      async dispatch({ delivery }: any) {
        for (const payload of [{ text: verbose, hostNotice: true }, { text: verbose },
          { text: prefixed, isCompactionNotice: true, prefixLength: 6 }, { text: prefixed, prefixLength: 6 }]) {
          await delivery.deliver(payload, { kind: "block" });
        }
      },
    },
  } };
  await dispatchInbound(ctx, transport, message, () => {});
  assert.deepEqual(sent, [verbose, prefixed]);
});

test("public thread sessions inherit the parent binding once and reply only to the thread", async () => {
  const sent: string[] = [];
  const facts: any[] = [];
  const receipts: any[] = [];
  let existing = false;
  let sameAgent = true;
  let unbound = false;
  let created = 100;
  const transport = {
    botId: "44", signal: new AbortController().signal, typing: async () => {},
    inspectThread: async () => ({ parentId: "22", created }),
    resolveCommunityChannelMetadata: async () => ({ kind: "text" }),
    threadStarter: async () => "Original question",
    send: async (target: string) => { sent.push(target); return "99"; },
  };
  const ctx = { account, cfg: config, channelRuntime: {
    routing: { resolveAgentRoute({ peer, parentPeer, defaultAgentId }: any) {
      if (peer.id === "22" && unbound) {
        if (!defaultAgentId) throw new Error("Missing agent selection");
        return { agentId: defaultAgentId, matchedBy: "default" };
      }
      if (peer.id !== "22") assert.deepEqual(parentPeer, { kind: "channel", id: "22" });
      return { agentId: peer.id === "22" && !sameAgent ? "other" : "example-agent", matchedBy: "binding.peer" };
    } },
    text: { chunkText: (x: string) => [x] },
    inbound: {
      buildContext: (input: any) => { facts.push(input); return input; },
      dispatch: async (input: any) => {
        const result = await input.delivery.deliver({ text: "answer" });
        receipts.push(result.receipt);
        return result;
      },
    },
  } };
  const run = (channelId: string) => dispatchInbound(ctx, transport as any,
    { ...message, publicThread: true, channelId }, () => {}, undefined, undefined, undefined,
    { readConfig: () => config, readSession: async () => existing ? { sessionId: "existing" } : undefined } as any);
  await run("70");
  await run("71");
  const [a, b] = facts;
  assert.equal(a.route.parentSessionKey, "agent:example-agent:fluxer-for-openclaw:channel:lab-22");
  assert.notEqual(a.route.routeSessionKey, b.route.routeSessionKey);
  assert.equal(a.supplemental.thread.starterBody, "Original question");
  assert.equal(a.conversation.threadId, "70");
  assert.equal(a.conversation.parentId, "22");
  assert.deepEqual(receipts.map(r => [r.threadId, r.parts.map((p: any) => [p.threadId, p.platformMessageId, p.kind, p.replyToId])]),
    ["70", "71"].map(id => [id, [[id, "99", "text", message.id]]]));
  existing = true;
  await run("70");
  assert.equal(facts[2].route.routeSessionKey, a.route.routeSessionKey);
  assert.equal(facts[2].route.parentSessionKey, undefined);
  assert.equal(facts[2].supplemental, undefined);
  existing = false;
  sameAgent = false;
  created++;
  await run("70");
  assert.notEqual(facts[3].route.routeSessionKey, a.route.routeSessionKey);
  assert.equal(facts[3].route.parentSessionKey, undefined);
  assert.deepEqual(sent, ["70", "71", "70", "70"]);
  sameAgent = true;
  transport.inspectThread = async () => ({ parentId: "22", created, cutoff: 98 });
  await run("70");
  assert.notEqual(facts[4].route.routeSessionKey, facts[3].route.routeSessionKey);
  assert.equal(facts[4].route.parentSessionKey, undefined);
  assert.equal(facts[4].supplemental, undefined);
  transport.inspectThread = async () => ({ parentId: "80", created });
  await run("70");
  assert.equal(facts.length, 5);
  unbound = true;
  transport.inspectThread = async () => ({ parentId: "22", created });
  await run("70");
  assert.equal(facts.length, 6);
  assert.equal(facts[5].route.parentSessionKey, undefined);
  assert.equal(facts[5].supplemental.thread.starterBody, "Original question");
});

test("thread chatter skips admission reads without hiding replies or mention exemptions", async t => {
  const controller = new AbortController();
  t.after(() => controller.abort());
  const inspected: string[] = [];
  const transport = {
    botId: "44", signal: controller.signal,
    inspectThread: async (event: FluxerMessage) => { inspected.push(event.id); return undefined; },
  } as any;
  const queue = (cfg: typeof config) => createInboundQueue({ cfg, account: resolveAccount(cfg) },
    transport, () => {}, () => false);
  const enqueue = queue(config);
  const plain = { ...message, publicThread: true, channelId: "70", text: "Discussion", mentionedIds: [] };
  for (let i = 0; i < 40; i++) enqueue({ ...plain, id: String(i + 100) });
  enqueue({ ...plain, id: "200", mentionedIds: ["44"] });
  enqueue({ ...plain, id: "201", referenceId: "99", referencedAuthorId: "44" });
  await setImmediate();
  assert.deepEqual(inspected, ["200", "201"]);
  const exempt = { behavior: { requireMention: false } };
  for (const scope of [{ channels: { "22": exempt } }, { channels: { "70": exempt } },
    { categories: { "24": exempt } }, { channelTypes: { text: exempt } }, exempt]) {
    queue(labConfig({ communities: { "11": scope } }))(plain);
  }
  await setImmediate();
  assert.equal(inspected.length, 7);
});

test("ordinary admission bounds each chat before registration, frees at handoff and allows redelivery", async t => {
  const f = queuedDmFixture();
  t.after(() => { f.controller.abort(); f.waitingTurn.resolve(); });
  f.enqueue(message);
  await setImmediate();
  const ids = Array.from({ length: 64 }, (_, i) => String(600 + i));
  const warnings = () => f.events.filter(e => e === "inbound_dispatch_full");
  for (const id of ids.slice(0, -1)) f.enqueue({ ...message, id });
  assert.equal(warnings().length, 0);
  f.enqueue({ ...message, id: ids.at(-1)! });
  f.enqueue({ ...message, id: ids[0] });
  assert.equal(warnings().length, 0);
  const overflow = { ...message, id: "700" };
  f.enqueue(overflow);
  assert.equal(warnings().length, 1);
  for (let i = 0; i < 10; i++) f.enqueue(overflow);
  assert.equal(warnings().length, 1);
  f.enqueue(f.dm);
  await setImmediate();
  assert.deepEqual(f.dispatched, [message.id, f.dm.id]);
  f.waitingTurn.resolve();
  await setImmediate();
  assert.deepEqual(f.dispatched, [message.id, f.dm.id, ...ids]);
  f.enqueue(overflow);
  f.enqueue(overflow);
  await setImmediate();
  assert.deepEqual(f.dispatched, [message.id, f.dm.id, ...ids, overflow.id]);
});

test("full ordinary queue discards new live audio without starting a read; abort frees admitted clips", async t => {
  const f = queuedDmFixture();
  t.after(() => { f.controller.abort(); f.waitingTurn.resolve(); });
  const clips: string[] = [];
  const clip = (id: string) => ({ ...message, id, voiceMessage: { live: {
    admitted() { clips.push("admit:" + id); },
    discard() { clips.push("discard:" + id); },
  } } } as unknown as FluxerMessage);
  for (let i = 0; i < 63; i++) f.enqueue({ ...message, id: String(800 + i) });
  f.enqueue(clip("901"));
  f.enqueue(clip("902"));
  assert.deepEqual(clips, ["admit:901", "discard:902"]);
  f.controller.abort();
  await setImmediate();
  assert.deepEqual(clips, ["admit:901", "discard:902", "discard:901"]);
  assert.deepEqual(f.dispatched, []);
});

test("denied and failed route registrations return the whole conversation budget", async t => {
  const f = queuedDmFixture();
  t.after(() => f.controller.abort());
  const routing = f.ctx.channelRuntime.routing;
  const resolve = routing.resolveAgentRoute;
  for (const fail of [false, true]) {
    // Queue first so the fault hits asynchronous registration, not stop detection.
    for (let i = 0; i < 64; i++) f.enqueue({ ...message, id: String((fail ? 2000 : 1000) + i) });
    routing.resolveAgentRoute = (args: any) => {
      if (fail) throw new Error("routing unavailable");
      return { ...resolve(args), matchedBy: "default" };
    };
    await setImmediate();
    routing.resolveAgentRoute = resolve;
  }
  assert.deepEqual(f.dispatched, []);
  assert.equal(f.events.filter(e => e === "inbound_dispatch_failed").length, 64);
  for (let i = 0; i < 64; i++) f.enqueue({ ...message, id: String(3000 + i) });
  await setImmediate();
  assert.equal(f.dispatched.length, 64);
  assert.ok(!f.events.includes("inbound_dispatch_full"));
});
