import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ignoresQueuedImplicitReply, nativeFixture } from "./fixtures/sdk-bindings.mjs";

let root: string | undefined;
try { root = fileURLToPath(new URL("../../", import.meta.resolve("openclaw/plugin-sdk/channel-inbound"))); }
catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
}

test("Fluxer attachment grouping through native automatic, message action and routed delivery", {
  skip: !root && !process.env.OPENCLAW_SDK_ROOT, timeout: 45_000,
}, async t => {
  assert.ok(root);
  const state = await mkdtemp(join(tmpdir(), "fluxer-grouping-"));
  const env = { OPENCLAW_STATE_DIR: state, OPENCLAW_CONFIG_PATH: join(state, "openclaw.json") };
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
  const runMessageAction = await bind("message-action-runner", "runMessageAction");
  const buildThreadingToolContext = await bind("agent-runner-utils", "buildThreadingToolContext");
  const routeReply = await bind("route-reply", "routeReply");
  const { buildChannelInboundEventContext, dispatchChannelInboundTurn } = await import("openclaw/plugin-sdk/channel-inbound");
  const { resolveStableChannelMessageIngress } = await import("openclaw/plugin-sdk/channel-ingress-runtime");
  const { resolveAgentRoute } = await import("openclaw/plugin-sdk/routing");
  const { chunkText } = await import("openclaw/plugin-sdk/reply-runtime");
  const { getMediaDir } = await import("openclaw/plugin-sdk/media-runtime");
  const { setRuntimeConfigSnapshot, clearRuntimeConfigSnapshot } = await import("openclaw/plugin-sdk/runtime-config-snapshot");
  const { plugin, default: entry } = await import("../src/index.ts");
  const channel = plugin.id;
  const accountId = "lab";
  const agentId = "fixture";
  const origin = "https://grouping.fluxer.invalid";
  const gateway = "wss://grouping.fluxer.invalid/ws";
  const cfg = {
    channels: { [channel]: { accounts: { lab: {
      enabled: true, origin, token: "fixture-token", agentId,
      dm: { policy: "allowlist", allowFrom: ["40"] }, access: { channelIds: ["20"] },
      behavior: { requireMention: false, messages: { replyToMode: "first" } },
      attachments: { outbound: { maxCount: 2, maxFileBytes: 4, maxTotalBytes: 6 } },
    } } } },
    bindings: [{ agentId, match: { channel, accountId } }],
    agents: { list: [{ id: agentId, default: true, workspace: state }] },
    session: { dmScope: "per-account-channel-peer" },
    logging: { file: join(state, "fixture.log") },
  };
  await writeFile(env.OPENCLAW_CONFIG_PATH, JSON.stringify(cfg));
  const media = join(getMediaDir(), "outbound");
  await mkdir(media, { recursive: true });
  const files = await Promise.all(["one", "two", "four", "large"].map(async text => {
    const path = join(media, text + ".txt");
    await writeFile(path, text);
    return path;
  }));

  // Observe the actual host handoffs without replacing either implementation.
  const results: { method: string; messageId: string; chatId: string }[] = [];
  const capture = (method: "sendMedia" | "sendPayload") => async (ctx: any) => {
    const result = await plugin.outbound[method](ctx);
    results.push({ method, ...result });
    return result;
  };
  const registry = createEmptyPluginRegistry();
  registry.channels.push({ pluginId: channel, source: "fluxer-grouping", plugin: {
    ...plugin, outbound: { ...plugin.outbound, sendMedia: capture("sendMedia"), sendPayload: capture("sendPayload") },
  } });
  // As in the packaged DM smoke, only hosts with a final producer hook
  // can authorize an established DM from its exact session.
  const finalRouting = !["2026.11.12", "2026.12.1", "2026.12.2"].includes(version);
  if (finalRouting) {
    entry.register({ registrationMode: "full", runtime: { version }, config: cfg, registerChannel() {},
      registerTool() {}, on(hookName, handler) { registry.typedHooks.push({ pluginId: channel, hookName, handler }); } });
    const { initializeGlobalHookRunner } = await import("openclaw/plugin-sdk/hook-runtime");
    initializeGlobalHookRunner(registry);
  }
  setActivePluginRegistry(registry, "fluxer-grouping");
  setRuntimeConfigSnapshot(cfg);
  t.after(() => {
    clearRuntimeConfigSnapshot();
    setActivePluginRegistry(createEmptyPluginRegistry(), "fluxer-grouping-reset");
  });

  const posts: { target: string; parts: string[]; caption?: string; reply?: unknown }[] = [];
  let rejectAt: number | undefined;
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
    const match = /^\/api\/v1\/channels\/(20|22)(?:\/(messages|typing))?$/.exec(path);
    assert.ok(match, path);
    const [, target, operation] = match;
    if (init.method === "GET" && !operation) return Response.json(target === "22"
      ? { id: target, type: 1, recipients: [{ id: "40" }] } : { id: target, type: 0, guild_id: "30" });
    assert.equal(init.method, "POST");
    if (operation === "typing") return new Response(null, { status: 204 });
    assert.equal(operation, "messages");
    const request = new Request(url, init);
    const form = request.headers.get("content-type")?.startsWith("multipart") ? await request.formData() : undefined;
    const fields = form ? JSON.parse(form.get("payload_json")) : await request.json();
    const parts = form ? await Promise.all(fields.attachments.map(({ id }) => form.get("files[" + id + "]").text())) : [];
    posts.push({ target, parts, caption: fields.content, reply: fields.message_reference });
    if (posts.length === rejectAt) return Response.json({}, { status: 403 });
    return Response.json({ id: String(1000 + posts.length), channel_id: target });
  });

  const stop = new AbortController();
  const ready = Promise.withResolvers<void>();
  let pending: { payload: object; turn: PromiseWithResolvers<any> };
  const started = plugin.gateway.startAccount({
    cfg, accountId, account: plugin.config.resolveAccount(cfg, accountId), abortSignal: AbortSignal.any([t.signal, stop.signal]),
    getStatus: () => ({}), setStatus: status => { if (status.connected) ready.resolve(); },
    channelRuntime: { routing: { resolveAgentRoute }, text: { chunkText }, inbound: {
      ingress: { resolveStable: resolveStableChannelMessageIngress },
      buildContext: buildChannelInboundEventContext,
      async dispatch(input) {
        const { delivery } = input;
        const { turn, payload } = pending;
        let options;
        let receipt;
        let failure;
        try {
          const result = await dispatchChannelInboundTurn({
            ...input, delivery: { ...delivery, async deliver(...args) {
              try {
                receipt = await delivery.deliver(...args);
                return receipt;
              } catch (error) {
                failure = error;
                throw error;
              }
            } },
            dispatchReplyFromConfig: async ({ dispatcher, replyOptions }) => {
              options = replyOptions;
              const queuedFinal = dispatcher.sendFinalReply(payload);
              return { queuedFinal, counts: dispatcher.getQueuedCounts() };
            },
          });
          turn.resolve({ options, receipt, failure, ctx: input.ctxPayload });
          return result;
        } catch (error) { turn.reject(error); throw error; }
      },
    } },
  });
  let sequence = 100;
  const [one, two, exceedsTotal, exceedsFile] = files;
  const channelData = { fixture: { kind: "document" } };
  const presentation = { blocks: [{ type: "text", text: "details" }] };
  const caption = "caption";

  function observe() {
    const start = posts.length;
    const messageId = (index = 0) => String(1001 + start + index);
    results.length = 0;
    return { messageId, posts: () => posts.slice(start) };
  }

  async function sendAutomatic(target: string, mediaUrls: string[], structured = false) {
    const id = String(++sequence);
    const payload = { text: caption, mediaUrls, ...(structured && { channelData }) };
    pending = { payload, turn: Promise.withResolvers() };
    receive({ op: 0, t: "MESSAGE_CREATE", s: sequence, d: {
      id, channel_id: target, ...(target === "22" ? { channel_type: 1 } : { channel_type: 0, guild_id: "30" }),
      type: 0, author: { id: "40" }, content: "Send files", mentions: [],
    } });
    const { ctx, receipt, options, failure } = await pending.turn.promise;
    // The final producer may authorize a deferred DM only after the inbound turn closes.
    await setImmediate();
    const to = channel + ":" + target;
    const sessionKey = ctx.SessionKey;
    const explicitIds: string[] = [];
    const explicit = (extra = {}) => runMessageAction({
      cfg, action: "send", actionOrigin: "message-tool", agentId, sessionKey, defaultAccountId: accountId,
      requesterAccountId: accountId, requesterSenderId: ctx.SenderId,
      toolContext: { ...buildThreadingToolContext({ config: cfg, sessionCtx: ctx }), currentChatType: ctx.ChatType },
      params: { channel, target: to, message: caption, mediaUrls, replyTo: id, ...extra },
      onDeliveryResult: result => { explicitIds.push(result.messageId); },
    });
    assert.deepEqual(options?.queuedOriginReply, { source: "implicit", replyToId: id, mode: "first" });
    const route = () => routeReply({
      cfg, channel, accountId, agentId, sessionKey, replyKind: "final", to, mirror: false,
      payload: options?.prepareQueuedOriginReply?.(payload) ?? payload, implicitReply: options?.queuedOriginReply,
    });
    return { id, receipt, failure, explicit, explicitIds, route, reply: { channel_id: target, message_id: id } };
  }

  function assertHandoffs(method: string, chatId: string, ids: string[]) {
    assert.deepEqual(results, ids.map(messageId => ({ method, channel, chatId, messageId })));
  }

  try {
    await Promise.race([ready.promise, started]);
    for (const target of ["20", "22"]) {
      const dm = target === "22";
      for (const structured of [false, true]) {
        for (const count of [1, 2]) {
          await t.test([dm ? "DM" : "community", structured ? "structured" : "plain", count].join(" "), async () => {
            const parts = ["one", "two"].slice(0, count);
            const auto = observe();
            const { id, reply, receipt, failure, explicit, explicitIds, route } =
              await sendAutomatic(target, files.slice(0, count), structured);
            assert.ifError(failure);
            assert.deepEqual(auto.posts(), [{ target, parts, caption, reply }]);
            assert.deepEqual(receipt.messageIds, [auto.messageId()]);
            assert.deepEqual(receipt.receipt.parts.map(p => [p.platformMessageId, p.replyToId]), [[auto.messageId(), id]]);

            const grouped = dm || structured;
            const batches = grouped ? [parts] : parts.map(file => [file]);
            const action = observe();
            // The presentation keeps the structured message on the prepared payload path.
            const sent = await explicit(structured ? { presentation, channelData } : {});
            assert.deepEqual(action.posts(), batches.map((parts, index) => ({
              target, parts, caption: index ? undefined : structured ? "caption\n\ndetails" : caption, reply,
            })));
            const ids = batches.map((_, index) => action.messageId(index));
            assertHandoffs(grouped ? "sendPayload" : "sendMedia", target, ids);
            assert.deepEqual(explicitIds, ids);
            assert.equal(sent.payload.result.messageId, ids.at(-1));

            const deferred = observe();
            const routed = await route();
            if (dm && !finalRouting) {
              assert.equal(routed.delivered, false);
              assert.deepEqual(deferred.posts(), []);
              assert.deepEqual(results, []);
              return;
            }
            // Extended Stable and the minimum SDK don't apply queued implicit replies.
            const linked = finalRouting && !ignoresQueuedImplicitReply(version);
            assert.deepEqual(deferred.posts(), batches.map((parts, index) => ({
              target, parts, caption: index ? undefined : caption, reply: linked && !index ? reply : undefined,
            })));
            assertHandoffs(grouped ? "sendPayload" : "sendMedia", target, batches.map((_, i) => deferred.messageId(i)));
            assert.equal(routed.ok, true, routed.error);
            assert.equal(routed.delivered, true);
            assert.equal(routed.messageId, deferred.messageId(batches.length - 1));
          });
        }
      }
    }

    for (const [mediaUrls, limit] of [
      [[one, exceedsTotal], "6 bytes per message"], [[one, two, exceedsTotal], "2 attachments per message"],
    ] as const) {
      await t.test("limits apply to each upload: " + limit, async () => {
        const auto = observe();
        const { reply, receipt, failure, explicit, explicitIds, route } = await sendAutomatic("20", [...mediaUrls], true);
        assert.equal(receipt, undefined);
        assert.deepEqual(failure.deliveryResult.messageIds, [auto.messageId()], "only the notice was accepted");
        assert.deepEqual(auto.posts(), [{ target: "20", parts: [], reply,
          caption: "The attachment batch was not sent: at most " + limit + "." }]);
        const deferred = observe();
        const rejected = await route();
        assert.equal(rejected.delivered, false);
        assert.match(rejected.error, /fluxer_attachment_limit_exceeded/);
        assert.deepEqual(deferred.posts(), []);
        assert.deepEqual(results, []);

        // Raw action channelData alone does not select the prepared community path.
        const action = observe();
        await explicit({ channelData });
        assert.deepEqual(action.posts().map(post => post.parts), mediaUrls.length === 2
          ? [["one"], ["four"]] : [["one"], ["two"], ["four"]]);
        assert.deepEqual(explicitIds, mediaUrls.map((_, i) => action.messageId(i)));
      });
    }

    for (const rejectedPost of [false, true]) {
      await t.test("second file fails " + (rejectedPost ? "at Fluxer" : "before upload"), async () => {
        const { explicit, explicitIds, route } = await sendAutomatic("20", [one, rejectedPost ? two : exceedsFile]);
        const reason = rejectedPost ? /fluxer_attachment_permission_denied/ : /fluxer_attachment_limit_exceeded/;
        for (const path of ["action", "route"]) {
          const attempt = observe();
          if (rejectedPost) rejectAt = posts.length + 2;
          if (path === "action") {
            await assert.rejects(explicit(), reason);
            assert.deepEqual(explicitIds, [attempt.messageId()]);
          } else {
            const partial = await route();
            assert.match(partial.error, reason);
            assert.equal(partial.ok, false);
            assert.equal(partial.delivered, true);
            assert.equal(partial.messageId, attempt.messageId());
          }
          assert.deepEqual(attempt.posts().map(post => post.parts), rejectedPost ? [["one"], ["two"]] : [["one"]]);
          assertHandoffs("sendMedia", "20", [attempt.messageId()]);
        }
      });
    }
  } finally {
    stop.abort();
    await started;
  }
});
