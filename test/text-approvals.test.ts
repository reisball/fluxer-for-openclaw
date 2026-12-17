import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { nativeFixture } from "./fixtures/sdk-bindings.mjs";
import { createInboundQueue, loadFluxerStopDetector, resolveAccount } from "../src/channel.ts";
import { channel } from "../src/identity.ts";
import type { FluxerMessage, Transport } from "../src/transport.ts";

let sdkRoot: string | undefined;
try {
  sdkRoot = fileURLToPath(new URL("../../", import.meta.resolve("openclaw/plugin-sdk/channel-inbound")));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
}

test("native Fluxer text approvals", {
  skip: !sdkRoot && !process.env.OPENCLAW_SDK_ROOT && "Requires an installed OpenClaw peer SDK",
  timeout: 30_000,
}, async t => {
  assert.ok(sdkRoot);
  const dir = await mkdtemp(join(tmpdir(), "fluxer-approval-"));
  const env = {
    OPENCLAW_STATE_DIR: dir, OPENCLAW_CONFIG_PATH: join(dir, "openclaw.json"), FLUXER_BOT_TOKEN: "fixture",
  };
  const previous = { ...process.env };
  Object.assign(process.env, env);
  t.after(async () => {
    for (const key of Object.keys(env)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const cfg = {
    channels: { [channel]: { enabled: true, origin: "https://fluxer.invalid", agentId: "fixture",
      requireMention: true, dmPolicy: "allowlist", allowFrom: ["33"] } },
    agents: { list: [{ id: "fixture", default: true, workspace: dir }] },
    bindings: [{ agentId: "fixture", match: { channel, accountId: "default" } }],
    commands: { text: true, allowFrom: { [channel]: ["33", "34"] }, ownerAllowFrom: [channel + ":33"] },
    logging: { file: join(dir, "fixture.log") },
  };
  await writeFile(env.OPENCLAW_CONFIG_PATH, JSON.stringify(cfg));
  const bind = await nativeFixture(sdkRoot);
  const { version } = JSON.parse(await readFile(join(sdkRoot, "package.json"), "utf8"));
  // Both November fixtures omit the conversation ID required for a safe decision.
  const legacy = ["2026.11.12", "2026.11.33"].includes(version);
  const setRegistry = await bind("runtime", "setActivePluginRegistry");
  const empty = await bind("registry-empty", "createEmptyPluginRegistry");
  const withGateway = await bind("approval-gateway-runtime-context", "withGatewayNativeApprovalRuntime");
  const { plugin } = await import("../src/index.ts");
  const { setRuntimeConfigSnapshot, clearRuntimeConfigSnapshot } = await import("openclaw/plugin-sdk/runtime-config-snapshot");
  const { buildChannelInboundEventContext, dispatchChannelInboundTurn } = await import("openclaw/plugin-sdk/channel-inbound");
  const { resolveStableChannelMessageIngress } = await import("openclaw/plugin-sdk/channel-ingress-runtime");
  const { resolveAgentRoute } = await import("openclaw/plugin-sdk/routing");
  const { chunkText } = await import("openclaw/plugin-sdk/reply-runtime");
  const registry = empty();
  registry.channels.push({ pluginId: channel, plugin, source: "fixture" });
  setRegistry(registry, "fluxer-approvals");
  setRuntimeConfigSnapshot(cfg);
  t.after(() => { clearRuntimeConfigSnapshot(); setRegistry(empty(), "reset"); });
  const account = resolveAccount(cfg);
  const isStop = await loadFluxerStopDetector();
  const id = "12345678-2222-4444-8888-0123456789ab";
  const sessionKey = "agent:fixture:" + channel + ":default:direct:33";
  const request = {
    id, createdAtMs: Date.now(), expiresAtMs: Date.now() + 60_000,
    request: { command: "echo fixture", host: "gateway", agentId: "fixture", sessionKey,
      turnSourceChannel: channel, turnSourceAccountId: "default", turnSourceTo: channel + ":77",
      allowedDecisions: ["allow-once", "deny"] as const },
  };
  const authorize = plugin.approvalCapability.authorizeActorActionAsync!;
  await t.test("reviewer needs command and owner grants and a matching request origin", async () => {
    const actor = { cfg, senderId: "33", accountId: "default", conversationId: "77",
      action: "approve" as const, approvalKind: "exec" as const, request };
    assert.equal((await authorize(actor)).authorized, true);
    for (const change of [
      { senderId: "34" }, { senderId: "35" }, { conversationId: undefined }, { conversationId: "22" },
      { cfg: { ...cfg, commands: { ...cfg.commands, text: false } } },
      { cfg: { ...cfg, commands: { ...cfg.commands, allowFrom: { [channel]: ["34"] } } } },
      ...[{ turnSourceChannel: "other" }, { turnSourceAccountId: "other" }, { turnSourceTo: undefined },
        { turnSourceThreadId: "77" }].map(origin => ({ request: { ...request, request: { ...request.request, ...origin } } })),
    ]) assert.equal((await authorize({ ...actor, ...change })).authorized, false);
  });

  for (const dm of [false, true]) await t.test(dm ? "active DM" : "active community", { timeout: 10_000 }, async () => {
    const target = dm ? "77" : "22";
    const secondId = "98765432-2222-4444-8888-0123456789ab";
    const decision = dm ? "allow-once" : "deny";
    const start = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const handled = Promise.withResolvers<void>();
    const drained = Promise.withResolvers<void>();
    const seen: string[] = [];
    const calls: unknown[] = [];
    const posts: string[] = [];
    const scopes: string[] = [];
    const ctx = { cfg, account, channelRuntime: {
      routing: { resolveAgentRoute }, text: { chunkText },
      inbound: {
        ingress: { resolveStable: resolveStableChannelMessageIngress }, buildContext: buildChannelInboundEventContext,
        async dispatch(input: Parameters<typeof dispatchChannelInboundTurn>[0]) {
          const message = input.ctxPayload.MessageSid;
          seen.push(message);
          // Hold a real foreground reply lease, not a promise outside Core.
          if (message === "101") return dispatchChannelInboundTurn({
            ...input,
            replyResolver: async () => {
              start.resolve();
              await release.promise;
              return undefined;
            },
          });
          if (message === "102") { drained.resolve(); return; }
          const result = await dispatchChannelInboundTurn(input);
          if (message === "106") handled.resolve();
          return result;
        },
      },
    } };
    const transport = {
      botId: "44", signal: new AbortController().signal, async typing() {},
      async send(to: string, text: string) { assert.equal(to, target); posts.push(text); return "701"; },
    } as Transport;
    const admit = ({ anchor }: { anchor: string }) => { scopes.push(anchor); return undefined; };
    const enqueue = createInboundQueue(ctx, transport, (level, event) => {
      if (level === "error") handled.reject(new Error(event));
    }, isStop, undefined, undefined, { onAdmittedCommunityDispatch: admit, onAdmittedDmDispatch: admit });
    const msg = (mid: string, text: string): FluxerMessage => ({
      id: mid, channelId: target, senderId: "33", senderIsBot: false,
      ...dm ? { scope: "direct", mentionedIds: [], text } :
        { guildId: "11", mentionedIds: ["44"], text: "<@44> " + text },
    });
    await withGateway({ async request(method: string, params: unknown) {
      calls.push({ method, params });
      return { ok: true };
    } }, async () => {
      enqueue(msg("101", "working"));
      await start.promise;
      enqueue(msg("102", "ordinary follow-up"));
      const approval = msg("103", "/approve " + id + " " + decision);
      if (dm) enqueue({ ...approval, id: "104", senderId: "35" });
      else enqueue({ ...approval, id: "104", mentionedIds: [], text: "/approve " + id + " deny" });
      enqueue(approval);
      enqueue(approval);
      if (!dm) enqueue({ ...approval, id: "105", senderId: "35" });
      enqueue(msg("106", "/approve " + secondId + " deny"));
      try {
        await handled.promise;
        assert.deepEqual(seen, ["101", "103", "106"]);
        assert.deepEqual(scopes, ["101"]);
        const reviewer = { channel, accountId: "default", senderId: "33", conversationId: channel + ":" + target };
        assert.deepEqual(calls, legacy ? [] : [
          { method: "exec.approval.resolve", params: { id, decision, reviewer } },
          { method: "exec.approval.resolve", params: { id: secondId, decision: "deny", reviewer } },
        ]);
        assert.equal(posts.length, 2);
        for (const post of posts) assert.match(post, legacy ? /Review it in OpenClaw/ : /submitted/);
      } finally { release.resolve(); }
      await drained.promise;
      assert.deepEqual(seen, ["101", "103", "106", "102"]);
    });
  });

  await t.test("only the current DM turn can receive its own forwarded exec prompt", async () => {
    const { createDmReplyAuthority } = await import("../src/dm-reply-authority.ts");
    const { fluxerApprovals } = await import("../src/approvals.ts");
    const replies = createDmReplyAuthority(account, new AbortController().signal, resolveStableChannelMessageIngress,
      { remember() {}, participant: () => "33" }, () => assert.fail());
    const render = fluxerApprovals(() => replies).render!.exec!.buildPendingPayload!;
    const target = { source: "session" as const, channel, accountId: "default", to: "77" };
    const input = { cfg, target, request, nowMs: Date.now() };
    assert.equal(render(input), null);
    const end = replies.beginTurn({ target: "77", anchor: "101", senderIsBot: false,
      senderId: "33", requesterId: "33", agentId: "fixture", sessionKey })!;
    assert.equal(render({ ...input, target: { ...target, source: "target" } }), null);
    assert.equal(render({ ...input, request: { ...request, expiresAtMs: Date.now() - 1 } }), null);
    assert.equal(render({ ...input, request: { ...request, request: { ...request.request, sessionKey: "other" } } }), null);
    const payload = render(input)!;
    assert.ok(payload.text?.includes("/approve " + id + " allow-once"));
    assert.ok(payload.text?.includes("/approve " + id + " deny"));
    assert.ok(!payload.text?.includes("/approve " + id + " allow-always"));
    const proof = replies.resolveSend(cfg, "77", undefined, payload)!;
    await proof.checkPolicy();
    proof.assertCurrent();
    assert.throws(() => replies.resolveSend(cfg, "78", undefined, payload));
    end();
    assert.throws(proof.assertCurrent);
    assert.throws(() => replies.resolveSend(cfg, "77", undefined, payload));
  });

  await t.test("late DM decisions outlive the prompt send proof but not the request deadline", async t => {
    const { createDmReplyAuthority } = await import("../src/dm-reply-authority.ts");
    const replies = createDmReplyAuthority(account, new AbortController().signal, resolveStableChannelMessageIngress,
      { remember() {}, participant: () => "33" }, () => assert.fail());
    const start = Date.now();
    let elapsed = 0;
    let rollback = 0;
    t.mock.method(Date, "now", () => start + elapsed - rollback);
    t.mock.method(performance, "now", () => elapsed);
    const end = replies.beginTurn({ target: "77", anchor: "101", senderIsBot: false,
      senderId: "33", requesterId: "33", agentId: "fixture", sessionKey })!;
    const pending = (key: string, minutes: number) => replies.prepareApproval(key, "77", sessionKey,
      start + minutes * 60_000, () => ({ text: "prompt" }));
    const result = (key: string) => replies.prepareApprovalResult(key, "77", sessionKey, { text: "decision" });
    const prompt = pending(id, 30)!;
    assert.ok(prompt);
    assert.ok(pending("expired", 5));
    assert.ok(pending("boundary", 30));
    assert.ok(pending("rollback", 30));
    elapsed = 16 * 60_000;
    assert.throws(() => replies.resolveSend(cfg, "77", undefined, prompt));
    // Another insertion also runs proof expiry cleanup.
    assert.ok(pending("other", 35));
    end();
    assert.equal(result("expired"), null);
    const decision = result(id);
    assert.ok(decision);
    assert.equal(result(id), null);
    const proof = replies.resolveSend(cfg, "77", undefined, decision)!;
    await proof.checkPolicy();
    proof.assertCurrent();
    elapsed = 30 * 60_000;
    assert.equal(result("boundary"), null);
    rollback = elapsed;
    assert.equal(result("rollback"), null);
    elapsed = 31 * 60_000;
    assert.throws(proof.assertCurrent);
  });

  await t.test("a later active DM turn must match the original human, requester and route", async () => {
    const { createDmReplyAuthority } = await import("../src/dm-reply-authority.ts");
    const replies = createDmReplyAuthority(account, new AbortController().signal, resolveStableChannelMessageIngress,
      { remember() {}, participant: () => "33" }, () => assert.fail());
    const turn = { target: "77", anchor: "101", senderIsBot: false,
      senderId: "33", requesterId: "33", agentId: "fixture", sessionKey };
    const end = replies.beginTurn(turn)!;
    assert.ok(replies.prepareApproval(id, "77", sessionKey, request.expiresAtMs, () => ({ text: "prompt" })));
    end();
    const result = () => replies.prepareApprovalResult(id, "77", sessionKey, { text: "decision" });
    for (const change of [{ senderIsBot: true }, { senderId: "34" }, { requesterId: "34" },
      { agentId: "another" }, { sessionKey: "other" }]) {
      const finish = replies.beginTurn({ ...turn, anchor: "102", ...change })!;
      assert.equal(result(), null);
      finish();
    }
    const finish = replies.beginTurn({ ...turn, anchor: "103" })!;
    const payload = result();
    assert.ok(payload);
    const proof = replies.resolveSend(cfg, "77", undefined, payload)!;
    await proof.checkPolicy();
    proof.assertCurrent();
    assert.equal(result(), null);
    finish();
  });

  await t.test("forwarded exec results require the original DM prompt and current admission", async () => {
    const { createDmReplyAuthority } = await import("../src/dm-reply-authority.ts");
    const { fluxerApprovals } = await import("../src/approvals.ts");
    const { buildApprovalResolvedReplyPayload } = await import("openclaw/plugin-sdk/approval-runtime");
    const controller = new AbortController();
    const replies = createDmReplyAuthority(account, controller.signal, resolveStableChannelMessageIngress,
      { remember() {}, participant: () => "33" }, () => assert.fail());
    const render = fluxerApprovals(key => key === "default" ? replies : undefined).render!.exec!;
    const target = { source: "session" as const, channel, accountId: "default", to: "77" };
    const resolved = { id, decision: "allow-once" as const, ts: Date.now(), request: request.request };
    const input = { cfg, target, resolved };
    const end = replies.beginTurn({ target: "77", anchor: "101", senderIsBot: false,
      senderId: "33", requesterId: "33", agentId: "fixture", sessionKey })!;
    const result = () => render.buildResolvedPayload?.(input) ??
      buildApprovalResolvedReplyPayload({ approvalId: id, approvalSlug: id.slice(0, 8), text: "Allowed once" });
    assert.throws(() => replies.resolveSend(cfg, "77", undefined, result()));
    assert.ok(render.buildPendingPayload!({ cfg, target, request, nowMs: Date.now() }));
    for (const change of [{ to: "78" }, { accountId: "other" }, { threadId: "22" }, { source: "target" as const }]) {
      assert.equal(render.buildResolvedPayload?.({ ...input, target: { ...target, ...change } }) ?? null, null);
    }
    for (const change of [{ id: "another" }, { request: { ...request.request, sessionKey: "other" } },
      { request: { ...request.request, turnSourceTo: "88" } }]) {
      assert.equal(render.buildResolvedPayload?.({ ...input, resolved: { ...resolved, ...change } }) ?? null, null);
    }
    const finish = result();
    const proof = replies.resolveSend(cfg, "77", undefined, finish)!;
    await proof.checkPolicy();
    proof.assertCurrent();
    assert.match(finish.text!, /allowed once/i);
    assert.ok(finish.text!.includes(id));
    assert.doesNotMatch(finish.text!, /echo fixture/);
    assert.throws(() => replies.resolveSend(cfg, "78", undefined, finish));
    assert.throws(() => replies.resolveSend(cfg, "77", undefined, result()));
    const next = { ...request, id: "abcdef12-2222-4444-8888-0123456789ab" };
    assert.ok(render.buildPendingPayload!({ cfg, target, request: next, nowMs: Date.now() }));
    end();
    const denied = render.buildResolvedPayload!({ cfg, target, resolved: { id: next.id, decision: "deny", ts: Date.now() } })!;
    assert.match(denied.text!, /denied/i);
    const late = replies.resolveSend(cfg, "77", undefined, denied)!;
    await late.checkPolicy();
    setRuntimeConfigSnapshot({ ...cfg, channels: { [channel]: { ...cfg.channels[channel], dmPolicy: "disabled" } } });
    try { await assert.rejects(late.checkPolicy()); } finally { setRuntimeConfigSnapshot(cfg); }
    controller.abort();
    assert.throws(() => replies.resolveSend(cfg, "77", undefined, denied));
  });
});
