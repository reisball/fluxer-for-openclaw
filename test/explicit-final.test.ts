import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { nativeFixture } from "./fixtures/sdk-bindings.mjs";

let root: string | undefined;
try { root = fileURLToPath(new URL("../../", import.meta.resolve("openclaw/plugin-sdk/channel-inbound"))); }
catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
}

test("explicit finals: native message tool through the Fluxer gateway with simulated I/O", {
  skip: !root && !process.env.OPENCLAW_SDK_ROOT, timeout: 60_000,
}, async t => {
  assert.ok(root);
  const state = await mkdtemp(join(tmpdir(), "fluxer-final-"));
  const env = { OPENCLAW_STATE_DIR: state, OPENCLAW_LOG_LEVEL: "", OPENCLAW_CONFIG_PATH: join(state, "openclaw.json") };
  const old = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(async () => {
    for (const key of Object.keys(env)) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
    await rm(state, { recursive: true, force: true });
  });
  const bind = await nativeFixture(root);
  const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const setActivePluginRegistry = await bind("runtime", "setActivePluginRegistry");
  const createEmptyPluginRegistry = await bind("registry-empty", "createEmptyPluginRegistry");
  const buildThreadingToolContext = await bind("agent-runner-utils", "buildThreadingToolContext");
  const { buildChannelInboundEventContext, dispatchChannelInboundTurn } = await import("openclaw/plugin-sdk/channel-inbound");
  const { resolveStableChannelMessageIngress } = await import("openclaw/plugin-sdk/channel-ingress-runtime");
  const { resolveAgentRoute } = await import("openclaw/plugin-sdk/routing");
  const { chunkText } = await import("openclaw/plugin-sdk/reply-runtime");
  const { setRuntimeConfigSnapshot, clearRuntimeConfigSnapshot } = await import("openclaw/plugin-sdk/runtime-config-snapshot");
  const { plugin, default: entry } = await import("../src/index.ts");
  const channel = plugin.id;
  const accountId = "lab";
  const agentId = "fixture";
  const origin = "https://final.fluxer.invalid";
  const gateway = "wss://final.fluxer.invalid/ws";
  const cfg = {
    channels: { [channel]: { accounts: { lab: {
      enabled: true, origin, token: "fixture-token", agentId,
      dm: { policy: "allowlist", allowFrom: ["40"] }, access: { channelIds: ["20", "21"] },
      behavior: {
        requireMention: false, messages: { replyToMode: "off" },
        streaming: { mode: "progress", progress: { toolProgress: true } },
        statusCard: { summary: { enabled: true, placement: "append" } },
      },
    } } } },
    bindings: [{ agentId, match: { channel, accountId } }],
    agents: { list: [{ id: agentId, default: true, workspace: state }] },
    messages: { visibleReplies: "message_tool" },
    session: { dmScope: "per-account-channel-peer" },
    logging: { level: "silent", file: join(state, "fixture.log") },
  };
  await writeFile(env.OPENCLAW_CONFIG_PATH, JSON.stringify(cfg));
  const registry = createEmptyPluginRegistry();
  registry.channels.push({ pluginId: channel, source: "fluxer-final", plugin });
  // As in the packaged DM smoke, only hosts with a final producer hook
  // can authorize an established DM from its exact session.
  const finalRouting = !["2026.11.12", "2026.12.1", "2026.12.2"].includes(version);
  if (finalRouting) {
    entry.register({ registrationMode: "full", runtime: { version }, config: cfg, registerChannel() {},
      registerTool() {}, on(hookName, handler) { registry.typedHooks.push({ pluginId: channel, hookName, handler }); } });
    const { initializeGlobalHookRunner } = await import("openclaw/plugin-sdk/hook-runtime");
    initializeGlobalHookRunner(registry);
  }
  setActivePluginRegistry(registry, "fluxer-final");
  setRuntimeConfigSnapshot(cfg);
  t.after(() => {
    clearRuntimeConfigSnapshot();
    setActivePluginRegistry(createEmptyPluginRegistry(), "fluxer-final-reset");
  });

  const createOpenClawToolsAsync = await bind("openclaw-tools", "createOpenClawToolsAsync");
  const mint = await bind("message-action-turn-capability", "mintMessageActionTurnCapability");
  const revoke = await bind("message-action-turn-capability", "revokeMessageActionTurnCapability");
  const writes: { target: string; method: string; id: string; text?: string; rejected: boolean }[] = [];
  let rejectAt = -1;
  let receive: (frame: object) => void;
  const ws = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = ws; });
  globalThis.WebSocket = class extends EventEmitter {
    readyState = 1;
    constructor(url: string) {
      super();
      assert.equal(url, gateway + "?v=1&encoding=json");
      receive = frame => { this.emit("message", JSON.stringify(frame)); };
      queueMicrotask(() => this.emit("message", JSON.stringify({ op: 0, t: "READY",
        d: { user: { id: "99", bot: true }, session_id: "fixture", guilds: [] } })));
    }
    close() { this.readyState = 3; }
  } as unknown as typeof WebSocket;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(new URL(url).origin, origin);
    const path = new URL(url).pathname;
    if (path === "/.well-known/fluxer") return Response.json({ endpoints: { api_public: origin + "/api", gateway } });
    if (path === "/api/v1/gateway/bot") return Response.json({ url: gateway, shards: 1 });
    const match = /^\/api\/v1\/channels\/(20|21|22)(?:\/(messages|typing)(?:\/(\d+))?)?$/.exec(path);
    assert.ok(match, path);
    const [, target, operation] = match;
    if (init.method === "GET" && !operation) return Response.json(target === "22"
      ? { id: target, type: 1, recipients: [{ id: "40" }] } : { id: target, type: 0, guild_id: "30" });

    if (operation === "typing") return new Response(null, { status: 204 });
    const text = init.method === "DELETE" ? undefined : (await new Request(url, init).json()).content;
    const id = match[3] ?? String(1000 + writes.length);
    const rejected = writes.length === rejectAt;
    writes.push({ target, method: init.method!, id, text, rejected });
    if (rejected) return Response.json({}, { status: 403 });
    return init.method === "DELETE" ? new Response(null, { status: 204 }) : Response.json({ id, channel_id: target });
  });

  // Replace model generation, not message.execute, the reply operation or delivery.
  // Mirror the runner's early listener (message-tool-only) and separately exercise
  // its possible later observation at settlement. This is not a full agent run.
  type Scenario = "sequence" | "single" | "other" | "partial" | "failed" | "suppressed" | "automatic" | "parallel";
  type Turn = { scenario: Scenario; done: PromiseWithResolvers<() => void> };
  const turns = new Map<string, Turn>();
  const bothStarted = Promise.withResolvers<void>();
  const firstDelivered = Promise.withResolvers<void>();
  const stop = new AbortController();
  const ready = Promise.withResolvers<void>();
  const started = plugin.gateway.startAccount({
    cfg, accountId, account: plugin.config.resolveAccount(cfg, accountId), abortSignal: AbortSignal.any([t.signal, stop.signal]),
    getStatus: () => ({}), setStatus: status => { if (status.connected) ready.resolve(); },
    channelRuntime: { routing: { resolveAgentRoute }, text: { chunkText }, inbound: {
      ingress: { resolveStable: resolveStableChannelMessageIngress },
      buildContext: buildChannelInboundEventContext,
      async dispatch(input) {
        const p = input.ctxPayload;
        const { scenario, done } = turns.get(p.MessageSid)!;
        const target = p.NativeChannelId;
        const only = cfg.messages.visibleReplies === "message_tool";
        const confirmed = ["single", "sequence", "parallel"].includes(scenario);
        const start = writes.length;
        const local = () => writes.slice(start).filter(row => row.target === target);
        const removed = () => local().filter(row => row.method === "DELETE").map(row => row.id);
        const observed: unknown[][] = [];
        let card: string;
        let failure: unknown;
        try {
          const result = await dispatchChannelInboundTurn({
            ...input,
            replyOptions: { ...input.replyOptions, onObservedReplyDelivery(...args) {
              observed.push(args);
              return input.replyOptions.onObservedReplyDelivery?.(...args);
            } },
            async replyResolver(_ctx, options) {
              const runId = "fixture-" + p.MessageSid;
              const operation = options.replyOperation;
              const sessionId = operation.sessionId;
              const unsubscribe = operation.onSourceReplyDelivered(() => {
                if (options.sourceReplyDeliveryMode === "message_tool_only") void options.onObservedReplyDelivery?.();
              });
              const toolContext = { ...buildThreadingToolContext({ config: cfg, sessionCtx: p }), currentChatType: p.ChatType };
              const token = mint({ agentId, sessionId, sessionKey: p.SessionKey, runId,
                requesterAccountId: p.AccountId, requesterSenderId: p.SenderId, toolContext });
              try {
                assert.equal(options.sourceReplyDeliveryMode, only ? "message_tool_only" : "automatic");
                await options.onPreparedAgentRunStart({ runId });
                await options.onItemEvent({
                  itemId: "tool:probe", toolCallId: "probe", kind: "tool", name: "read",
                  phase: "start", status: "running",
                });
                await setImmediate();
                assert.match(local()[0].text!, /read/i);
                card = local()[0].id;
                const message = (await createOpenClawToolsAsync({
                  config: cfg, disablePluginTools: true, workspaceDir: state, runId, sessionId,
                  agentSessionKey: p.SessionKey, runSessionKey: p.SessionKey, requesterAgentIdOverride: agentId,
                  agentChannel: channel, agentAccountId: p.AccountId, agentTo: p.OriginatingTo,
                  replyToMode: toolContext.replyToMode,
                  currentChannelId: toolContext.currentChannelId, currentMessageId: toolContext.currentMessageId,
                  currentChatType: p.ChatType, requesterSenderId: p.SenderId, messageActionTurnCapability: token,
                  sourceReplyDeliveryMode: options.sourceReplyDeliveryMode,
                })).find(tool => tool.name === "message");
                const send = (to: string, text: string, final = true) => message.execute(runId + "-" + final,
                  { action: "send", channel, target: channel + ":" + to, message: text, final });
                if (scenario === "parallel") {
                  if (target === "22") {
                    bothStarted.resolve();
                    await firstDelivered.promise;
                  } else await bothStarted.promise;
                }
                if (scenario === "sequence") await send(target, "Intermediate", false);
                assert.deepEqual(removed(), []);
                assert.deepEqual(observed, []);
                assert.equal(operation.sourceReplyDelivered, false);
                if (confirmed) await send(target, "Final");
                if (scenario === "other") {
                  await send("21", "Elsewhere");
                  assert.deepEqual(writes.slice(start).filter(w => w.target === "21").map(w => w.text), ["Elsewhere"]);
                }
                if (scenario === "failed" || scenario === "partial") {
                  const partial = scenario === "partial";
                  rejectAt = writes.length + Number(partial);
                  // The host can either reject or return partial delivery facts.
                  try { await send(target, partial ? "X".repeat(4000) : "Failed"); }
                  catch (error) { assert.match(String(error), /fluxer_send_unconfirmed|CHANNEL_PARTIAL_DELIVERY/); }
                  finally { rejectAt = -1; }
                  assert.deepEqual(local().slice(1).map(w => w.rejected), partial ? [false, true] : [true]);
                }
                assert.equal(operation.sourceReplyDelivered, confirmed);
                assert.deepEqual(observed, only && confirmed ? [[]] : []);
                if (confirmed && !only) await options.onObservedReplyDelivery();
                await setImmediate();
                assert.deepEqual(removed(), confirmed ? [card] : [], "retire only the observed source card before resolver return");
                if (confirmed) {
                  // Force a late callback, not a claim about normal model timing.
                  await options.onItemEvent({ itemId: "tool:late", toolCallId: "late", kind: "tool",
                    name: "exec", phase: "start", status: "running" });
                }
                if (scenario === "automatic" || scenario === "suppressed") return { text: "Automatic" };
              } catch (error) {
                failure = error;
                throw error;
              } finally {
                if (scenario === "parallel" && target === "20") firstDelivered.resolve();
                unsubscribe();
                revoke(token);
              }
            },
          });
          if (failure) throw failure;
          done.resolve(() => {
            assert.deepEqual(removed(), [card!]);
            assert.deepEqual(observed, confirmed ? [[]] : []);
            const reply = scenario === "automatic";
            assert.equal(result.dispatchResult.settledReceipt.counts.final.delivered, Number(reply));
            const visible = local().filter(w => w.method === "POST" && !w.rejected && w.id !== card);
            if (scenario === "partial") {
              assert.equal(visible.length, 1);
              assert.match(visible[0].text!, /^X+$/);
            } else {
              assert.deepEqual(visible.map(w => w.text), scenario === "sequence" ? ["Intermediate", "Final"]
                : confirmed ? ["Final"] : reply ? ["Automatic"] : []);
            }
            const edits = local().filter(w => w.method === "PATCH");
            assert.deepEqual(edits.map(w => w.id), reply ? [visible[0].id] : []);
            if (reply) assert.match(edits[0].text!, /^Automatic\n\n⏱️ .* · 1 call$/);
          });
          return result;
        } catch (error) { done.reject(error); throw error; }
      },
    } },
  });
  let sequence = 100;
  async function run(target: string, scenario: Scenario) {
    const id = String(++sequence);
    const done = Promise.withResolvers<() => void>();
    turns.set(id, { scenario, done });
    receive({ op: 0, t: "MESSAGE_CREATE", s: sequence, d: {
      id, channel_id: target, ...(target === "22" ? { channel_type: 1 } : { channel_type: 0, guild_id: "30" }),
      type: 0, author: { id: "40" }, content: "Send", mentions: [],
    } });
    const verify = await done.promise;
    await setImmediate();
    verify();
  }
  try {
    await ready.promise;
    for (const mode of ["message_tool", "automatic"]) {
      cfg.messages.visibleReplies = mode;
      setRuntimeConfigSnapshot(cfg);
      await writeFile(env.OPENCLAW_CONFIG_PATH, JSON.stringify(cfg));
      const scenarios: Scenario[] = ["sequence", "single"];
      if (mode === "message_tool") scenarios.push("other", "failed", "partial", "suppressed");
      else scenarios.push("automatic");
      for (const target of ["20", "22"]) {
        for (const scenario of scenarios) await t.test([mode, target, scenario].join(" "), () => run(target, scenario));
      }
      if (mode === "message_tool") {
        await t.test("concurrent community and DM", () => Promise.all([run("20", "parallel"), run("22", "parallel")]));
      }
    }
  } finally {
    stop.abort();
    await started;
  }
});
