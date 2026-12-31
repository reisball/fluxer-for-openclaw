import { createReactionEngine } from "../src/reaction-engine.ts";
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
    OPENCLAW_STATE_DIR: dir, OPENCLAW_CONFIG_PATH: join(dir, "openclaw.json"),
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
    channels: { [channel]: { accounts: { lab: {
      enabled: true, origin: "https://fluxer.invalid", agentId: "fixture", token: "fixture",
      behavior: { requireMention: true }, dm: { policy: "allowlist", allowFrom: ["33"] },
    } } } },
    agents: { list: [{ id: "fixture", default: true, workspace: dir }] },
    bindings: [{ agentId: "fixture", match: { channel, accountId: "lab" } }],
    commands: { text: true, allowFrom: { [channel]: ["33", "34"] }, ownerAllowFrom: [channel + ":33"] },
    logging: { file: join(dir, "fixture.log") },
  };
  await writeFile(env.OPENCLAW_CONFIG_PATH, JSON.stringify(cfg));
  const bind = await nativeFixture(sdkRoot);
  const { version } = JSON.parse(await readFile(join(sdkRoot, "package.json"), "utf8"));
  // Both November fixtures omit the conversation ID required for a safe decision.
  const legacy = /^(2026\.11\.|2026\.12\.[1-6](?:-|$))/.test(version);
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
  const sessionKey = "agent:fixture:" + channel + ":lab:direct:33";
  const request = {
    id, createdAtMs: Date.now(), expiresAtMs: Date.now() + 60_000,
    request: { command: "echo fixture", host: "gateway", agentId: "fixture", sessionKey,
      turnSourceChannel: channel, turnSourceAccountId: "lab", turnSourceTo: channel + ":77",
      allowedDecisions: ["allow-once", "deny"] as const },
  };
  const authorize = plugin.approvalCapability.authorizeActorActionAsync!;
  await t.test("reviewer needs command and owner grants and a matching request origin", async () => {
    const actor = { cfg, senderId: "33", accountId: "lab", conversationId: "77",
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
    const aliasId = "abc12345-2222-4444-8888-0123456789ab";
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
      enqueue(msg("107", dm ? "/approve " + aliasId + " once" : "/approve reject " + aliasId));
      enqueue(msg("106", "/approve " + secondId + " deny"));
      try {
        await handled.promise;
        assert.deepEqual(seen, ["101", "103", "107", "106"]);
        assert.deepEqual(scopes, ["101"]);
        const reviewer = { channel, accountId: "lab", senderId: "33", conversationId: channel + ":" + target };
        assert.deepEqual(calls, legacy ? [] : [
          { method: "exec.approval.resolve", params: { id, decision, reviewer } },
          { method: "exec.approval.resolve", params: { id: aliasId, decision, reviewer } },
          { method: "exec.approval.resolve", params: { id: secondId, decision: "deny", reviewer } },
        ]);
        assert.equal(posts.length, 3);
        for (const post of posts) assert.match(post, legacy ? /Review it in OpenClaw/ : /submitted/);
      } finally { release.resolve(); }
      await drained.promise;
      assert.deepEqual(seen, ["101", "103", "107", "106", "102"]);
    });
  });

  await t.test("only hosts carrying the approval conversation may enable controls", async () => {
    const { supportsApprovalReactions } = await import("../src/approval-reactions.ts");
    for (const v of [undefined, "unknown", "2026.11.33", "2026.12.6", "2026.12.7-beta.1"]) {
      assert.equal(supportsApprovalReactions(v), false);
    }
    assert.equal(supportsApprovalReactions(version), !legacy);
  });

  if (!legacy) for (const dm of [false, true]) await t.test("approval reactions: " + (dm ? "DM" : "community"), async t => {
    const { createApprovalReactions } = await import("../src/approval-reactions.ts");
    const { createDmReplyAuthority } = await import("../src/dm-reply-authority.ts");
    const { fluxerApprovals } = await import("../src/approvals.ts");
    const target = dm ? "77" : "22";
    const guildId = dm ? undefined : "11";
    const key = dm ? sessionKey : "agent:fixture:" + channel + ":channel:lab-" + target;
    const controller = new AbortController();
    const seeds: unknown[] = [];
    let human = true;
    let beforeReview: (() => void) | undefined;
    const transport = {
      signal: controller.signal, botId: "44", async isHumanReviewer() { beforeReview?.(); return human; },
      async setOwnReaction(...args: unknown[]) {
        seeds.push(args);
        if (args[2] === "👍") throw new Error("no permission");
      },
    } as unknown as Transport;
    const ctx = { cfg, account, channelRuntime: { routing: { resolveAgentRoute },
      inbound: { ingress: { resolveStable: resolveStableChannelMessageIngress } } } };
    const engine = createReactionEngine(transport);
    let current = true;
    const reactions = createApprovalReactions(ctx, transport, engine, () => current);
    const replies = createDmReplyAuthority(account, controller.signal, resolveStableChannelMessageIngress,
      { remember() {}, participant: () => "33" }, () => assert.fail());
    const communityTurns = new Map<string, { senderIsBot: boolean; sessionKey: string }>();
    const end = dm ? replies.beginTurn({ target, anchor: "101", senderIsBot: false, senderId: "33",
      requesterId: "33", agentId: "fixture", sessionKey: key })! : () => communityTurns.clear();
    if (!dm) communityTurns.set(target, { senderIsBot: false, sessionKey: key });
    const render = fluxerApprovals(() => replies, () => ({ communityTurns, reactions })).render!.exec!;
    const destination = { source: "session" as const, to: target, channel, accountId: "lab" };
    const origin = { ...request.request, sessionKey: key, turnSourceTo: channel + ":" + target,
      warningText: "inspect first" };
    const prompt = (approvalId: string, persistent = false) => render.buildPendingPayload!({
      cfg, target: destination, nowMs: Date.now(), request: { ...request, id: approvalId,
        request: { ...origin, allowedDecisions: persistent ? ["allow-once", "allow-always", "deny"] : origin.allowedDecisions } },
    })!;
    for (const kind of ["plugin", "system-agent"] as const) {
      await t.test(kind + " decisions stay bound to the origin and offered choices", async () => {
        const approvalId = kind + ":" + id;
        const req = { ...request, id: approvalId, request: {
          title: "Test change", description: "Change a setting", sessionKey: key,
          turnSourceChannel: channel, turnSourceAccountId: "lab", turnSourceTo: origin.turnSourceTo,
          allowedDecisions: ["allow-once", "deny"] as const,
          ...(kind === "system-agent" && {
            command: "config.set", proposalHash: "fixture", sessionId: "fixture", agentId: "fixture",
            description: "Change a setting\n\nKeep this notice.\nChange: extra details",
          }),
        } };
        const messageId = kind === "plugin" ? "401" : "402";
        const delivered = async ({ payload, to }) => {
          assert.equal(to, target);
          assert.match(payload.text, /Change a setting[\s\S]*👍[\s\S]*👎/);
          assert.doesNotMatch(payload.text, /♾/);
          if (kind === "system-agent") {
            assert.equal(payload.text, [
              "🛠️ **OpenClaw change requires approval**",
              "🤖 fixture · ⏳ Deadline: <t:" + Math.ceil(req.expiresAtMs / 1000) + ":R>",
              "", "**Change**", "> Change a setting", "> ", "> Keep this notice.", "> Change: extra details",
              "", "**Reply with:**", "`/approve " + approvalId + " allow-once|deny`",
              "", "**Or react with:**", "👍 **Allow Once**　│　👎 **Deny**",
            ].join("\n"));
          } else {
            assert.match(payload.text, /React with:[\s\S]*👍 Allow Once\n👎 Deny/);
          }
          if (dm) assert.ok(replies.resolveSend(cfg, target, undefined, payload));
          await reactions.delivered(payload, target, guildId, messageId);
        };
        const cap = fluxerApprovals(() => replies, () => ({ communityTurns, reactions }), delivered);
        const input = { cfg, target: destination, nowMs: Date.now(), request: req };
        if (kind === "plugin") {
          const build = cap.render!.plugin!.buildPendingPayload!;
          assert.equal(build({ ...input, target: { ...destination, to: "999" } }), null);
          assert.equal(build({ ...input, target: { ...destination, source: "target" } }), null);
          await delivered({ payload: build(input), to: target });
        } else {
          const native = cap.nativeRuntimeAsync!;
          const context = { cfg, accountId: "lab", approvalKind: kind, request: req, nowMs: Date.now() };
          assert.deepEqual(native.eventKinds, [kind]);
          assert.equal(await native.availability.shouldHandle({ ...context, accountId: "other" }), false);
          assert.equal(await native.availability.shouldHandle(context), true);
          const suppress = cap.delivery!.shouldSuppressForwardingFallback!;
          assert.equal(suppress({ ...context, target: destination }), true);
          assert.equal(suppress({ ...context, target: destination, approvalKind: "exec" }), false);
          const pendingPayload = await native.presentation.buildPendingPayload(context);
          const plannedTarget = { surface: "origin", target: { to: target }, reason: "preferred" };
          const args = { ...context, plannedTarget, pendingPayload };
          const prepared = await native.transport.prepareTarget(args);
          assert.ok(prepared);
          await native.transport.deliverPending({ ...args, preparedTarget: prepared.target });
        }
        assert.deepEqual(seeds.splice(0), ["👍", "👎"].map(e => [target, messageId, e, false]));
        const submitted: unknown[] = [];
        await withGateway({ async request(method: string, params: unknown) {
          submitted.push({ method, params }); return { ok: true };
        } }, async () => {
          const decision = kind === "plugin" ? "allow-once" : "deny";
          const event = { channelId: target, guildId, userId: "33", messageId, emoji: decision === "deny" ? "👎" : "👍" };
          for (const change of [{ userId: "34" }, { channelId: "999" }, { emoji: "♾️" }, { emoji: "1️⃣" }]) {
            await engine.react({ ...event, ...change });
          }
          assert.equal(submitted.length, 0);
          await Promise.all([engine.react(event), engine.react(event)]);
          const reviewer = { channel, accountId: "lab", senderId: "33", conversationId: channel + ":" + target };
          assert.deepEqual(submitted, [{ method: "approval.resolve", params: { id: approvalId, kind, decision, reviewer } }]);
        });
      });
    }
    await t.test("system change results omit even long descriptions and keep recovery advice", async t => {
      const description = "Change a setting\n\n" + "Delegation guidance. ".repeat(80) + "approved and applied";
      const sent: string[] = [];
      const native = fluxerApprovals(() => replies, () => ({ communityTurns, reactions }), async ({ payload, to }) => {
        assert.equal(to, target);
        if (dm) {
          const proof = replies.resolveSend(cfg, to, undefined, payload)!;
          await proof.checkPolicy();
          proof.assertCurrent();
        }
        sent.push(payload.text!);
      }).nativeRuntimeAsync!;
      for (const [status, expected] of [
        [{ decision: "allow-once", applicationStatus: "applied" }, "✅ OpenClaw change approved and applied."],
        [{ decision: "allow-once" }, "⏳ OpenClaw change approved. Applying…"],
        [{ decision: "allow-once", applicationStatus: "not-applied" },
          "⚠️ OpenClaw change approved, but completion could not be confirmed. Check settings before retrying."],
        [{ decision: "deny" }, "❌ OpenClaw change denied."],
        [{ decision: "deny", terminalStatus: "cancelled" }, "⚠️ OpenClaw change cancelled. Retry if needed."],
        [{ decision: "deny", terminalStatus: "expired" }, "⏱️ OpenClaw change expired. Check OpenClaw before retrying."],
      ] as const) {
        await t.test(expected, async () => {
          const req = { ...request, id: "system-agent:" + id + "-" + sent.length, request: {
            sessionKey: key, turnSourceChannel: channel, turnSourceAccountId: "lab", turnSourceTo: origin.turnSourceTo,
            allowedDecisions: ["allow-once", "deny"] as const, description, proposalHash: "fixture", command: "config.set",
          } };
          const context = { cfg, accountId: "lab", approvalKind: "system-agent" as const, request: req, nowMs: Date.now() };
          const plannedTarget = { surface: "origin" as const, target: { to: target }, reason: "preferred" };
          const args = { ...context, plannedTarget, pendingPayload: await native.presentation.buildPendingPayload(context) };
          const prepared = await native.transport.prepareTarget(args);
          assert.ok(prepared);
          const before = sent.length;
          const entry = await native.transport.deliverPending({ ...args, preparedTarget: prepared.target });
          assert.ok(entry);
          assert.ok(sent[before].includes("> " + description.replaceAll("\n", "\n> ")));
          await native.presentation.buildResolvedResult({ ...context, entry,
            resolved: { ts: Date.now(), ...status },
            view: { approvalKind: "system-agent", operationSummary: description, ...status } });
          await native.presentation.buildExpiredResult({ ...context, entry });
          assert.deepEqual(sent.slice(before + 1), [expected]);
        });
      }
    });
    await t.test("system changes reject stale, cancelled and expired selections", async t => {
      const sent: string[] = [];
      let failSend = false;
      const cap = fluxerApprovals(() => replies, () => ({ communityTurns, reactions }), async ({ payload, to }) => {
        if (dm) {
          const proof = replies.resolveSend(cfg, to, undefined, payload)!;
          await proof.checkPolicy();
          proof.assertCurrent();
        }
        sent.push(payload.text!);
        if (failSend) throw new Error("ambiguous send");
        await reactions.delivered(payload, to, guildId, "405");
      });
      const native = cap.nativeRuntimeAsync!;
      const nowMs = Date.now();
      const requestChange = { ...request, id: "system-agent:" + id + "-stop", request: {
        sessionKey: key, turnSourceChannel: channel, turnSourceAccountId: "lab", turnSourceTo: origin.turnSourceTo,
        allowedDecisions: ["deny"] as const, description: "Test", proposalHash: "fixture", command: "config.set",
      } };
      const context = { cfg, accountId: "lab", approvalKind: "system-agent" as const, request: requestChange, nowMs };
      const plannedTarget = { surface: "origin" as const, target: { to: target }, reason: "preferred" };
      const args = { ...context, plannedTarget, pendingPayload: await native.presentation.buildPendingPayload(context) };
      const prepared = await native.transport.prepareTarget(args);
      assert.ok(prepared);
      const input = { ...args, preparedTarget: prepared.target };
      assert.equal(await native.transport.deliverPending({ ...input, request: { ...requestChange, expiresAtMs: nowMs } }), null);
      assert.equal(sent.length, 0);
      for (const cancelled of [true, false]) {
        const entry = await native.transport.deliverPending(input);
        assert.ok(entry);
        assert.deepEqual(seeds.splice(0), [[target, "405", "👎", false]]);
        assert.doesNotMatch(sent.at(-1)!, /allow-once|👍|♾/);
        assert.doesNotMatch(sent.at(-1)!, /🤖|│/);
        assert.ok(sent.at(-1)!.endsWith("`/approve " + requestChange.id + " deny`\n\n**Or react with:**\n👎 **Deny**"));
        if (cancelled) {
          await native.interactions!.cancelDelivered!({ ...context, entry });
          const clock = t.mock.method(Date, "now", () => requestChange.expiresAtMs);
          try {
            await native.presentation.buildExpiredResult({ ...context, entry });
            assert.equal(sent.length, 1);
          } finally { clock.mock.restore(); }
        } else {
          const clock = t.mock.method(Date, "now", () => requestChange.expiresAtMs);
          try {
            await native.presentation.buildExpiredResult({ ...context, entry });
            await native.presentation.buildExpiredResult({ ...context, entry });
            assert.equal(sent.length, 3);
          } finally { clock.mock.restore(); }
          assert.match(sent.at(-1)!, /expired.*check OpenClaw/i);
          assert.doesNotMatch(sent.at(-1)!, /no change was made/i);
        }
        await withGateway({ async request() { assert.fail("stale decision reached Gateway"); } }, async () => {
          await engine.react({ channelId: target, guildId, userId: "33", messageId: "405", emoji: "👎" });
        });
      }
      const applied = await native.transport.deliverPending(input);
      assert.ok(applied);
      assert.equal(seeds.splice(0).length, 1);
      const after = t.mock.method(Date, "now", () => requestChange.expiresAtMs + 50);
      try {
        await native.presentation.buildResolvedResult({ ...context, entry: applied,
          resolved: { ts: Date.now(), decision: "allow-once", applicationStatus: "applied" },
          view: { approvalKind: "system-agent", decision: "allow-once", applicationStatus: "applied", operationSummary: "Test" } });
        assert.equal(sent.at(-1), "✅ OpenClaw change approved and applied.");
        await native.presentation.buildExpiredResult({ ...context, entry: applied });
        assert.equal(sent.length, 5);
      } finally { after.mock.restore(); }
      for (const { terminalStatus, ts, expected } of [
        { terminalStatus: "cancelled", ts: requestChange.expiresAtMs - 1, expected: /cancelled/i },
        { terminalStatus: "cancelled", ts: requestChange.expiresAtMs, expected: /expired.*check OpenClaw/i },
        { terminalStatus: undefined, ts: requestChange.expiresAtMs, expected: /expired.*check OpenClaw/i },
      ] as const) {
        const terminal = await native.transport.deliverPending(input);
        assert.ok(terminal);
        assert.equal(seeds.splice(0).length, 1);
        const before = sent.length;
        // Deliver after the deadline, even when the host recorded cancellation before it.
        const delivery = t.mock.method(Date, "now", () => requestChange.expiresAtMs + 50);
        try {
          await native.presentation.buildResolvedResult({ ...context, entry: terminal,
            resolved: { ts, decision: "deny", terminalStatus },
            view: { approvalKind: "system-agent", decision: "deny", terminalStatus } });
          assert.match(sent.at(-1)!, expected);
          await native.presentation.buildExpiredResult({ ...context, entry: terminal });
          assert.equal(sent.length, before + 1, "terminal event and timeout share one notice");
        } finally { delivery.mock.restore(); }
      }
      const entry = await native.transport.deliverPending(input);
      assert.ok(entry);
      assert.equal(seeds.splice(0).length, 1);
      failSend = true;
      const clock = t.mock.method(Date, "now", () => requestChange.expiresAtMs - 1);
      try {
        await assert.rejects(native.presentation.buildExpiredResult({ ...context, entry }), /ambiguous send/);
        await native.presentation.buildExpiredResult({ ...context, entry });
        assert.equal(sent.length, 13, "no retry after ambiguous send");
      } finally { clock.mock.restore(); }
    });
    const first = prompt(id);
    assert.ok(first.text?.includes("echo fixture") && first.text.includes("inspect first"));
    assert.ok(first.text.includes("/approve " + id + " deny"));
    assert.match(first.text, /👍 Allow Once[\s\S]*👎 Deny/);
    assert.doesNotMatch(first.text, /♾|allow-always/);
    if (dm) assert.ok(replies.resolveSend(cfg, target, undefined, first));
    await reactions.delivered(first, "999", guildId, "300");
    await reactions.delivered({ ...first, text: "changed" }, target, guildId, "301");
    await createApprovalReactions(ctx, transport, createReactionEngine(transport), () => true).delivered(first, target, guildId, "302");
    await reactions.delivered(first, target, guildId, "303");
    await reactions.delivered(first, target, guildId, "304");
    assert.deepEqual(seeds, ["👍", "👎"].map(e => [target, "303", e, false]));
    const other = "98765432-2222-4444-8888-0123456789ab";
    await reactions.delivered(prompt(other, true), target, guildId, "305");
    assert.deepEqual(seeds.slice(2), ["👍", "♾️", "👎"].map(e => [target, "305", e, false]));
    const third = "98765432-2222-4444-8888-0123456789ac";
    await reactions.delivered(prompt(third), target, guildId, "306");
    const fourth = "98765432-2222-4444-8888-0123456789ad";
    await reactions.delivered(prompt(fourth), target, guildId, "307");
    const denyId = "98765432-2222-4444-8888-0123456789ae";
    const retryId = "98765432-2222-4444-8888-0123456789af";
    const staleId = "98765432-2222-4444-8888-0123456789b0";
    await reactions.delivered(prompt(denyId), target, guildId, "309");
    await reactions.delivered(prompt(retryId), target, guildId, "310");
    await reactions.delivered(prompt(staleId), target, guildId, "311");
    end();
    const { createReactionMenuController } = await import("../src/reaction-menu-controller.ts");
    const selected: string[] = [];
    const menu = createReactionMenuController({
      engine, signal: controller.signal,
      async send() { return "308"; },
      async resolve() {
        return { owner: { userId: "33", channelId: target, sessionId: "test", sessionKey: key },
          title: "Verbose", choices: [{ value: "off", label: "Off" }] };
      },
      async apply(_, __, value) { selected.push(value); },
    });
    await menu.open({ channelId: target, guildId, userId: "33", messageId: "102" }, "verbose", undefined);
    const click = { channelId: target, guildId, userId: "33", messageId: "303", emoji: "👍" };
    const calls: unknown[] = [];
    let failNext = false;
    await withGateway({ async request(method: string, params: unknown) {
      calls.push({ method, params });
      if (failNext) {
        failNext = false;
        throw new Error("fixture resolution unavailable");
      }
      return { ok: true };
    } }, async () => {
      for (const change of [{ messageId: "304" }, { channelId: "999" }, { guildId: "88" }, { userId: "34" },
        { userId: "44" }, { userId: "35" }, { emoji: "♾️" }, { emoji: "1️⃣" }]) await engine.react({ ...click, ...change });
      await engine.react({ ...click, messageId: "308" });
      assert.deepEqual(selected, []);
      await engine.react({ ...click, messageId: "308", emoji: "1️⃣" });
      assert.deepEqual(selected, ["off"]);
      human = false;
      await engine.react(click);
      human = true;
      setRuntimeConfigSnapshot({ ...cfg, commands: { ...cfg.commands, text: false } });
      try { await engine.react(click); } finally { setRuntimeConfigSnapshot(cfg); }
      assert.equal(calls.length, 0);
      await Promise.all([engine.react(click), engine.react(click)]);
      await engine.react({ ...click, emoji: "👎" });
      await engine.react({ ...click, messageId: "305", emoji: "♾️" });
      const reviewer = { channel, accountId: "lab", senderId: "33", conversationId: channel + ":" + target };
      assert.deepEqual(calls, [
        { method: "approval.resolve", params: { id, kind: "exec", decision: "allow-once", reviewer } },
        { method: "approval.resolve", params: { id: other, kind: "exec", decision: "allow-always", reviewer } },
      ]);
      // Core can also settle a prompt via /approve or another review surface.
      beforeReview = () => {
        render.buildResolvedPayload!({ cfg, target: destination,
          resolved: { id: fourth, request: origin, decision: "deny", ts: Date.now() } });
      };
      await engine.react({ ...click, messageId: "307" });
      beforeReview = undefined;
      await engine.react({ ...click, messageId: "307" });
      assert.equal(calls.length, 2);
      const expected = (id: string, decision: string) => ({
        method: "approval.resolve", params: { id, kind: "exec", decision, reviewer },
      });
      await t.test("denial is a terminal first choice", async () => {
        await engine.react({ ...click, messageId: "309", emoji: "👎" });
        await engine.react({ ...click, messageId: "309" });
        assert.deepEqual(calls.splice(2), [expected(denyId, "deny")]);
      });
      await t.test("failed resolution releases the lock, not the prompt", async () => {
        failNext = true;
        await assert.rejects(engine.react({ ...click, messageId: "310" }), /fixture resolution unavailable/);
        await engine.react({ ...click, messageId: "310", emoji: "👎" });
        await engine.react({ ...click, messageId: "310" });
        assert.deepEqual(calls.splice(2), [expected(retryId, "allow-once"), expected(retryId, "deny")]);
      });
      await t.test("account replacement during reviewer lookup cancels submission", async () => {
        beforeReview = () => { current = false; };
        await engine.react({ ...click, messageId: "311" });
        assert.equal(current, false);
        assert.equal(calls.length, 2);
        beforeReview = undefined;
        current = true;
      });
      t.mock.method(Date, "now", () => request.expiresAtMs);
      await engine.react({ ...click, messageId: "306" });
      assert.equal(calls.length, 2);
    });
    controller.abort();
  });

  if (!legacy) await t.test("full approval pool preserves text, menu access and capacity after expiry", async t => {
    const { createApprovalReactions } = await import("../src/approval-reactions.ts");
    const abort = new AbortController();
    const transport = { signal: abort.signal, botId: "44", async setOwnReaction() {} } as unknown as Transport;
    const engine = createReactionEngine(transport);
    const approvals = createApprovalReactions({ cfg, account }, transport, engine, () => true);
    const now = Date.now();
    t.mock.method(Date, "now", () => now);
    const prepare = (approvalId: string) => approvals.prepare({ text: "/approve " + approvalId + " deny" }, {
      kind: "exec", target: "22", approvalId, sessionKey, direct: false, allowedDecisions: ["deny"], expiresAtMs: Date.now() + 1000,
    });
    for (let n = 0; n < 256; n++) assert.match(prepare("fixture-" + n).text!, /👎/);
    assert.deepEqual(prepare(id), { text: "/approve " + id + " deny" });
    const command = "`/approve system-agent:" + id + " deny`";
    const fallback = approvals.prepare({ text: "**Reply with:**\n" + command }, {
      kind: "system-agent", target: "22", approvalId: "system-agent:" + id, sessionKey, direct: false,
      allowedDecisions: ["deny"], expiresAtMs: now + 1000,
    });
    assert.ok(fallback.text?.endsWith("**Reply with:**\n" + command));
    assert.match(fallback.text!, /Deadline: <t:\d+:R>/);
    assert.doesNotMatch(fallback.text!, /react with|👎/i);
    let selected = false;
    const slot = engine.reserve({ kind: "menu" })!;
    await slot.bind({ channelId: "22", messageId: "55", emojis: ["1️⃣"], async handle() { selected = true; } });
    await engine.react({ channelId: "22", messageId: "55", emoji: "1️⃣", userId: "33" });
    assert.ok(selected);
    t.mock.method(Date, "now", () => now + 1000);
    assert.match(prepare(id).text!, /👎/);
    abort.abort();
  });

  await t.test("queued DM continuation links are send-only and require the implicit source", async () => {
    const { createDmReplyAuthority } = await import("../src/dm-reply-authority.ts");
    const replies = createDmReplyAuthority(account, new AbortController().signal, resolveStableChannelMessageIngress,
      { remember() {}, participant: () => "33" }, () => assert.fail());
    const source = { target: "77", senderId: "33", agentId: "fixture", anchor: "101", sessionKey };
    for (const linkAll of [true, false]) {
      const queued = replies.prepareQueued({ ...source, linkAll }, { text: "Queued reply" });
      const final = await replies.prepareFinal(cfg, source.target, sessionKey, queued);
      assert.ok(final);
      assert.throws(() => replies.resolveSend(cfg, "77", "102", final, true));
      assert.throws(() => replies.resolveSend(cfg, "77", "101", final, false));
      const send = replies.resolveSend(cfg, "77", "101", final, true)!;
      await send.checkPolicy();
      send.assertCurrent();
      assert.equal(send.continuationReplyToId?.(), linkAll ? "101" : undefined);
      assert.equal(replies.resolveSend(cfg, "77", undefined, final, true)?.continuationReplyToId, undefined);
    }
    const end = replies.beginTurn({ ...source, senderIsBot: false, requesterId: "33" })!;
    const search = replies.searchGuard(cfg, "77", "101", "33", "fixture")!;
    assert.ok(search);
    assert.equal("continuationReplyToId" in search, false);
    end();
  });

  await t.test("a queued DM final survives a side question only in the same human conversation", async () => {
    const { createDmReplyAuthority } = await import("../src/dm-reply-authority.ts");
    const replies = createDmReplyAuthority(account, new AbortController().signal, resolveStableChannelMessageIngress,
      { remember() {}, participant: () => "33" }, () => assert.fail());
    const source = { target: "77", senderId: "33", agentId: "fixture", anchor: "101", sessionKey };
    const side = { ...source, senderIsBot: false, requesterId: "33", anchor: "102" };
    const end = replies.beginTurn(side)!;
    const queued = replies.prepareQueued({ ...source, linkAll: false }, { text: "Queued reply" });
    const final = await replies.prepareFinal(cfg, source.target, sessionKey, queued);
    assert.ok(final);
    const proof = replies.resolveSend(cfg, "77", "101", final, true)!;
    await proof.checkPolicy();
    proof.assertCurrent();
    assert.throws(() => replies.resolveSend(cfg, "77", "102", final, true));
    end();
    proof.assertCurrent();
    for (const mismatch of [{ senderIsBot: true }, { senderId: "34" }, { agentId: "other" }, { sessionKey: "other" }]) {
      const close = replies.beginTurn({ ...side, ...mismatch })!;
      assert.throws(proof.assertCurrent);
      const next = replies.prepareQueued({ ...source, linkAll: false }, { text: "Queued reply" });
      assert.equal(await replies.prepareFinal(cfg, source.target, sessionKey, next), undefined);
      close();
    }
  });

  await t.test("Core routes non-final DM replies only for the exact live run", async () => {
    const { createDmReplyAuthority } = await import("../src/dm-reply-authority.ts");
    const replies = createDmReplyAuthority(account, new AbortController().signal, resolveStableChannelMessageIngress,
      { remember() {}, participant: () => "33" }, () => assert.fail());
    const turn = { target: "77", senderId: "33", requesterId: "33", senderIsBot: false,
      agentId: "fixture", anchor: "101", sessionKey, runId: "running" };
    const end = replies.beginTurn(turn)!;
    const prepare = () => replies.prepareRunReply("77", sessionKey, turn.runId, "33", { text: "Progress" });
    const payload = prepare();
    assert.ok(payload);
    const send = (key?: string) => replies.resolveSend(cfg, "77", undefined, payload, false, key)!;
    assert.throws(() => send());
    assert.throws(() => send("other"));
    assert.throws(() => replies.resolveSend(cfg, "77", undefined, { text: "Unrelated" }, false, sessionKey));
    const guard = send(sessionKey);
    await guard.checkPolicy();
    guard.assertCurrent();
    end();
    assert.throws(guard.assertCurrent);
    assert.throws(() => send(sessionKey));
    assert.equal(prepare(), undefined);
  });

  await t.test("only the current DM turn can receive its own forwarded exec prompt", async () => {
    const { createDmReplyAuthority } = await import("../src/dm-reply-authority.ts");
    const { fluxerApprovals } = await import("../src/approvals.ts");
    const replies = createDmReplyAuthority(account, new AbortController().signal, resolveStableChannelMessageIngress,
      { remember() {}, participant: () => "33" }, () => assert.fail());
    const render = fluxerApprovals(() => replies).render!.exec!.buildPendingPayload!;
    const target = { source: "session" as const, channel, accountId: "lab", to: "77" };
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

  await t.test("a delivered system prompt grants only one authorized notice, not an extended decision", async t => {
    const { createDmReplyAuthority, systemExpiryNotice } = await import("../src/dm-reply-authority.ts");
    const controller = new AbortController();
    const replies = createDmReplyAuthority(account, controller.signal, resolveStableChannelMessageIngress,
      { remember() {}, participant: () => "33" }, () => assert.fail());
    const turn = { target: "77", anchor: "101", senderIsBot: false,
      senderId: "33", requesterId: "33", agentId: "fixture", sessionKey };
    const end = replies.beginTurn(turn)!;
    const start = Date.now();
    let now = start;
    t.mock.method(Date, "now", () => now);
    const make = () => replies.prepareSystemApproval("77", sessionKey, start + 1000, () => ({ text: "prompt" }))!;
    const [normal, late, expiry, changed, revoked, old, stopped, delayed] = Array.from({ length: 8 }, make);
    assert.equal(normal.settle({ text: "Denied", ts: start })?.text, "Denied");
    end();
    now += 1000;
    assert.equal(normal.settle(), null);
    assert.equal(late.settle({ text: "Allowed", ts: now }), null);
    assert.equal(delayed.settle({ text: "Denied", ts: now - 1 })?.text, "Denied");
    assert.throws(() => replies.resolveSend(cfg, "77", undefined, expiry.payload));
    const notice = expiry.settle()!;
    assert.deepEqual(notice.text, systemExpiryNotice);
    assert.equal(expiry.settle(), null);
    assert.throws(() => replies.resolveSend(cfg, "78", undefined, notice));
    const proof = replies.resolveSend(cfg, "77", undefined, notice)!;
    await proof.checkPolicy();
    proof.assertCurrent();
    const finish = replies.beginTurn({ ...turn, anchor: "102", requesterId: "34" })!;
    assert.equal(changed.settle(), null);
    finish();
    const denied = replies.resolveSend(cfg, "77", undefined, revoked.settle()!)!;
    setRuntimeConfigSnapshot({ ...cfg, channels: { [channel]: { accounts: { lab: { ...cfg.channels[channel].accounts.lab, dm: { policy: "disabled" } } } } } });
    try { await assert.rejects(denied.checkPolicy()); } finally { setRuntimeConfigSnapshot(cfg); }
    now += 15 * 60_000;
    assert.equal(old.settle(), null);
    now = start + 1000;
    controller.abort();
    assert.equal(stopped.settle(), null);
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
    const render = fluxerApprovals(key => key === "lab" ? replies : undefined).render!.exec!;
    const target = { source: "session" as const, channel, accountId: "lab", to: "77" };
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
    setRuntimeConfigSnapshot({ ...cfg, channels: { [channel]: { accounts: { lab: { ...cfg.channels[channel].accounts.lab, dm: { policy: "disabled" } } } } } });
    try { await assert.rejects(late.checkPolicy()); } finally { setRuntimeConfigSnapshot(cfg); }
    controller.abort();
    assert.throws(() => replies.resolveSend(cfg, "77", undefined, denied));
  });
});
