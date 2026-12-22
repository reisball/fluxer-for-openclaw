import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { nativeFixture } from "./fixtures/sdk-bindings.mjs";

let sdkEntry: string | undefined;
try {
  sdkEntry = import.meta.resolve("openclaw/plugin-sdk/channel-inbound");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
}

test("native progress dispatch keeps cards separate from source reply delivery", {
  skip: !sdkEntry && !process.env.OPENCLAW_SDK_ROOT && "Requires an installed OpenClaw peer SDK",
  timeout: 30_000,
}, async t => {
  assert.ok(sdkEntry);
  const stateDir = await mkdtemp(join(tmpdir(), "fluxer-progress-"));
  const env = {
    OPENCLAW_STATE_DIR: stateDir,
    OPENCLAW_CONFIG_PATH: join(stateDir, "openclaw.json"),
    OPENCLAW_AGENT_DIR: join(stateDir, "agent"),
    OPENCLAW_LOG_LEVEL: "", // Do not let an inherited override re-enable file logging.
  };
  const oldEnv = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(async () => {
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(stateDir, { recursive: true, force: true });
  });
  t.mock.method(globalThis, "fetch", async () => assert.fail("Unexpected network request"));

  const bind = await nativeFixture(fileURLToPath(new URL("../../", sdkEntry)));
  const setActivePluginRegistry = await bind("runtime", "setActivePluginRegistry");
  const createEmptyPluginRegistry = await bind("registry-empty", "createEmptyPluginRegistry");
  const { buildChannelInboundEventContext, dispatchChannelInboundTurn } = await import("openclaw/plugin-sdk/channel-inbound");
  const { resolveAgentRoute } = await import("openclaw/plugin-sdk/routing");
  const { chunkText } = await import("openclaw/plugin-sdk/reply-runtime");
  const { setRuntimeConfigSnapshot, clearRuntimeConfigSnapshot } = await import("openclaw/plugin-sdk/runtime-config-snapshot");
  const { waitingSupport } = await import("../src/waiting-progress.ts");
  const handlers = new Set<(event: any) => void>();
  const events: import("../src/waiting-progress.ts").ProgressEvents = { onAgentEvent(fn) {
    handlers.add(fn);
    return () => { handlers.delete(fn); };
  } };
  await t.test("a pause helper alone cannot enable waits without execution source IDs", async () => {
    for (const version of [undefined, "unknown", "2026.11.33", "2026.12.6", "2026.12.11"]) {
      assert.equal(await waitingSupport(events, version), undefined, String(version));
    }
  });
  const { version } = JSON.parse(await readFile(new URL("../../package.json", sdkEntry), "utf8"));
  const support = await waitingSupport(events, version);
  if (/^2026\.12\.(?:1[2-9]|[23]\d)\b/.test(version)) {
    assert.ok(support);
    assert.ok(await waitingSupport(events, "2026.12.12-beta.1"));
    assert.ok(await waitingSupport(events, "2026.12.12"));
  }
  const { plugin } = await import("../src/index.ts");
  const { dispatchInbound, resolveAccount } = await import("../src/channel.ts");
  const channel = plugin.id;
  const registry = createEmptyPluginRegistry();
  registry.channels.push({ pluginId: channel, plugin, source: "fluxer-progress-fixture" });
  setActivePluginRegistry(registry, "fluxer-progress-fixture");
  t.after(() => {
    clearRuntimeConfigSnapshot();
    setActivePluginRegistry(createEmptyPluginRegistry(), "fluxer-progress-reset");
  });

  for (const [index, [scope, delivery, scenario, placement]] of ([
    ["DM", "automatic", "progress"],
    ["DM", "message_tool_only", "progress"],
    ["community", "automatic", "progress"],
    ["community", "message_tool_only", "progress"],
    ["DM", "automatic", "off"],
    ["DM", "message_tool_only", "off"],
    ["community", "automatic", "off"],
    ["community", "message_tool_only", "off"],
    ["DM", "message_tool_only", "partial"],
    ["DM", "message_tool_only", "block"],
    ["DM", "message_tool_only", "denied"],
    ["community", "message_tool_only", "optional"],
    ["community", "message_tool_only", "ambient"],
    ["DM", "message_tool_only", "yield"],
    ["community", "automatic", "final-after-yield"],
    ["community", "message_tool_only", "yield"],
    ...(["DM", "community"] as const).flatMap(scope =>
      (["append", "reply"] as const).flatMap(placement =>
        ([
          [scope, "automatic", "confirmed", placement],
          [scope, "automatic", "empty", placement],
          [scope, "message_tool_only", "unbound", placement],
        ] as const))),
  ] as const).entries()) {
    await t.test([scope, delivery, scenario, placement].filter(Boolean).join(" "), async () => {
      const id = String(101 + index);
      const direct = scope === "DM";
      const explicit = delivery === "message_tool_only";
      const unmentioned = scenario === "ambient" || scenario === "optional";
      const silent = unmentioned || scenario === "denied";
      const local = ["off", "partial", "block"].includes(scenario) ? { streaming: { mode: scenario } } : {};
      const channelId = direct ? "22" : "20";
      const cfg = {
        channels: { [channel]: {
          behavior: {
            requireMention: false,
            streaming: { mode: "progress", progress: { toolProgress: true, commentary: true } },
            statusCard: { summary: placement ? { enabled: true, placement } : { enabled: false } },
          },
          dm: { behavior: { messages: { replyToMode: "off" } } },
          accounts: { fixture: {
            enabled: true, origin: "https://fixture.fluxer.invalid", token: "fixture-token",
            access: { communityIds: ["30"] },
            dm: { policy: "allowlist", allowFrom: ["40"], behavior: local },
            communities: { "30": { channels: { "20": { behavior: local } } } },
          } },
        } },
        messages: { visibleReplies: explicit ? "message_tool" : "automatic" },
        ...(scenario === "denied" && { session: { sendPolicy: { default: "deny" } } }),
        agents: { defaults: { silentReply: { group: "allow" } }, list: [{ id: "fixture", default: true, workspace: stateDir }] },
        bindings: [{ agentId: "fixture", match: { channel, accountId: "fixture" } }],
        // Core's asynchronous file logger can recreate fixture.log during rm.
        // Keep console diagnostics, but never queue writes to the disposable state.
        logging: { level: "silent", file: join(stateDir, "fixture.log") },
      };
      await writeFile(env.OPENCLAW_CONFIG_PATH, JSON.stringify(cfg));
      setRuntimeConfigSnapshot(cfg);
      const posts: Array<{ target: string; text: string; silent: boolean }> = [];
      const deletes: string[][] = [];
      const edits: string[] = [];
      const summaries: { method: string; target: string; id?: string; text: string }[] = [];
      let sessionKey: string | undefined;
      const emit = (runId: string, data: object, source?: string) => {
        const event = { stream: "lifecycle", runId, data, sessionKey };
        if (source) Object.defineProperty(event, "execSourceRunId", { value: source });
        for (const fn of handlers) fn(event);
      };
      const transport = {
        async editText(target: string, receipt: string, text: string) {
          if (placement && receipt !== "201") {
            summaries.push({ method: "append", target, id: receipt, text });
            return;
          }
          assert.deepEqual([target, receipt], [channelId, "201"]);
          edits.push(text);
        },
        botId: "90", signal: new AbortController().signal,
        async typing() {},
        async send(target: string, text: string, _reply?: string, options?: { silent?: boolean }) {
          if (placement && options?.silent && posts.length) {
            summaries.push({ method: "reply", target, id: _reply, text });
          }
          posts.push({ target, text, silent: !!options?.silent });
          return String(200 + posts.length);
        },
        async deleteMessage(target: string, receipt: string) { deletes.push([target, receipt]); },
      };
      const modes: unknown[] = [];
      let live = 0;
      await dispatchInbound({
        cfg, account: resolveAccount(cfg, {}, "fixture"),
        channelRuntime: {
          routing: { resolveAgentRoute }, text: { chunkText },
          inbound: {
            ingress: { resolveStable: async () => ({ ingress: { admission: "dispatch" } }) },
            buildContext: buildChannelInboundEventContext,
            dispatch: (input: Parameters<typeof dispatchChannelInboundTurn>[0]) => dispatchChannelInboundTurn({
              ...input,
              ...(scenario === "ambient" && { ctxPayload: { ...input.ctxPayload, InboundEventKind: "room_event" } }),
              // Only replace generation. Invoke the callbacks Core gives the
              // resolver, never the unfiltered adapter callbacks on input.
              async replyResolver(_ctx, options) {
                modes.push(options?.sourceReplyDeliveryMode);
                await options?.onPreparedAgentRunStart?.({ runId: id });
                await options?.onPartialReply?.({ text: "Private reasoning", isReasoning: true });
                await options?.onItemEvent?.({
                  itemId: "tool:probe", toolCallId: "probe", kind: "tool", name: "read",
                  phase: "start", status: "running",
                });
                await setImmediate();
                live = posts.length;
                // Stand in for a send by the message tool. The resolver's
                // return value must not also be delivered to this chat.
                if (scenario === "yield" || scenario === "final-after-yield" || placement) {
                  sessionKey = _ctx.SessionKey;
                  emit(id, { phase: "end", executionSettled: true, yielded: true,
                    stopReason: "end_turn", livenessState: "paused" });
                  if (scenario === "yield" || scenario === "unbound" || scenario === "empty") return;
                }
                if (silent) return;
                if (explicit) await transport.send(channelId, "Answer");
                return { text: explicit ? "Private return" : "Answer" };
              },
            }),
          },
        },
      }, transport as unknown as Parameters<typeof dispatchInbound>[1], {
        id, channelId, senderId: "40", senderIsBot: false,
        ...(direct ? { scope: "direct" as const, text: "Please reply", mentionedIds: [] }
          : unmentioned ? { guildId: "30", text: "Background", mentionedIds: [] }
          : { guildId: "30", text: "<@90> Please reply", mentionedIds: ["90"] }),
      }, () => {}, undefined, undefined, name => ({ label: name }), { waiting: support });
      assert.deepEqual(modes, [delivery]);
      if (placement) {
        if (scenario === "confirmed") {
          // A pause signal does not override an actual final in this dispatch.
          assert.equal(posts[1].text, "Answer");
          assert.equal(summaries.length, 1);
          const [summary] = summaries;
          assert.deepEqual([summary.method, summary.target, summary.id], [placement, channelId, "202"]);
          assert.match(summary.text, placement === "append" ? /^Answer\n\n⏱️ .* · 1 call$/ : /^⏱️ .* · 1 call$/);
        } else {
          // Automatic mode may produce a host fallback for an empty resolver.
          // It is not a confirmed assistant answer. Message-tool mode below
          // deliberately keeps the original dispatch free of visible answers.
          const fallback = scenario === "empty" && posts.length > 1;
          if (fallback) {
            assert.equal(posts.length, 2);
            assert.equal(posts[1].silent, false);
            assert.equal(handlers.size, 0);
          }
          // A different dispatch can post in the same chat. Its message ID
          // is not a receipt for the retained card, even across two waits.
          if (support && !fallback) {
            assert.equal(posts.length, 1);
            assert.match(edits.at(-1)!, /Waiting for background work/);
            emit("first", { phase: "start" }, id);
            await setImmediate();
            emit("first", { phase: "end", executionSettled: true, yielded: true,
              stopReason: "end_turn", livenessState: "paused" });
            await setImmediate();
            assert.match(edits.at(-1)!, /Waiting for background work/);
            assert.deepEqual(deletes, []);
            emit("last", { phase: "start" }, "first");
            await setImmediate();
            assert.match(edits.at(-1)!, /Continuing background work/);
            await transport.send(channelId, "Other answer");
            assert.deepEqual(deletes, []);
            emit("last", { phase: "end", executionSettled: true });
            emit("last", { phase: "end", executionSettled: true });
            await setImmediate();
          }
          assert.deepEqual(summaries, []);
          assert.ok(posts.every(post => !post.text.includes("⏱️")));
          assert.ok(edits.every(text => !text.includes("⏱️")));
        }
        assert.equal(handlers.size, 0);
        assert.deepEqual(deletes, [[channelId, "201"]]);
        return;
      }
      if (scenario === "yield") {
        assert.equal(live, 1);
        assert.equal(posts.length, 1);
        assert.equal(posts[0].silent, true);
        if (support) {
          assert.deepEqual(deletes, []);
          assert.match(edits[0], /Waiting for background work/);
          emit("resume", { phase: "start" }, id);
          await setImmediate();
          assert.match(edits[1], /Continuing background work/);
          emit("resume", { phase: "end", executionSettled: true });
          await setImmediate();
        } else assert.deepEqual(edits, []);
        assert.equal(handlers.size, 0);
        assert.deepEqual(deletes, [[channelId, "201"]]);
        return;
      }
      assert.deepEqual(posts.filter(p => !p.silent), silent ? [] : [{ target: channelId, text: "Answer", silent: false }]);
      if (scenario === "final-after-yield") {
        assert.deepEqual(edits, []);
        assert.equal(handlers.size, 0);
      }
      if (scenario !== "progress" && scenario !== "final-after-yield") {
        assert.equal(live, 0);
        assert.deepEqual(posts.filter(p => p.silent), []);
        assert.deepEqual(deletes, []);
        return;
      }
      assert.equal(live, 1, "expected a card before the final reply");
      assert.equal(posts.length, 2);
      assert.equal(posts[0].target, channelId);
      assert.doesNotMatch(posts[0].text, /private/i);
      assert.match(posts[0].text, /read/i);
      assert.deepEqual(deletes, [[channelId, "201"]]);
    });
  }

  // Exercise the real inbound dispatcher, including the two modifying hooks.
  // Inspect *every* provider write, not just the message left after cleanup.
  const { initializeGlobalHookRunner, resetGlobalHookRunner } = await import("openclaw/plugin-sdk/hook-runtime");
  const { default: entry } = await import("../src/index.ts");
  t.after(() => resetGlobalHookRunner());
  const ownHooks: any[] = [];
  entry.register({ registrationMode: "full", runtime: { version }, config: {}, registerChannel() {},
    registerTool() {}, on(hookName, handler) { ownHooks.push({ pluginId: channel, hookName, handler }); } });
  assert.ok(ownHooks.some(h => h.hookName === "reply_payload_sending"));
  let nextId = 400;
  for (const direct of [true, false]) for (const mode of ["partial", "block", "progress", "off"]) {
    for (const [hook, decision, full] of [
      ["none", "allow", false],
      ["none", "allow", true],
      ...["reply_payload_sending", "message_sending"].flatMap(hook =>
        ["allow", "rewrite", "cancel"].map(decision => [hook, decision, true] as const)),
      ["reply_payload_sending", "rewrite", false],
      ["message_sending", "activity", true],
    ] as const) {
      await t.test([direct ? "DM" : "community", mode, hook, decision, full ? "full" : "channel"].join(" "), async () => {
        const id = String(nextId++);
        const channelId = direct ? "22" : "20";
        const activity = decision === "activity";
        const cfg = {
          channels: { [channel]: {
            behavior: { requireMention: false, messages: { replyToMode: "first" },
              streaming: { mode, progress: { toolProgress: true }, preview: { toolProgress: activity, chunk: { minChars: 1, maxChars: 6 } } },
              statusCard: { summary: { enabled: false } } },
            accounts: { fixture: { enabled: true, origin: "https://fixture.fluxer.invalid", token: "fixture-token",
              access: { communityIds: ["30"] }, dm: { policy: "allowlist", allowFrom: ["40"] } } },
          } },
          messages: { visibleReplies: "automatic" },
          agents: { list: [{ id: "fixture", default: true, workspace: stateDir }] },
          bindings: [{ agentId: "fixture", match: { channel, accountId: "fixture" } }],
          logging: { level: "silent", file: join(stateDir, "fixture.log") },
        };
        await writeFile(env.OPENCLAW_CONFIG_PATH, JSON.stringify(cfg));
        setRuntimeConfigSnapshot(cfg);
        const trace: string[] = [];
        const original = "Before filter";
        const typedHooks = full ? [...ownHooks] : [];
        if (hook !== "none") typedHooks.push({
          pluginId: "filter", hookName: hook,
          async handler(event: any) {
            await setImmediate();
            // Core may try a separate no-answer fallback after cancellation.
            if ((event.payload?.text ?? event.content) === original) trace.push("filter");
            if (decision === "cancel") return { cancel: true };
            if (decision === "rewrite" || activity) return hook === "message_sending"
              ? { content: "After" } : { payload: { ...event.payload, text: "After" } };
          },
        });
        initializeGlobalHookRunner({ ...registry, typedHooks });
        const refs: (string | undefined)[] = [];
        const transport = {
          botId: "90", signal: new AbortController().signal, async typing() {},
          async send(target: string, text: string, ref?: string) {
            trace.push("post:" + text);
            refs.push(ref);
            assert.equal(target, channelId);
            return "201";
          },
          async editText(_target: string, _receipt: string, text: string) { trace.push("edit:" + text); },
          async deleteMessage() { trace.push("delete"); },
        };
        await dispatchInbound({
          cfg, account: resolveAccount(cfg, {}, "fixture"),
          channelRuntime: { routing: { resolveAgentRoute }, text: { chunkText },
            inbound: {
              ingress: { resolveStable: async () => ({ ingress: { admission: "dispatch" } }) },
              buildContext: buildChannelInboundEventContext,
              dispatch: (input: Parameters<typeof dispatchChannelInboundTurn>[0]) => dispatchChannelInboundTurn({
                ...input,
                async replyResolver(_ctx, options) {
                  await options?.onPreparedAgentRunStart?.({ runId: id });
                  if (activity) {
                    await options?.onItemEvent?.({
                      itemId: "tool:probe", toolCallId: "probe", kind: "tool", name: "read",
                      phase: "start", status: "running",
                    });
                    await setImmediate();
                  }
                  await options?.onPartialReply?.({ text: original });
                  await setImmediate();
                  trace.push("final");
                  return { text: original };
                },
              }),
            },
          },
        }, transport as unknown as Parameters<typeof dispatchInbound>[1], {
          id, channelId, senderId: "40", senderIsBot: false,
          ...(direct ? { scope: "direct" as const, text: "Please reply", mentionedIds: [] }
            : { guildId: "30", text: "<@90> Please reply", mentionedIds: ["90"] }),
        }, () => {}, undefined, undefined, name => ({ label: name }));
        if (activity && mode !== "off") {
          assert.match(trace[0], /^post:.*read/is);
          assert.doesNotMatch(trace[0], /Before/);
          assert.deepEqual(trace.slice(1), mode === "progress"
            ? ["final", "filter", "post:After", "delete"]
            : ["final", "filter", "edit:After"]);
          if (mode === "progress") {
            assert.deepEqual(refs, [undefined, id]);
            return;
          }
        } else if (!typedHooks.length && (mode === "partial" || mode === "block")) {
          assert.deepEqual(trace, mode === "partial" ? ["post:" + original, "final"]
            : ["post:Before", "final", "edit:" + original]);
        } else {
          assert.deepEqual(trace, ["final", ...(hook === "none" ? [] : ["filter"]),
            ...(decision === "cancel" ? [] : ["post:" + (decision === "rewrite" || activity ? "After" : original)])]);
        }
        assert.deepEqual(refs, decision === "cancel" ? [] : [id]);
      });
    }
  }
});
