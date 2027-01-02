import "./offline-routing.ts";
import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import {
  createInboundQueue, createLogger, dispatchFluxerMenuSelection, dispatchInbound, loadFluxerStopDetector, normalizeStopCommandText,
  recheckFluxerMenu, resolveAccount,
} from "../src/channel.ts";
import type { FluxerCommandIngress } from "../src/channel.ts";
import type { FluxerMessage, FluxerReaction, Transport } from "../src/transport.ts";
import { channel, requestedRoom } from "../src/identity.ts";

const lab = {
  enabled: true, origin: "https://first.invalid", token: "synthetic-fluxer-token", agentId: "example",
  access: { communityIds: ["11"], channelIds: ["22"], bots: { allowFrom: ["55"] } },
};
function channelsFor<T extends object>(settings: T) {
  return { [channel]: { accounts: { lab: settings } } };
}
const cfg = { channels: channelsFor(lab) };
const route = { agentId: "example", sessionKey: "agent:example:fluxer-for-openclaw:channel:lab-22", matchedBy: "binding.peer" };
const message: FluxerMessage = {
  id: "101", guildId: "11", channelId: "22", senderId: "33",
  senderIsBot: false, text: "<@44> /model", mentionedIds: ["44"],
};
const reaction: FluxerReaction = { messageId: "201", guildId: "11", channelId: "22", userId: "33", emoji: "1️⃣" };
const expected = { channelId: "22", userId: "33", sessionKey: route.sessionKey, sessionId: "existing", lifecycleRevision: "one" };

function harness(config: any = cfg) {
  const dispatched: any[] = [];
  const authorization: any[] = [];
  const state = { allowed: true, session: expected.sessionId, revision: expected.lifecycleRevision, route };
  const ctx = { account: resolveAccount(config, {}, "lab"), cfg: config, channelRuntime: {
    routing: { resolveAgentRoute: () => state.route },
    inbound: { buildContext: (input: unknown) => input, dispatch: async (input: any) => {
      input.assertAuthority();
      dispatched.push(input);
    } },
  } };
  const transport = {
    botId: "44", signal: new AbortController().signal, typing: async () => {},
  } as Transport;
  const deps: FluxerCommandIngress = {
    authorize: async input => {
      authorization.push(input);
      return {
        providerId: channel, isAuthorizedSender: state.allowed, senderIsOwner: false, ownerList: [],
        assertAuthorizedCurrent: () => assert.equal(state.allowed, true),
      };
    },
    readSession: async () => ({ sessionId: state.session, lifecycleRevision: state.revision, updatedAt: 0 }),
  };
  return { ctx, transport, deps, state, dispatched, authorization };
}
const log = () => {};

test("only authorized, scoped, text-only bare commands can open menus", async () => {
  const { ctx, transport, deps, state, dispatched, authorization } = harness();
  const open: string[] = [];
  deps.onMenu = async ({ name, message: inbound, route: selected }) => {
    assert.equal(inbound.senderId, "33");
    assert.equal(selected.sessionKey, route.sessionKey);
    open.push(name);
    return true;
  };
  await dispatchInbound(ctx, transport, message, log, undefined, undefined, undefined, deps);
  assert.deepEqual(open, ["model"]);
  assert.equal(authorization[0].commandAuthorized, false);
  assert.equal(authorization[0].ctx.SenderId, "33");
  assert.equal(dispatched.length, 0);
  state.allowed = false;
  await dispatchInbound(ctx, transport, message, log, undefined, undefined, undefined, deps);
  assert.deepEqual(open, ["model"]);
  assert.equal(dispatched.length, 1);
  const { ctxPayload } = dispatched[0];
  assert.equal(ctxPayload.extra?.CommandInterpretationSuppressed, undefined);
  assert.equal(ctxPayload.command, undefined);
  assert.equal(ctxPayload.message.rawBody, "/model");
  assert.equal(ctxPayload.access.commands.authorized, false);
});

test("in-scope arguments go to OpenClaw; other human text keeps the native command pipeline", async () => {
  const { ctx, transport, deps, dispatched, authorization } = harness();
  deps.onMenu = async () => assert.fail("non-menu input must not open a menu");
  const nativeInputs = ["/new", "/t high", "/think high /new", "ordinary chat"];
  for (const text of ["/think high", ...nativeInputs]) {
    await dispatchInbound(ctx, transport, { ...message, text }, log, undefined, undefined, undefined, deps);
  }
  assert.equal(authorization.length, 1);
  assert.deepEqual(dispatched[0].ctxPayload.command, {
    kind: "text-slash", name: "think", body: "/think high", authorized: true,
  });
  assert.equal(dispatched[0].ctxPayload.access.commands.authorized, true);
  assert.equal(dispatched.length, 1 + nativeInputs.length);
  for (const [index, { ctxPayload }] of dispatched.slice(1).entries()) {
    assert.equal(ctxPayload.extra?.CommandInterpretationSuppressed, undefined);
    assert.equal(ctxPayload.command, undefined);
    assert.equal(ctxPayload.message.commandBody, undefined);
    assert.equal(ctxPayload.message.rawBody, nativeInputs[index]);
    assert.equal(ctxPayload.access.commands.authorized, false);
  }
});

test("status uses native authorization and dispatch without a menu", async () => {
  const { ctx, transport, deps, state, dispatched } = harness();
  deps.onMenu = async () => assert.fail("status must not open a menu");
  for (const allowed of [true, false]) {
    state.allowed = allowed;
    await dispatchInbound(ctx, transport, { ...message, text: "/Status" }, log, undefined, undefined, undefined, deps);
  }
  assert.deepEqual(dispatched[0].ctxPayload.command, {
    kind: "text-slash", name: "status", body: "/status", authorized: true,
  });
  assert.equal(dispatched[1].ctxPayload.command, undefined);
  assert.equal(dispatched[1].ctxPayload.access.commands.authorized, false);
});

test("bot, attachment and transcript turns cannot open menus or feed the native command pipeline", async () => {
  const { ctx, transport, deps, dispatched, authorization } = harness();
  deps.onMenu = async () => assert.fail("non-text turn must not open a menu");
  transport.storeAttachments = async () => ({ stored: [], failures: new Set() });
  transport.downloadVoice = async () => ({ format: "wav", bytes: Buffer.from("audio") });
  for (const input of [
    { ...message, senderId: "55", senderIsBot: true },
    { ...message, inboundAttachments: {
      attachments: [{ kind: "image", id: "77", url: "https://fluxer.example/test",
        fileName: "fixture.png", contentType: "image/png", size: 1 }],
      failures: new Set<never>(),
    } },
    { ...message, text: "", voiceMessage: { attachment: {
      id: "77", url: "https://fluxer.example/test", fileName: "fixture.wav", format: "wav" as const, size: 1,
    } } },
  ] satisfies FluxerMessage[]) {
    await dispatchInbound(ctx, transport, input, log, () => true, async () => ({ text: "/model" }), undefined, deps);
  }
  assert.equal(authorization.length, 0);
  assert.equal(dispatched.length, 3);
  assert.match(dispatched[2].ctxPayload.message.bodyForAgent, /untrusted transcript\]\n\/model$/);
  for (const { ctxPayload } of dispatched) {
    assert.equal(ctxPayload.extra?.CommandInterpretationSuppressed, true);
    assert.equal(ctxPayload.command, undefined);
    assert.equal(ctxPayload.access.commands.authorized, false);
  }
});

test("reaction dispatch uses verified actor and exact route/session; denies stale or unrelated input", async () => {
  const { ctx, transport, deps, state, dispatched, authorization } = harness();
  const apply = (input = reaction, body = "/reasoning on") =>
    dispatchFluxerMenuSelection(ctx, transport, input, expected, body, log, deps);
  assert.equal(await apply({ ...reaction, userId: "77" }), false);
  assert.equal(await apply({ ...reaction, channelId: "55" }), false);
  assert.equal(await apply({ ...reaction, guildId: "99" }), false);
  assert.equal(await apply(reaction, "/new"), false);
  assert.equal(authorization.length, 0);
  state.allowed = false;
  assert.equal(await recheckFluxerMenu(ctx, transport, reaction, expected, "model", deps), undefined);
  assert.equal(await apply(), false);
  state.allowed = true;
  state.route = { ...route, agentId: "other", sessionKey: "agent:other:wrong" };
  assert.equal(await apply(), false);
  state.route = route;
  state.session = "replaced";
  assert.equal(await apply(), false);
  state.session = expected.sessionId;
  state.revision = "replaced";
  assert.equal(await apply(), false);
  assert.equal(dispatched.length, 0);
  state.revision = expected.lifecycleRevision;
  assert.equal(await apply(), true);
  const [turn] = dispatched;
  assert.equal(turn.ctxPayload.sender.id, reaction.userId);
  assert.equal(turn.ctxPayload.reply.nativeChannelId, reaction.channelId);
  assert.equal(turn.ctxPayload.messageId, reaction.messageId);
  assert.deepEqual(turn.ctxPayload.command, {
    kind: "text-slash", name: "reasoning", body: "/reasoning on", authorized: true,
  });
  assert.equal(turn.route.sessionKey, route.sessionKey);
});

test("replacement during context preparation fails the last read before dispatch", async () => {
  const { ctx, transport, deps, state, dispatched } = harness();
  ctx.channelRuntime.inbound.buildContext = input => { state.session = "new"; return input; };
  assert.equal(await dispatchFluxerMenuSelection(ctx, transport, reaction, expected, "/verbose on", log, deps), false);
  assert.equal(dispatched.length, 0);
});

test("a change from raw to scoped grants invalidates a prepared reaction before dispatch", async () => {
  const config = structuredClone(cfg) as any;
  const settings = config.channels[channel];
  const { ctx, transport, deps, dispatched, authorization } = harness(config);
  ctx.channelRuntime.inbound.buildContext = input => {
    settings.accounts.other = { enabled: true, origin: "https://second.invalid", token: "other" };
    return input;
  };
  await assert.rejects(dispatchFluxerMenuSelection(ctx, transport, reaction, expected, "/verbose on", log, deps),
    /command account scope changed/);
  assert.equal(authorization[0].ctx.SenderId, reaction.userId);
  assert.equal(dispatched.length, 0);
});

test("multi-origin DM admission and the SDK context builder receive the raw ID", async () => {
  const config = structuredClone(cfg) as any;
  config.channels[channel].accounts = {
    lab: { ...lab, dm: { policy: "allowlist", allowFrom: ["33"] } },
    other: { enabled: true, origin: "https://second.invalid", token: "other" },
  };
  const { ctx, transport, deps, dispatched } = harness(config);
  const input = { ...message, scope: "direct", guildId: undefined, text: "/status" } satisfies FluxerMessage;
  const ingress = { ingress: { admission: "dispatch" } };
  let admitted = false;
  Object.assign(ctx.channelRuntime.inbound, { ingress: { async resolveStable(input: any) {
    assert.equal(input.subject.stableId, message.senderId);
    assert.deepEqual(input.allowFrom, [message.senderId]);
    return admitted ? ingress : { ingress: { admission: "drop" } };
  } } });
  await dispatchInbound(ctx, transport, input, log, undefined, undefined, undefined, deps);
  assert.equal(dispatched.length, 0);
  admitted = true;
  await dispatchInbound(ctx, transport, input, log, undefined, undefined, undefined, deps);
  const [{ ctxPayload }] = dispatched;
  assert.equal(ctxPayload.channelIngress, ingress);
  assert.equal(ctxPayload.sender.id, message.senderId);
  assert.equal(ctxPayload.extra.SenderId, "lab:33");
  assert.equal(ctxPayload.extra.NativeDirectUserId, message.senderId);
});

test("the top-level disable switch invalidates prepared named-account text and reaction commands", async (t) => {
  for (const kind of ["text", "reaction"] as const) {
    await t.test(kind, async () => {
      const config = structuredClone(cfg) as any;
      const settings = config.channels[channel];
      settings.accounts = { "work-bot": { ...lab, origin: "https://work.invalid" } };
      const { ctx, transport, deps, dispatched, authorization } = harness(config);
      ctx.account = resolveAccount(config, {}, "work-bot");
      ctx.channelRuntime.inbound.buildContext = input => {
        assert.equal((input as any).command.authorized, true);
        settings.enabled = false;
        return input;
      };
      const pending = kind === "text"
        ? dispatchInbound(ctx, transport, { ...message, text: "/verbose on" }, log, undefined, undefined, undefined, deps)
        : dispatchFluxerMenuSelection(ctx, transport, reaction, { ...expected, sessionKey: "agent:example:fluxer-for-openclaw:channel:work-bot-22" }, "/verbose on", log, deps);
      await assert.rejects(pending, /command account scope changed/);
      assert.equal(authorization.length, 1);
      assert.equal(dispatched.length, 0);
    });
  }
});

const sdkRoot = process.env.OPENCLAW_SDK_ROOT;
test("real SDK keeps command and owner authorization scoped on final context", {
  skip: !sdkRoot && "Set OPENCLAW_SDK_ROOT to a pinned OpenClaw SDK checkout.",
}, async (t) => {
  const sdk = (module: string) => import(pathToFileURL(join(sdkRoot!, "dist", "plugin-sdk", module + ".js")).href);
  const { buildChannelInboundEventContext } = await sdk("channel-inbound");
  const { resolveCommandAuthorizationAsync } = await sdk("command-auth-native");
  const { resolveStableChannelMessageIngress } = await sdk("channel-ingress-runtime");
  const scenarios = [
    { name: "same-origin bare", origin: "https://first.invalid/", grant: "33", sender: "33", owner: true, command: true },
    { name: "multi-origin bare", origin: "https://second.invalid", grant: "33", sender: "lab:33", owner: false, command: false },
    { name: "multi-origin other account", origin: "https://second.invalid", grant: "other:33", sender: "lab:33", owner: false, command: false },
    { name: "multi-origin scoped", origin: "https://second.invalid", grant: "lab:33", sender: "lab:33", owner: true, command: true },
  ];
  for (const { name, origin, grant, sender, owner, command } of scenarios) {
    await t.test(name, async () => {
      const config = structuredClone(cfg) as any;
      config.commands = { allowFrom: { [channel]: [grant] }, ownerAllowFrom: [grant] };
      config.channels[channel].accounts = {
        lab: { ...lab, dm: { policy: "allowlist", allowFrom: ["33"] } },
        other: { enabled: false, origin, token: "other" },
      };
      const { ctx, transport, deps, dispatched } = harness(config);
      ctx.channelRuntime.inbound.buildContext = buildChannelInboundEventContext;
      Object.assign(ctx.channelRuntime.inbound, { ingress: { resolveStable: resolveStableChannelMessageIngress } });
      deps.authorize = resolveCommandAuthorizationAsync;

      for (const [scope, body] of [
        ["channel", "ordinary chat"], ["direct", "ordinary chat"], ["channel", "/verbose on"],
      ] as const) {
        const inbound = scope === "direct" ? { ...message, scope, guildId: undefined, text: body } : { ...message, text: body };
        await dispatchInbound(ctx, transport, inbound, log, undefined, undefined, undefined, deps);
        const turn = dispatched.at(-1);
        assert.equal(turn?.ctxPayload.BodyForAgent, body);
        const payload = turn.ctxPayload;
        const authority = await resolveCommandAuthorizationAsync({
          cfg: config, ctx: payload, commandAuthorized: payload.CommandAuthorized,
        });
        const suppressed = sender !== message.senderId && body === "ordinary chat";
        assert.equal(authority.senderIsOwner, owner, scope + ": " + body);
        assert.equal(authority.isAuthorizedSender, command && !suppressed, scope + ": " + body);
        assert.equal(payload.SenderId, sender);
        assert.equal(payload.CommandInterpretationSuppressed === true, suppressed);
        if (scope === "direct") assert.equal(payload.NativeDirectUserId ?? payload.SenderId, message.senderId);
      }
      assert.equal(dispatched.length, 3);
    });
  }
});

test("inbound authority follows the SDK live snapshot before and during turn preparation", {
  skip: !sdkRoot && "Set OPENCLAW_SDK_ROOT to a pinned OpenClaw SDK checkout.",
}, async (t) => {
  const snapshotUrl = pathToFileURL(join(sdkRoot!, "dist", "plugin-sdk", "runtime-config-snapshot.js")).href;
  const { setRuntimeConfigSnapshot, getRuntimeConfigSnapshot, clearRuntimeConfigSnapshot } = await import(snapshotUrl);
  const sdkUrl = (module: string) => pathToFileURL(join(sdkRoot!, "dist", "plugin-sdk", module + ".js")).href;
  const { buildChannelInboundEventContext } = await import(sdkUrl("channel-inbound"));
  const { resolveCommandAuthorizationAsync } = await import(sdkUrl("command-auth-native"));
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (specifier === "openclaw/plugin-sdk/runtime-config-snapshot") return { url: snapshotUrl, shortCircuit: true };
    if (specifier === "openclaw/plugin-sdk/command-auth-native") return { url: sdkUrl("command-auth-native"), shortCircuit: true };
    return next(specifier, context);
  } });
  t.after(() => { hooks.deregister(); clearRuntimeConfigSnapshot(); });

  const config = structuredClone(cfg) as any;
  const launch = () => {
    setRuntimeConfigSnapshot(config);
    return harness(getRuntimeConfigSnapshot());
  };
  const dispatch = (fixture: ReturnType<typeof launch>, body: string) =>
    dispatchInbound(fixture.ctx, fixture.transport, { ...message, text: body },
      log, undefined, undefined, undefined, {});
  const addOrigin = () => {
    const changed = structuredClone(config);
    changed.channels[channel].accounts.other = { enabled: true, origin: "https://second.invalid", token: "other" };
    setRuntimeConfigSnapshot(changed);
  };

  for (const granted of [true, false]) {
    await t.test(granted ? "publish grant before status" : "revoke grant before status", async () => {
      const withGrant = structuredClone(config);
      withGrant.commands = { allowFrom: { [channel]: [message.senderId] } };
      setRuntimeConfigSnapshot(granted ? config : withGrant);
      const fixture = harness(getRuntimeConfigSnapshot());
      setRuntimeConfigSnapshot(granted ? withGrant : config);
      fixture.ctx.channelRuntime.inbound.buildContext = buildChannelInboundEventContext;
      const nativeResults: boolean[] = [];
      const recordDispatch = fixture.ctx.channelRuntime.inbound.dispatch;
      fixture.ctx.channelRuntime.inbound.dispatch = async input => {
        await recordDispatch(input);
        const authority = await resolveCommandAuthorizationAsync({
          cfg: input.cfg, ctx: input.ctxPayload, commandAuthorized: input.ctxPayload.CommandAuthorized,
        });
        nativeResults.push(authority.isAuthorizedSender);
      };
      await dispatch(fixture, "/status");
      assert.deepEqual(nativeResults, [granted]);
      assert.equal(fixture.dispatched[0].ctxPayload.CommandAuthorized, granted);
    });
  }

  for (const granted of [true, false]) {
    await t.test(granted ? "publish grant during delegated reset preparation" :
      "revoke grant at delegated reset handoff", async () => {
      const withGrant = structuredClone(config);
      withGrant.commands = { allowFrom: { [channel]: [message.senderId] } };
      setRuntimeConfigSnapshot(granted ? config : withGrant);
      const fixture = harness(getRuntimeConfigSnapshot());
      const changed = granted ? withGrant : config;
      fixture.ctx.channelRuntime.inbound.buildContext = input => {
        if (granted) setRuntimeConfigSnapshot(changed);
        return buildChannelInboundEventContext(input);
      };
      const recordDispatch = fixture.ctx.channelRuntime.inbound.dispatch;
      fixture.ctx.channelRuntime.inbound.dispatch = async input => {
        if (!granted) setRuntimeConfigSnapshot(changed);
        await recordDispatch(input);
      };
      await assert.rejects(dispatch(fixture, "/new"), /command configuration changed/);
      assert.deepEqual(fixture.dispatched, []);
      await dispatch(fixture, "/new");
      const [{ cfg: dispatchConfig, ctxPayload }] = fixture.dispatched;
      const authority = await resolveCommandAuthorizationAsync({
        cfg: dispatchConfig, ctx: ctxPayload, commandAuthorized: ctxPayload.CommandAuthorized,
      });
      assert.equal(authority.isAuthorizedSender, granted);
    });
  }

  await t.test("recognize a newly published reset trigger on a multi-origin account", async () => {
    const initial = structuredClone(config);
    initial.channels[channel].accounts.other = { enabled: true, origin: "https://second.invalid", token: "other" };
    initial.commands = { allowFrom: { [channel]: ["lab:33"] } };
    setRuntimeConfigSnapshot(initial);
    const fixture = harness(getRuntimeConfigSnapshot());
    fixture.ctx.channelRuntime.inbound.buildContext = buildChannelInboundEventContext;
    setRuntimeConfigSnapshot({ ...structuredClone(initial), session: { resetTriggers: ["freshstart"] } });
    await dispatch(fixture, "freshstart");
    assert.equal(fixture.dispatched.length, 1);
    const [{ cfg: dispatchConfig, ctxPayload }] = fixture.dispatched;
    assert.deepEqual(dispatchConfig.session.resetTriggers, ["freshstart"]);
    assert.notEqual(ctxPayload.CommandInterpretationSuppressed, true);
    const authority = await resolveCommandAuthorizationAsync({
      cfg: dispatchConfig, ctx: ctxPayload, commandAuthorized: ctxPayload.CommandAuthorized,
    });
    assert.equal(authority.isAuthorizedSender, true);
  });

  await t.test("publish second origin before turn preparation", async () => {
    const fixture = launch();
    addOrigin();
    await dispatch(fixture, "ordinary chat");
    assert.equal(fixture.dispatched.length, 1);
    assert.equal(fixture.dispatched[0].ctxPayload.extra.SenderId, "lab:33");
  });

  await t.test("publish second origin during turn preparation", async () => {
    const fixture = launch();
    fixture.ctx.channelRuntime.inbound.buildContext = input => { addOrigin(); return input; };
    await assert.rejects(dispatch(fixture, "ordinary chat"), /command account scope changed/);
    assert.deepEqual(fixture.dispatched, []);
  });

  await t.test("unrelated reload before preparation, disable at native handoff", async () => {
    const fixture = launch();
    const refreshed = { ...structuredClone(config), commands: { text: true } };
    setRuntimeConfigSnapshot(refreshed);
    const beforeHandoff = fixture.ctx.channelRuntime.inbound.dispatch;
    fixture.ctx.channelRuntime.inbound.dispatch = async input => {
      const disabled = structuredClone(refreshed);
      disabled.channels[channel].enabled = false;
      setRuntimeConfigSnapshot(disabled);
      return beforeHandoff(input);
    };
    await assert.rejects(dispatch(fixture, "ordinary chat"), /command account scope changed/);
    assert.deepEqual(fixture.dispatched, []);
  });
});

test("stop command normalization applies text transformations without changing the user message", () => {
  const text = "Assistant assistant /status\\n";
  assert.deepEqual(normalizeStopCommandText(text, [/\bassistant\b/gi]), [
    text, "/status", "/status",
  ]);
  assert.deepEqual(normalizeStopCommandText(text), [
    text, "Assistant assistant /status",
  ]);
});

test("DM handoff rejects a cleared snapshot and admission rejects invalid refreshed policy", async () => {
  const account = { ...lab, origin: "https://fluxer.example", dm: { policy: "open", allowFrom: ["*"] } };
  const initial = { channels: channelsFor(account) };
  const refreshed = structuredClone(initial);
  const direct = { ...message, scope: "direct" as const, guildId: undefined, text: "hello" };
  const { ctx, transport, deps, dispatched } = harness(initial);
  let live: typeof initial | undefined = refreshed;
  let ingressCalls = 0;
  Object.assign(ctx.channelRuntime.inbound, { ingress: { resolveStable: async () => {
    ingressCalls++;
    live = undefined;
    return { ingress: { admission: "dispatch" } };
  } } });
  const commands = { ...deps, readConfig: () => live };
  await assert.rejects(dispatchInbound(ctx, transport, direct, log, undefined, undefined, undefined, commands),
    /configuration changed/);
  assert.equal(dispatched.length, 0);
  assert.equal(ingressCalls, 1);

  live = { channels: channelsFor({ ...account, dm: { ...account.dm, allowFrom: [] } }) };
  await dispatchInbound(ctx, transport, direct, log, undefined, undefined, undefined, commands);
  assert.equal(ingressCalls, 1);
  assert.equal(dispatched.length, 0);
});

test("queued reload failures identify the rejected turn and respect attachment ownership", { timeout: 10000 }, async t => {
  const { mkdtemp, writeFile, rm, readFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { storeAttachments } = await import("../src/inbound-attachments.ts");
  const dir = await mkdtemp(join(tmpdir(), "fluxer-reload-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const origin = "https://fluxer.example";
  const file = { id: "77", kind: "file" as const, fileName: "note.txt", size: 1,
    contentType: "text/plain", url: origin + "/attachments/22/77/note.txt" };
  t.mock.method(globalThis, "fetch", async () => new Response("a"));

  for (const stage of ["preparation", "before record", "after record", "other failure", "stop"]) {
    for (const trace of [false, true]) {
      await t.test(stage + (trace ? " with trace" : " without trace"), async () => {
        const path = join(dir, stage + "-" + trace);
        const initial = { channels: channelsFor({ ...lab, origin, dm: { policy: "pairing" } }) };
        let live = initial;
        const { ctx, transport, deps } = harness(initial);
        const direct = stage === "before record" || stage === "after record";
        const incoming = direct ? { ...message, scope: "direct" as const, guildId: undefined, mentionedIds: [] } : message;
        const errors: string[] = [], sends: string[] = [], accepted: string[] = [];
        const rejected = Promise.withResolvers<void>(), next = Promise.withResolvers<void>();
        let staged = false;
        let started: string | undefined, failed: string | undefined;
        Object.assign(ctx, { isDiagnosticFlagEnabled: () => trace });
        Object.assign(ctx.channelRuntime.inbound, { ingress: { resolveStable: async () => ({ ingress: { admission: "dispatch" } }) } });
        transport.send = async (_target, text) => {
          sends.push(text);
          if (text === "Stop requested.") rejected.resolve();
          return "999";
        };
        transport.storeAttachments = async (_message, signal) => {
          const result = await storeAttachments([file], [origin], "22", signal!, async stream => {
            for await (const _ of stream) { /* consume */ }
            await writeFile(path, "a");
            return { id: "77", path, size: 1, contentType: "text/plain" };
          });
          staged = result.stored.length === 1;
          if (stage === "preparation") {
            live = structuredClone(initial);
            live.channels[channel].accounts.lab.enabled = false;
          }
          return result;
        };
        ctx.channelRuntime.inbound.dispatch = async input => {
          if (input.ctxPayload.messageId === message.id) {
            if (stage === "other failure") throw new Error("Fluxer command configuration changed; send a new request.");
            if (stage === "stop") {
              enqueue({ ...incoming, id: "103", text: "/stop" });
              await rejected.promise;
            }
            if (stage === "after record") {
              input.assertAuthority();
              await input.afterRecord();
            }
            live = structuredClone(initial);
            if (stage === "before record") live.channels[channel].accounts.lab.origin = "https://other.invalid";
          }
          input.assertAuthority();
          accepted.push(input.ctxPayload.messageId);
          if (input.ctxPayload.messageId === "102") next.resolve();
        };
        const enqueue = createInboundQueue(ctx, transport, (level, event, details) => {
          if (event === "dispatch_started" && !started) started = details?.correlation;
          if (level !== "error" && event !== "dispatch_cancelled") return;
          errors.push(event);
          failed = details?.correlation;
          rejected.resolve();
        }, text => text === "/stop", undefined, undefined, { ...deps, readConfig: () => live });
        const turn = { ...incoming, text: "caption", inboundAttachments: { attachments: [file], failures: new Set() } };
        enqueue(turn);
        await rejected.promise;
        live = structuredClone(initial);
        enqueue(turn); // A rejected turn must not run again on gateway replay.
        enqueue({ ...incoming, id: "102", text: "next" });
        await next.promise;
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(staged, true);
        assert.deepEqual(accepted, ["102"]);
        assert.deepEqual(sends, stage === "stop" ? ["Stop requested."] : []);
        if (stage === "stop") assert.deepEqual(errors, trace ? ["dispatch_cancelled"] : []);
        else if (stage === "other failure") assert.deepEqual(errors, [trace ? "dispatch_failed" : "inbound_dispatch_failed"]);
        else assert.deepEqual(errors, ["inbound_config_changed"]);
        if (trace && stage !== "preparation") {
          assert.ok(started);
          assert.equal(failed, started);
        }
        if (stage === "after record" || stage === "other failure") assert.equal(await readFile(path, "utf8"), "a");
        else await assert.rejects(readFile(path), { code: "ENOENT" });
      });
    }
  }
});

test("standalone /approve aliases in either order pass a waiting turn, not ordinary text", { timeout: 5000 }, async t => {
  const { ctx, transport, deps, state } = harness();
  const waiting = Promise.withResolvers<void>();
  t.after(() => waiting.resolve());
  const seen: string[] = [];
  ctx.channelRuntime.inbound.dispatch = async (input: any) => {
    input.assertAuthority();
    seen.push(input.ctxPayload.message.rawBody);
    if (input.ctxPayload.messageId === "101") await waiting.promise;
  };
  const enqueue = createInboundQueue(ctx, transport, log, () => false, undefined, undefined, deps);
  const tick = () => new Promise(resolve => setImmediate(resolve));
  enqueue({ ...message, text: "<@44> working" });
  await tick();
  let id = 102;
  const send = (text: string) => enqueue({ ...message, id: String(id++), text: "<@44> " + text });
  for (const text of ["follow-up", "/approve abc123 unknown", "/approve abc123 once /new", "/approve deny abc123\nnext"]) send(text);
  state.allowed = false;
  send("/approve reject abc123");
  await tick();
  assert.deepEqual(seen, ["working"]);
  state.allowed = true;
  const choices = ["allow", "once", "allow-once", "allowonce", "always", "allow-always", "allowalways", "deny", "reject", "block"];
  const commands = choices.flatMap(choice => ["/approve abc123 " + choice, "/approve " + choice + " system-agent:abc123"]);
  for (const command of commands) send(command);
  await tick();
  assert.deepEqual(seen, ["working", ...commands]);
});

test("only an authorized standalone /stop can skip a required mention", {
  skip: !sdkRoot && "Requires an installed OpenClaw peer SDK", timeout: 5000,
}, async t => {
  const { ctx, transport, deps, state, authorization } = harness();
  const running = Promise.withResolvers<void>();
  t.after(() => running.resolve());
  const signals: AbortSignal[] = [];
  const replies: unknown[][] = [];
  transport.send = async (...args) => { replies.push(args.slice(0, 3)); return "910"; };
  ctx.channelRuntime.inbound.dispatch = async (input: any) => {
    input.assertAuthority();
    signals.push(input.replyOptions.abortSignal);
    await running.promise;
  };
  const enqueue = createInboundQueue(ctx, transport, log, text => text === "/stop" || text === "stop", undefined, undefined, deps);
  const tick = () => new Promise(resolve => setImmediate(resolve));
  enqueue({ ...message, text: "<@44> working" });
  await tick();
  const stop = { ...message, text: "/stop", mentionedIds: [] };
  let id = 102;
  const send = (change: Partial<FluxerMessage>) => enqueue({ ...stop, id: String(id++), ...change });
  for (const change of [{ text: "stop" }, { text: "/status" }, { mentionedIds: ["88"] },
    { referenceId: "77", referencedAuthorId: "88" }, { senderId: "55", senderIsBot: true },
    { voiceMessage: {} }, { channelId: "23" }]) send(change);
  await tick();
  assert.equal(authorization.length, 0);
  state.allowed = false;
  send({});
  await tick();
  assert.equal(authorization.length, 1);
  assert.deepEqual(replies, []);
  assert.equal(signals[0].aborted, false);
  state.allowed = true;
  const allowed = { ...stop, id: "200" };
  enqueue(allowed);
  enqueue(allowed);
  await tick();
  assert.equal(signals[0].aborted, true);
  assert.equal(signals.length, 1);
  assert.deepEqual(replies, [["22", "Stop requested.", "200"]]);
});

test("the approval queue reports a changed snapshot once without a stop target", async () => {
  for (const trace of [false, true]) {
    let live = structuredClone(cfg);
    const { ctx, transport, deps } = harness(live);
    Object.assign(ctx, { isDiagnosticFlagEnabled: () => trace });
    const errors: string[] = [];
    ctx.channelRuntime.inbound.dispatch = async input => {
      live = structuredClone(live);
      input.assertAuthority();
      errors.push("unexpected approval");
    };
    const enqueue = createInboundQueue(ctx, transport, (level, event) => {
      if (level === "error") errors.push(event);
    }, () => false, undefined, undefined, { ...deps, readConfig: () => live });
    enqueue({ ...message, text: "/approve abc123 deny" });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(errors, ["inbound_config_changed"]);
  }
});

test("inbound handoff cannot dispatch a late-classified stop", { timeout: 5000 }, async () => {
  const initial = { channels: channelsFor({ ...lab, access: { communityIds: ["11"] } }) };
  const { ctx, transport, deps } = harness(initial);
  const started = Promise.withResolvers<void>();
  const settled = Promise.withResolvers<void>();
  const drained = Promise.withResolvers<void>();
  const calls: string[] = [];
  let snapshot = initial;
  const refreshed = structuredClone(initial);
  ctx.channelRuntime.inbound.buildContext = (input: any) => ({
    ...input, commandText: input.messageId === "103" ? "/stop" : input.message.rawBody,
  });
  const errors: string[] = [];
  ctx.channelRuntime.inbound.dispatch = async (input: any) => {
    if (input.ctxPayload.messageId === "104") input.ctxPayload.commandText = "/stop";
    input.assertAuthority();
    calls.push(input.ctxPayload.messageId);
    if (input.ctxPayload.messageId === "101") {
      started.resolve();
      await settled.promise;
    }
    if (input.ctxPayload.messageId === "105") drained.resolve();
  };
  const enqueue = createInboundQueue(ctx, transport, (level, event) => {
    if (level === "error") errors.push(event);
  }, (text, cfg) => text === "/stop" || (text === "pending text" && cfg === refreshed),
  undefined, undefined, { ...deps, readConfig: () => snapshot });
  try {
    enqueue({ ...message, text: "work" });
    await started.promise;
    enqueue({ ...message, id: "102", text: "pending text" });
    snapshot = refreshed;
    enqueue({ ...message, id: "103", text: "ordinary text" });
    enqueue({ ...message, id: "104", text: "ordinary text" });
    enqueue({ ...message, id: "105", text: "/new" });
    settled.resolve();
    await drained.promise;
    assert.deepEqual(calls, ["101", "105"]);
    assert.deepEqual(errors, ["inbound_dispatch_failed"]);
  } finally { settled.resolve(); }
});

const noStopTarget = "No matching active Fluxer request to stop here. Background work may still be running.";

test("idle /stop checks access and reply settings without dispatching a turn", async () => {
  const { ctx, transport, deps, state, dispatched, authorization } = harness({
    channels: channelsFor({ ...lab, behavior: { messages: { replyToMode: "off" } } }),
  });
  const replies: unknown[][] = [];
  transport.send = async (...args) => { replies.push(args.slice(0, 3)); return "910"; };
  const enqueue = createInboundQueue(ctx, transport, log, text => text === "/stop", undefined, undefined, deps);
  state.allowed = false;
  enqueue({ ...message, text: "<@44> /stop" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(replies, []);
  state.allowed = true;
  const stop = { ...message, id: "102", text: "<@44> /stop" };
  enqueue(stop);
  enqueue(stop);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(replies, [["22", noStopTarget, undefined]]);
  assert.equal(authorization.length, 2);
  assert.deepEqual(dispatched, []);
});

test("idle DM /stop cannot start pairing or bypass direct admission", async () => {
  const { ctx, transport, deps, dispatched, authorization } = harness({
    channels: channelsFor({ ...lab, dm: { policy: "pairing" } }),
  });
  const errors: string[] = [];
  const replies: string[] = [];
  let checks = 0;
  Object.assign(ctx.channelRuntime.inbound, { ingress: { resolveStable: async () => {
    checks++;
    return { ingress: { admission: "pairing-required" } };
  } } });
  transport.send = async (_id, text) => { replies.push(text); return "910"; };
  const enqueue = createInboundQueue(ctx, transport, (_level, event) => errors.push(event),
    text => text === "/stop", undefined, undefined, deps);
  enqueue({ ...message, scope: "direct", guildId: undefined, mentionedIds: [], text: "/stop" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(checks, 1);
  assert.deepEqual(authorization, []);
  assert.deepEqual(dispatched, []);
  assert.deepEqual(replies, []);
  assert.deepEqual(errors, []);
});

for (const bare of [false, true]) test(`a public thread ${bare ? "bare" : "addressed"} /stop cannot acquire a replacement turn during thread inspection`, {
  skip: bare && !sdkRoot && "Requires an installed OpenClaw peer SDK", timeout: 5000,
}, async t => {
  const { ctx, transport, deps } = harness();
  const first = Promise.withResolvers<void>();
  const rest = Promise.withResolvers<void>();
  const inspecting = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  t.after(() => { first.resolve(); rest.resolve(); resume.resolve(); });
  const signals = new Map<string, AbortSignal>();
  const replies: unknown[][] = [];
  transport.inspectThread = async event => {
    if (event.id === "103") { inspecting.resolve(); await resume.promise; }
    return { parentId: "22", created: 100 };
  };
  transport.resolveCommunityChannelMetadata = async () => ({ kind: "text" });
  transport.send = async (...args) => { replies.push(args.slice(0, 3)); return "910"; };
  ctx.channelRuntime.inbound.dispatch = async input => {
    input.assertAuthority();
    const id = input.ctxPayload.messageId;
    signals.set(id, input.replyOptions.abortSignal);
    await (id === "101" ? first : rest).promise;
  };
  const enqueue = createInboundQueue(ctx, transport, log, text => text === "/stop", undefined, undefined, deps);
  const send = (id: string, text: string) => enqueue({ ...message, id, channelId: "70", publicThread: true, text,
    ...(bare && text === "<@44> /stop" ? { text: "/stop", mentionedIds: [] } : {}) });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  send("101", "<@44> first");
  await tick();
  assert.ok(signals.has("101"));
  send("102", "<@44> next");
  send("103", "<@44> /stop");
  await inspecting.promise;
  await tick();
  assert.deepEqual([...signals.keys()], ["101"]);
  first.resolve();
  await tick();
  assert.ok(signals.has("102"));
  resume.resolve();
  await tick();
  assert.equal(signals.get("102")!.aborted, false);
  assert.deepEqual(replies, [["70", noStopTarget, "103"]]);
  send("104", "<@44> /stop");
  await tick();
  assert.equal(signals.get("102")!.aborted, true);
  assert.deepEqual(replies[1], ["70", "Stop requested.", "104"]);
});

test("/stop cancels only the active conversation dispatch and remembers idle replays", { timeout: 5000 }, async () => {
  const { ctx, transport, deps, state, authorization } = harness({
    channels: channelsFor({ ...lab, access: { communityIds: ["11"] }, behavior: { requireMention: true } }),
  });
  const errors: string[] = [];
  const ready = Promise.withResolvers<AbortSignal>();
  const running = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  const calls: any[] = [];
  const replies: unknown[][] = [];
  transport.send = async (...args) => { replies.push(args); if (args[2] === "105") stopped.resolve(); return "9345"; };
  ctx.channelRuntime.inbound.dispatch = async (input: any) => {
    input.assertAuthority();
    calls.push(input);
    ready.resolve(input.replyOptions.abortSignal);
    await running.promise;
  };
  const enqueue = createInboundQueue(ctx, transport, (_level, event) => {
    if (event === "inbound_dispatch_failed") errors.push(event);
  }, text => text === "/stop", undefined, undefined, deps);
  const stop = { ...message, id: "102", text: "<@44> /stop" };
  enqueue({ ...stop, id: "106" }); // observed while idle; cannot acquire a later target
  enqueue({ ...message, text: "<@44> work" });
  try {
    const signal = await ready.promise;
    state.allowed = false;
    enqueue(stop);
    await new Promise(resolve => setImmediate(resolve));
    state.allowed = true;
    enqueue({ ...stop, id: "106" });
    enqueue({ ...stop, id: "103", channelId: "23" });
    enqueue({ ...stop, id: "104", text: "/stop", mentionedIds: [], referenceId: "99", referencedAuthorId: "88" });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(signal.aborted, false);
    assert.deepEqual(replies.map(args => args.slice(0, 3)), [["22", noStopTarget, "106"], ["23", noStopTarget, "103"]]);
    enqueue({ ...stop, id: "105" });
    await stopped.promise;
    assert.equal(signal.aborted, true);
    assert.equal(transport.signal.aborted, false);
    assert.equal(calls.length, 1, "stop must not dispatch a host-wide stop command");
    enqueue({ ...stop, id: "107" });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(replies.map(args => args.slice(0, 3)), [
      ["22", noStopTarget, "106"], ["23", noStopTarget, "103"],
      ["22", "Stop requested.", "105"], ["22", "Stop already requested.", "107"],
    ]);
    assert.equal(authorization.length, 5);
    assert.deepEqual(errors, []);
  } finally { running.resolve(); }
});

test("an overlapping steer cannot displace the active stop or community reply scope", { timeout: 10000 }, async t => {
  const { ctx, transport, deps } = harness();
  const hold = Promise.withResolvers<void>();
  t.after(() => hold.resolve());
  const inputs: any[] = [];
  const anchors = new Set<string>();
  deps.onAdmittedCommunityDispatch = turn => {
    anchors.add(turn.anchor);
    return () => { anchors.delete(turn.anchor); };
  };
  ctx.channelRuntime.inbound.dispatch = async (input: any) => {
    inputs.push(input);
    await input.replyOptions.turnAdoptionLifecycle.onAdopted();
    if (inputs.length === 1) await hold.promise;
    else return { dispatchResult: { deferredToActiveRun: "steer" } } as any;
  };
  const notices: string[] = [];
  transport.send = async (_, text) => { notices.push(text); return "9345"; };
  const enqueue = createInboundQueue(ctx, transport, log, text => text === "/stop", undefined, undefined, deps);
  enqueue({ ...message, text: "<@44> work" });
  enqueue({ ...message, id: "102", text: "<@44> /steer correction" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(inputs.length, 2);
  // A queued callback can outlive its own dispatch. It must not reopen that scope.
  await inputs[1].replyOptions.onPreparedAgentRunStart?.({ runId: "late" });
  assert.deepEqual([...anchors], ["101"]);
  enqueue({ ...message, id: "103", text: "<@44> /stop" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(notices, ["Stop requested."]);
  assert.equal(inputs[0].replyOptions.abortSignal.aborted, true);
  assert.equal(inputs[1].replyOptions.abortSignal.aborted, false);
  hold.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(anchors.size, 0);
});

test("a deferred follow-up owns its scope and /stop from actual run start until settlement", { timeout: 10000 }, async t => {
  const { ctx, transport, deps } = harness();
  const hold = Promise.withResolvers<void>();
  t.after(() => hold.resolve());
  const inputs: any[] = [];
  const anchors = new Set<string>();
  deps.onAdmittedCommunityDispatch = turn => {
    anchors.add(turn.anchor);
    return () => { anchors.delete(turn.anchor); };
  };
  ctx.channelRuntime.inbound.dispatch = async (input: any) => {
    inputs.push(input);
    const lifecycle = input.replyOptions.turnAdoptionLifecycle;
    if (inputs.length === 1) {
      await lifecycle.onAdopted();
      await hold.promise;
    } else {
      lifecycle.onDeferred();
      return { dispatchResult: { deferredToActiveRun: "followup" } } as any;
    }
  };
  const notices: string[] = [];
  transport.send = async (_, text) => { notices.push(text); return "9345"; };
  const enqueue = createInboundQueue(ctx, transport, log, text => text === "/stop", undefined, undefined, deps);
  const tick = () => new Promise(resolve => setImmediate(resolve));
  enqueue({ ...message, text: "<@44> work" });
  enqueue({ ...message, id: "102", text: "<@44> /followup later" });
  await tick();
  assert.equal(inputs.length, 2);
  assert.deepEqual([...anchors], ["101"]);
  hold.resolve();
  await tick();
  assert.equal(anchors.size, 0);
  const opts = inputs[1].replyOptions;
  await opts.turnAdoptionLifecycle.onAdopted();
  await opts.onPreparedAgentRunStart?.({ runId: "next" });
  assert.deepEqual([...anchors], ["102"]);
  enqueue({ ...message, id: "103", text: "<@44> /stop" });
  await tick();
  assert.deepEqual(notices, ["Stop requested."]);
  assert.equal(opts.abortSignal.aborted, true);
  assert.equal(inputs[0].replyOptions.abortSignal.aborted, false);
  await opts.onQueuedFollowupSettled?.();
  assert.equal(anchors.size, 0);
});

for (const overlap of [true, false]) {
  test("queued DM question closes with the follow-up, " + (overlap ? "overlapping" : "after") + " dispatch", async () => {
    const { ctx, transport, deps } = harness({ channels: channelsFor({ ...lab, dm: { policy: "open", allowFrom: ["*"] } }) });
    const direct = { ...message, scope: "direct" as const, guildId: undefined, text: "later", mentionedIds: [] };
    const pending = new Set<FluxerMessage>();
    deps.questions = {
      standalone: () => undefined, reply: () => undefined,
      close: input => { pending.delete(input); },
    } as NonNullable<FluxerCommandIngress["questions"]>;
    let start!: () => void;
    let finish!: () => void;
    Object.assign(ctx.channelRuntime.inbound, { ingress: { resolveStable: async () => ({ ingress: { admission: "dispatch" } }) } });
    ctx.channelRuntime.inbound.dispatch = async ({ replyOptions }: any) => {
      replyOptions.turnAdoptionLifecycle.onDeferred();
      start = () => {
        finish = replyOptions.queuedDeliveryCorrelations[0].begin();
        replyOptions.onPreparedAgentRunStart({ runId: "next" });
        pending.add(direct);
      };
      if (overlap) start();
      return { dispatchResult: { deferredToActiveRun: "followup" } } as any;
    };
    const enqueue = createInboundQueue(ctx, transport, log, () => false, undefined, undefined, deps);
    enqueue(direct);
    await new Promise(resolve => setImmediate(resolve));
    if (!overlap) start();
    assert.equal(pending.has(direct), true, "still answering the queued question");
    finish();
    assert.equal(pending.has(direct), false, "no pending question after settlement without a finalizer");
  });
}

test("queued admission releases the source scope after delivery, including a dropped input", async () => {
  const { ctx, transport, deps } = harness();
  const inputs: any[] = [];
  const anchors = new Set<string>();
  deps.onAdmittedCommunityDispatch = turn => {
    anchors.add(turn.anchor);
    return () => { anchors.delete(turn.anchor); };
  };
  ctx.channelRuntime.inbound.dispatch = async (input: any) => {
    inputs.push(input);
    input.replyOptions.turnAdoptionLifecycle.onDeferred();
    return { dispatchResult: { deferredToActiveRun: "followup" } } as any;
  };
  const notices: string[] = [];
  transport.send = async (_, text) => { notices.push(text); return "9345"; };
  const enqueue = createInboundQueue(ctx, transport, log, text => text === "/stop", undefined, undefined, deps);
  enqueue({ ...message, text: "<@44> first" });
  enqueue({ ...message, id: "102", text: "<@44> later" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(anchors.size, 0);
  assert.equal(inputs.length, 2);
  const [first, second] = inputs.map(i => i.replyOptions);
  const finish = first.queuedDeliveryCorrelations[0].begin();
  await first.turnAdoptionLifecycle.onAdopted();
  first.onPreparedAgentRunStart({ runId: "first" });
  assert.deepEqual([...anchors], ["101"]);
  second.queuedDeliveryCorrelations[0].begin()({ visibleReplySent: false, failed: true });
  second.onPreparedAgentRunStart({ runId: "stale" });
  assert.deepEqual([...anchors], ["101"]);
  finish({ completed: true, failed: false, visibleReplySent: true });
  first.onPreparedAgentRunStart({ runId: "stale" });
  assert.equal(anchors.size, 0);
  enqueue({ ...message, id: "103", text: "<@44> /stop" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(notices, [noStopTarget]);
});

test("/stop reaches overlapping attachment preparation after the first run finishes", { timeout: 10000 }, async t => {
  const { ctx, transport, deps } = harness();
  const first = Promise.withResolvers<void>();
  const started = Promise.withResolvers<AbortSignal>();
  const release = Promise.withResolvers<void>();
  t.after(() => { first.resolve(); release.resolve(); });
  const calls: string[] = [];
  ctx.channelRuntime.inbound.dispatch = async (input: any) => {
    calls.push(input.ctxPayload.messageId);
    await input.replyOptions.turnAdoptionLifecycle.onAdopted();
    await first.promise;
  };
  transport.storeAttachments = async (_message, signal) => {
    started.resolve(signal!);
    await release.promise;
    return { stored: [], failures: new Set() };
  };
  const notices: string[] = [];
  transport.send = async (_, text) => { notices.push(text); return "9345"; };
  const enqueue = createInboundQueue(ctx, transport, log, text => text === "/stop", undefined, undefined, deps);
  enqueue({ ...message, text: "<@44> work" });
  enqueue({ ...message, id: "102", text: "<@44> media", inboundAttachments: {
    attachments: [{ id: "77", url: "https://fluxer.example/test", size: 1, kind: "file", fileName: "fixture.txt",
      contentType: "text/plain" }], failures: new Set<never>() } });
  const signal = await started.promise;
  first.resolve();
  await new Promise(resolve => setImmediate(resolve));
  enqueue({ ...message, id: "103", text: "<@44> /stop" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(notices, ["Stop requested."]);
  assert.ok(signal.aborted);
  release.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["101"]);
});

test("parallel chats keep approval, delayed stop and the replacement turn separate", { timeout: 5000 }, async t => {
  const { ctx, transport, deps } = harness({
    channels: channelsFor({ ...lab, access: { communityIds: ["11"] } }),
  });
  const first = Promise.withResolvers<void>();
  const rest = Promise.withResolvers<void>();
  const authorizing = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  t.after(() => { first.resolve(); rest.resolve(); resume.resolve(); });
  const signals = new Map<string, AbortSignal>();
  const replies: unknown[][] = [];
  const errors: string[] = [];
  const authorize = deps.authorize!;
  deps.authorize = async input => {
    if (input.ctx.CommandBody === "/stop" && input.ctx.From.endsWith(":22")) {
      authorizing.resolve();
      await resume.promise;
    }
    return authorize(input);
  };
  transport.send = async (...args) => { replies.push(args.slice(0, 3)); return "910"; };
  ctx.channelRuntime.inbound.dispatch = async input => {
    input.assertAuthority();
    const id = input.ctxPayload.messageId;
    signals.set(id, input.replyOptions.abortSignal);
    if (id !== "104") await (id === "101" ? first : rest).promise;
  };
  const enqueue = createInboundQueue(ctx, transport, (level, event) => {
    if (level === "error") errors.push(event);
  }, text => text === "/stop", undefined, undefined, deps);
  const send = (id: string, channelId: string, text = "work") => enqueue({ ...message, id, channelId, text });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  send("101", "22");
  send("102", "23");
  await tick();
  assert.deepEqual([...signals.keys()].sort(), ["101", "102"]);
  send("103", "22", "/stop");
  await authorizing.promise;
  send("104", "23", "/approve abc123 deny");
  send("105", "22");
  await tick();
  assert.ok(signals.has("104"));
  assert.ok(!signals.has("105"));
  send("106", "23", "/stop");
  await tick();
  assert.equal(signals.get("102")!.aborted, true, "B must not wait for A's stop authorization");
  first.resolve();
  await tick();
  assert.ok(signals.has("105"));
  resume.resolve();
  await tick();
  assert.equal(signals.get("102")!.aborted, true);
  assert.equal(signals.get("105")!.aborted, false);
  assert.deepEqual(replies, [["23", "Stop requested.", "106"], ["22", noStopTarget, "103"]]);
  assert.deepEqual(errors, []);
});

test("mention-free natural stop phrases still need a confirmed private text exemption", { timeout: 5000 }, async () => {
  const { ctx, transport, deps } = harness({
    channels: channelsFor({ ...lab, access: { communityIds: ["11"] },
      channelTypes: { privateText: { behavior: { requireMention: false } } } }),
  });
  const ready = Promise.withResolvers<AbortSignal>();
  const running = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<string>();
  let privateRoom = false;
  transport.resolveCommunityChannelMetadata = async () => ({ kind: "text", textVisibility: privateRoom ? "private" : "visible" });
  transport.send = async (_channelId, _text, replyTo) => { stopped.resolve(replyTo!); return "9345"; };
  ctx.channelRuntime.inbound.dispatch = async (input: any) => {
    ready.resolve(input.replyOptions.abortSignal);
    await running.promise;
  };
  const enqueue = createInboundQueue(ctx, transport, () => {},
    text => text === "stop", undefined, undefined, deps);
  enqueue({ ...message, text: "<@44> work" });
  try {
    const signal = await ready.promise;
    const stop = { ...message, id: "102", text: "stop", mentionedIds: [] };
    enqueue(stop);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(signal.aborted, false);
    privateRoom = true;
    enqueue({ ...stop, id: "103" });
    assert.equal(await stopped.promise, "103");
    assert.equal(signal.aborted, true);
    assert.equal(transport.signal.aborted, false);
  } finally { running.resolve(); }
});

test("native stop phrases cancel only the active Fluxer conversation, even with a shared SDK session", {
  skip: !sdkRoot && "Set OPENCLAW_SDK_ROOT to a pinned OpenClaw SDK checkout.",
  timeout: 15_000,
}, async (t) => {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const dir = await mkdtemp(join(tmpdir(), "fluxer-stop-"));
  const settings = { OPENCLAW_STATE_DIR: dir, OPENCLAW_CONFIG_PATH: join(dir, "openclaw.json") };
  const old = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  t.after(async () => {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    // SDK logging can finish a queued write after dispatch has settled.
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await writeFile(settings.OPENCLAW_CONFIG_PATH, JSON.stringify({
    plugins: { enabled: false }, logging: { file: join(dir, "fixture.log") },
  }));
  const sdkUrl = (module: string) => pathToFileURL(join(sdkRoot!, "dist", "plugin-sdk", module + ".js")).href;
  const { isAbortRequestText } = await import(sdkUrl("command-primitives-runtime"));
  const { resolveCommandAuthorizationAsync } = await import(sdkUrl("command-auth-native"));
  const { buildChannelInboundEventContext, dispatchChannelInboundTurn } = await import(sdkUrl("channel-inbound"));
  const hooks = registerHooks({ resolve(specifier, context, next) {
    const module = specifier.replace(/^openclaw\/plugin-sdk\//, "");
    if (["reply-chunking", "command-primitives-runtime", "channel-mention-gating", "routing", "command-auth-native"].includes(module)) {
      return { url: sdkUrl(module), shortCircuit: true };
    }
    return next(specifier, context);
  } });
  t.after(() => hooks.deregister());
  const isStop = await loadFluxerStopDetector();
  await t.test("ordinary community text survives the final command-only mention pass", async () => {
    const fixture = harness({
      ...cfg, messages: { groupChat: { mentionPatterns: [String.raw`^assistant(?=\s+stop$)`] } },
    });
    const text = String.raw`assistant\nstop`;
    const dispatched = Promise.withResolvers<string[]>();
    const ids: string[] = [];
    fixture.ctx.channelRuntime.inbound.dispatch = async (input: any) => {
      input.assertAuthority();
      ids.push(input.ctxPayload.message.rawBody);
      if (input.ctxPayload.messageId === "122") dispatched.resolve(ids);
    };
    const enqueue = createInboundQueue(fixture.ctx, fixture.transport, log, isStop, undefined, undefined, fixture.deps);
    enqueue({ ...message, id: "121", text });
    enqueue({ ...message, id: "122", text: "ordinary follow-up" });
    assert.deepEqual(await dispatched.promise, [text, "ordinary follow-up"]);
  });
  for (const snapshot of ["reloaded", "launch", "cleared"] as const) {
    await t.test(`a named main-scoped DM stops its active native route with a ${snapshot} snapshot and current token`, { timeout: 5000 }, async () => {
      const { resolveAgentRoute } = await import(sdkUrl("routing"));
      const { resolveStableChannelMessageIngress } = await import(sdkUrl("channel-ingress-runtime"));
      const { ctx, transport } = harness({
        channels: channelsFor({ ...lab, origin: "https://fluxer.example", dm: { policy: "open", allowFrom: ["*"] } }),
        agents: { list: [{ id: route.agentId, default: true }] },
        bindings: [{ agentId: route.agentId, match: { channel, accountId: "lab" } }],
        session: snapshot === "reloaded"
          ? { dmScope: "main", identityLinks: { linked: [`${channel}:${message.senderId}`] } }
          : { dmScope: "main" },
        commands: { text: true, allowFrom: { [channel]: [message.senderId] } },
      });
      const direct = { ...message, scope: "direct" as const, guildId: undefined, mentionedIds: [], text: "Working" };
      const active = Promise.withResolvers<string>();
      const stopped = Promise.withResolvers<void>();
      const ack = Promise.withResolvers<unknown[]>();
      const dispatchIds: string[] = [];
      let proofKey: string | undefined;
      Object.assign(ctx.channelRuntime.routing, { resolveAgentRoute });
      Object.assign(ctx.channelRuntime.inbound, {
        ingress: { resolveStable: resolveStableChannelMessageIngress },
        buildContext: buildChannelInboundEventContext,
        async dispatch(input: any) {
          dispatchIds.push(input.ctxPayload.MessageSid);
          active.resolve(input.ctxPayload.SessionKey);
          const signal = input.replyOptions.abortSignal;
          await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
          stopped.resolve();
        },
      });
      transport.send = async (...args) => { ack.resolve(args.slice(0, 3)); return "9345"; };
      let liveConfig = ctx.cfg;
      let rotateDuringAuthorization = false;
      const rotated = Promise.withResolvers<void>();
      const enqueue = createInboundQueue(ctx, transport, log, isStop, undefined, undefined, {
        async authorize(input) {
          const result = await resolveCommandAuthorizationAsync(input);
          if (rotateDuringAuthorization) {
            currentAccount().token = "synthetic-rotated-token";
            rotated.resolve();
          }
          return result;
        },
        readConfig: () => liveConfig,
        onAdmittedDmDispatch(turn) { proofKey = turn.sessionKey; },
      });
      if (snapshot === "reloaded") liveConfig = { ...liveConfig, session: { dmScope: "main" },
        channels: channelsFor({ ...lab, origin: "https://fluxer.example", behavior: { messages: { replyToMode: "all" } },
          dm: { policy: "open", allowFrom: ["*"], behavior: { messages: { replyToMode: "off" } } } }) };
      const currentAccount = () => (liveConfig ?? ctx.cfg).channels[channel].accounts.lab;
      enqueue(direct);
      const sessionKey = await active.promise;
      assert.equal(sessionKey, `agent:${route.agentId}:${channel}:lab:direct:${message.senderId}`);
      if (snapshot === "cleared") liveConfig = undefined;
      const launchToken = currentAccount().token;
      // A stale or missing account token must not authorize stopping the launch session.
      for (const [id, token] of [["103", "synthetic-rotated-token"], ["104", undefined]]) {
        currentAccount().token = token;
        enqueue({ ...direct, id: id!, text: "/stop" });
        await new Promise<void>(resolve => setImmediate(resolve));
      }
      currentAccount().token = launchToken;
      rotateDuringAuthorization = true;
      enqueue({ ...direct, id: "105", text: "/stop" });
      await rotated.promise;
      await new Promise<void>(resolve => setImmediate(resolve));
      rotateDuringAuthorization = false;
      currentAccount().token = launchToken;
      enqueue({ ...direct, id: "102", text: "/stop" });
      assert.deepEqual(await ack.promise, ["22", "Stop requested.", snapshot === "reloaded" ? undefined : "102"]);
      await stopped.promise;
      assert.equal(proofKey, sessionKey);
      assert.deepEqual(dispatchIds, ["101"], "stop cancels the existing dispatch, not a second turn");
    });
  }
  const { ctx, transport, state } = harness({
    channels: channelsFor({ ...lab, dm: { policy: "open", allowFrom: ["*"] } }), session: { store: join(dir, "sessions.json") },
    commands: { text: true, allowFrom: { [channel]: [message.senderId] } },
  });
  state.route = { ...route, sessionKey: "agent:example:main" };
  const ready = Promise.withResolvers<AbortSignal>();
  const finished = Promise.withResolvers<void>();
  const ack = Promise.withResolvers<void>();
  const dmDone = Promise.withResolvers<void>();
  const foreignWork = new AbortController();
  const replies: unknown[][] = [];
  const dmStops = ["stop", "/stop", "please stop!"].map((text, i) => ({ text, id: String(106 + i) }))
    .filter(({ text }) => isAbortRequestText(text));
  const dispatchIds: string[] = [];
  const drained = Promise.withResolvers<void>();
  let dmAdmissionChecks = 0;
  Object.assign(ctx.channelRuntime.inbound, { ingress: { resolveStable: async () => {
    dmAdmissionChecks++;
    return { ingress: { admission: "dispatch" } };
  } } });
  transport.send = async (target, text, anchor) => {
    replies.push([target, text, anchor]);
    if (target === "22") ack.resolve();
    if (replies.filter(([id]) => id === "77").length === dmStops.length) dmDone.resolve();
    return "9345";
  };
  (ctx.channelRuntime as any).text = { chunkText: (text: string) => [text] };
  ctx.channelRuntime.inbound.buildContext = buildChannelInboundEventContext;
  ctx.channelRuntime.inbound.dispatch = async (input: any) => {
    dispatchIds.push(input.ctxPayload.MessageSid);
    if (input.ctxPayload.MessageSid === "109") { drained.resolve(); return; }
    if (input.ctxPayload.MessageSid !== "101") return;
    try {
      await dispatchChannelInboundTurn({
        ...input,
        replyResolver: async (_ctx: unknown, options: { abortSignal?: AbortSignal }) => {
          assert.ok(options.abortSignal);
          const signal = options.abortSignal;
          ready.resolve(signal);
          await Promise.race([
            new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true })),
            // Ensure a failed stop never leaves the SDK resolver held open.
            new Promise<void>(resolve => foreignWork.signal.addEventListener("abort", () => resolve(), { once: true })),
          ]);
          return undefined;
        },
      });
      finished.resolve();
    } catch (error) {
      ready.reject(error);
      if (input.replyOptions.abortSignal.aborted && error === input.replyOptions.abortSignal.reason) finished.resolve();
      else finished.reject(error);
    }
  };
  const enqueue = createInboundQueue(ctx, transport, log, isStop, undefined, undefined, { authorize: resolveCommandAuthorizationAsync });
  enqueue({ ...message, text: "<@44> work" });
  try {
    const signal = await ready.promise;
    for (const { id, text } of dmStops) {
      enqueue({ ...message, id, text, channelId: "77", guildId: undefined, scope: "direct", mentionedIds: [] });
    }
    assert.ok(isAbortRequestText("/stop"));
    enqueue({ ...message, id: "110", text: "<@44> /stop" });
    await ack.promise;
    await finished.promise;
    assert.equal(signal.aborted, true);
    assert.equal(transport.signal.aborted, false);
    assert.equal(foreignWork.signal.aborted, false);
    await dmDone.promise;
    assert.deepEqual(replies.filter(([id]) => id === "77"), dmStops.map(({ id }) => ["77", noStopTarget, id]));
    assert.deepEqual(replies.filter(([id]) => id !== "77"), [["22", "Stop requested.", "110"]]);
    enqueue({ ...message, id: "109", text: "<@44> next" });
    await drained.promise;
    assert.deepEqual(dispatchIds, ["101", "109"]);
    assert.equal(dmAdmissionChecks, dmStops.length, "each idle DM stop checks access without ordinary dispatch");
  } finally { foreignWork.abort(); }
});

test("queued and fresh community messages follow the current binding without restarting", { timeout: 5000 }, async () => {
  const initial = { channels: channelsFor({ ...lab, access: { channelIds: ["22"] } }),
    bindings: [{ agentId: "example", match: { channel, accountId: "lab" } }] };
  const changed = structuredClone(initial);
  changed.bindings[0].agentId = changed.channels[channel].accounts.lab.agentId = "second";
  const removed = { ...changed, bindings: [] };
  let live = initial;
  const { ctx, deps, transport } = harness(initial);
  const preparing = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const processed = Promise.withResolvers<void>();
  const dispatched: unknown[] = [];
  Object.assign(ctx.channelRuntime.routing, { resolveAgentRoute: ({ cfg }: any) => ({
    agentId: cfg.bindings[0]?.agentId ?? "default", sessionKey: "fixture",
    matchedBy: cfg.bindings.length ? "binding.peer" : "default",
  }) });
  ctx.channelRuntime.inbound.dispatch = async input => {
    input.assertAuthority();
    dispatched.push([input.ctxPayload.messageId, input.route.agentId, input.cfg.bindings[0]?.agentId]);
    if (input.ctxPayload.messageId === "101") { preparing.resolve(); await resume.promise; }
    if (input.ctxPayload.messageId === "103") processed.resolve();
  };
  const enqueue = createInboundQueue(ctx, transport, log, () => false, undefined, undefined,
    { ...deps, readConfig: () => live });
  const chat = { ...message, text: "hello" };
  enqueue(chat);
  await preparing.promise;
  enqueue({ ...chat, id: "100" });
  await new Promise(resolve => setImmediate(resolve)); // already reserved for the old agent
  enqueue({ ...chat, id: "102" });
  live = changed;
  enqueue({ ...chat, id: "103" });
  resume.resolve();
  await processed.promise;
  live = removed;
  await dispatchInbound(ctx, transport, { ...chat, id: "104" }, log, undefined, undefined, undefined,
    { ...deps, readConfig: () => live });
  assert.deepEqual(dispatched, [["101", "example", "example"], ["102", "second", "second"], ["103", "second", "second"]]);
});

test("plain text reports confirmed chunks through native delivery receipts with cards off", {
  skip: !sdkRoot && "Requires a pinned SDK",
}, async t => {
  const sdkUrl = (module: string) => pathToFileURL(join(sdkRoot!, "dist", "plugin-sdk", module + ".js")).href;
  const { isChannelPartialDeliveryError } = await import(sdkUrl("channel-inbound"));
  const hooks = registerHooks({ resolve(specifier, context, next) {
    return specifier === "openclaw/plugin-sdk/channel-outbound"
      ? { url: sdkUrl("channel-outbound"), shortCircuit: true } : next(specifier, context);
  } });
  t.after(() => hooks.deregister());
  for (const direct of [false, true]) for (const outcome of ["success", "first chunk fails", "second chunk fails", "cancel after first chunk"]) {
    await t.test(`${direct ? "DM" : "community"}: ${outcome}`, async () => {
      const { ctx, deps, transport } = harness(direct ? { channels: channelsFor({
        ...lab, dm: { policy: "allowlist", allowFrom: ["33"] }, behavior: { messages: { replyToMode: "first" } },
      }) } : cfg);
      const input: FluxerMessage = direct
        ? { ...message, scope: "direct", channelId: "77", guildId: undefined, mentionedIds: [], text: "hello" }
        : { ...message, text: "hello" };
      if (direct) Object.assign(ctx.channelRuntime.inbound, {
        ingress: { resolveStable: async () => ({ ingress: { admission: "dispatch" } }) },
      });
      const controller = new AbortController();
      const sent: string[] = [];
      Object.assign(transport, { signal: controller.signal, async send(target: string, text: string, replyToId?: string) {
        assert.equal(target, input.channelId);
        assert.equal(replyToId, direct && sent.length ? undefined : message.id);
        if (outcome === "first chunk fails" || (outcome === "second chunk fails" && sent.length)) throw Error("not sent");
        sent.push(text);
        if (outcome === "cancel after first chunk") controller.abort();
        return String(200 + sent.length);
      } });
      let result: any;
      let failure: unknown;
      ctx.channelRuntime.inbound.dispatch = async ({ delivery }: any) => {
        assert.equal(delivery.durable, false);
        try {
          result = await delivery.deliver({ text: "a".repeat(3900) + "b" }, { kind: "final" });
        } catch (error) {
          failure = error;
          result = (error as any).deliveryResult;
        }
      };
      await dispatchInbound(ctx, transport, input, log, undefined, undefined, undefined, deps);
      if (outcome === "first chunk fails") {
        assert.deepEqual(sent, []);
        assert.equal((failure as Error).message, "not sent");
        assert.equal(isChannelPartialDeliveryError(failure), false);
        assert.equal(result, undefined);
        return;
      }
      if (outcome === "success") assert.equal(failure, undefined);
      else assert.ok(isChannelPartialDeliveryError(failure));
      const ids = outcome === "success" ? ["201", "202"] : ["201"];
      assert.deepEqual(sent, outcome === "success" ? ["a".repeat(3900), "b"] : ["a".repeat(3900)]);
      assert.equal(result.visibleReplySent, true);
      assert.deepEqual(result.messageIds, ids);
      assert.equal(result.content, sent.join("\n"));
      assert.deepEqual(result.receipt.sourceResults.map((p: any) => p.messageId), ids);
      assert.deepEqual(result.receipt.parts.map((p: any) => [p.platformMessageId, p.kind, p.index, p.replyToId, p.threadId]),
        ids.map((id, i) => [id, "text", i, direct && i > 0 ? undefined : message.id, undefined]));
    });
  }
});

for (const kind of ["attachment", "voice"] as const) {
  test(`/stop during ${kind} preparation releases the queue without dispatching the cancelled turn`, { timeout: 5000 }, async () => {
    const { ctx, transport, deps, dispatched } = harness({
      channels: channelsFor({ ...lab, access: { communityIds: ["11"] } }),
    });
    const started = Promise.withResolvers<AbortSignal | undefined>();
    const release = Promise.withResolvers<void>();
    const hold = async (signal?: AbortSignal) => {
      started.resolve(signal);
      signal?.addEventListener("abort", release.resolve, { once: true });
      try { await release.promise; }
      finally { signal?.removeEventListener("abort", release.resolve); }
    };
    transport.storeAttachments = async (_message, signal?: AbortSignal) => {
      await hold(signal);
      return { stored: [], failures: new Set() };
    };
    transport.downloadVoice = async (_message, signal?: AbortSignal) => {
      await hold(signal);
      return undefined;
    };
    const replies: unknown[][] = [];
    transport.send = async (...args) => { replies.push(args.slice(0, 3)); return "9345"; };
    const errors: string[] = [];
    const enqueue = createInboundQueue(ctx, transport, (level, event) => {
      if (level === "error") errors.push(event);
    }, text => text === "/stop", undefined, undefined, deps);
    const file = { id: "77", url: "https://fluxer.example/test", size: 1 };
    const stop = { ...message, id: "102", text: "<@44> /stop" };
    try {
      enqueue({ ...message, text: "<@44> media", ...(kind === "voice"
        ? { voiceMessage: { attachment: { ...file, format: "wav", fileName: "fixture.wav" } } }
        : { inboundAttachments: { attachments: [{ ...file, kind: "file", fileName: "fixture.txt",
          contentType: "text/plain" }], failures: new Set<never>() } }) });
      const signal = await started.promise;
      assert.ok(signal, "media preparation must receive a turn-scoped signal");

      // The native channel IDs yield distinct account-qualified session keys.
      enqueue({ ...stop, channelId: "23" });
      enqueue({ ...message, id: "103", channelId: "23", text: "<@44> next" });
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(signal.aborted, false);
      assert.deepEqual(replies, [["23", noStopTarget, "102"]]);
      assert.deepEqual(dispatched.map(input => input.ctxPayload.messageId), ["103"]);

      enqueue({ ...stop, id: "104" });
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(signal.aborted, true);
      assert.equal(transport.signal.aborted, false);
      assert.deepEqual(replies, [["23", noStopTarget, "102"], ["22", "Stop requested.", "104"]]);
      assert.deepEqual(dispatched.map(input => input.ctxPayload.messageId), ["103"]);
      assert.equal(dispatched[0].replyOptions.abortSignal.aborted, false);
      assert.deepEqual(errors, []);
    } finally { release.resolve(); }
  });
}

for (const kind of ["attachment notice", "voice transcript"] as const) {
  test(`DM handoff checks pairing after an awaited ${kind}`, async () => {
    const { ctx, transport, deps, dispatched } = harness({
      channels: channelsFor({ ...lab, dm: { policy: "pairing" }, behavior: { voiceNote: { showTranscript: true } } }),
    });
    let approved = true;
    Object.assign(ctx.channelRuntime.inbound, { ingress: { resolveStable: async () => ({
      ingress: { admission: approved ? "dispatch" : "pairing-required" },
    }) } });
    Object.assign(ctx.channelRuntime, { text: { chunkText: (s: string) => [s] } });
    const sending = Promise.withResolvers<string>(), sent = Promise.withResolvers<void>();
    transport.send = async (_id, text) => { sending.resolve(text); await sent.promise; return "999"; };
    transport.downloadVoice = async () => ({ format: "wav", bytes: Buffer.from("fixture") });
    const media = kind === "attachment notice"
      ? { inboundAttachments: { attachments: [], failures: new Set(["unreadable"] as const) } }
      : { voiceMessage: { attachment: { id: "77", url: "https://fluxer.example/test",
        format: "wav" as const, size: 7, fileName: "fixture.wav" } } };
    const run = dispatchInbound(ctx, transport, { ...message, scope: "direct", guildId: undefined,
      mentionedIds: [], text: "caption", ...media }, log, undefined,
      async () => ({ text: "fixture transcript" }), undefined, deps);
    try {
      const notice = await sending.promise;
      if (kind === "voice transcript") assert.equal(notice, "> 🎙️ fixture transcript");
      approved = false;
    } finally { sent.resolve(); }
    await run;
    assert.deepEqual(dispatched, []);
  });
}

test("DM stop releases a staged file and the queue before a pending pairing read settles", async t => {
  const { mkdtemp, writeFile, rm, readFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { storeAttachments } = await import("../src/inbound-attachments.ts");
  const dir = await mkdtemp(join(tmpdir(), "fluxer-stop-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "note.txt"), origin = "https://fluxer.example";
  const file = { id: "77", kind: "file" as const, fileName: "note.txt", size: 1,
    contentType: "text/plain", url: origin + "/attachments/22/77/note.txt" };
  t.mock.method(globalThis, "fetch", async () => new Response("a"));
  const { ctx, transport, deps, dispatched } = harness({
    channels: channelsFor({ ...lab, origin, dm: { policy: "pairing" } }),
  });
  const held = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  let staged = false;
  transport.storeAttachments = async (_message, signal) => {
    const result = await storeAttachments([file], [origin], "22", signal!, async stream => {
      for await (const _ of stream) { /* consume */ }
      await writeFile(path, "a");
      return { id: "77", path, size: 1, contentType: "text/plain" };
    });
    staged = true;
    return result;
  };
  Object.assign(ctx.channelRuntime.inbound, { ingress: { resolveStable: async ({ contextBinding }: any) => {
    if (staged && contextBinding.messageId === message.id) { held.resolve(); await finish.promise; }
    return { ingress: { admission: "dispatch" } };
  } } });
  const replies: string[] = [];
  transport.send = async (_target, text) => { replies.push(text); return "999"; };
  const enqueue = createInboundQueue(ctx, transport, log, text => text === "/stop", undefined, undefined, deps);
  const dm = { ...message, scope: "direct" as const, guildId: undefined, mentionedIds: [] };
  try {
    enqueue({ ...dm, text: "caption", inboundAttachments: { attachments: [file], failures: new Set() } });
    await held.promise;
    assert.equal(await readFile(path, "utf8"), "a");
    enqueue({ ...message, id: "103", text: "<@44> next" });
    enqueue({ ...dm, id: "102", text: "/stop" });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(replies, ["Stop requested."]);
    assert.deepEqual(dispatched.map(x => x.ctxPayload.messageId), ["103"]);
    await assert.rejects(readFile(path), { code: "ENOENT" });
  } finally { finish.resolve(); }
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(dispatched.map(x => x.ctxPayload.messageId), ["103"]);
});

test("concurrent voice notes share transcription but do not wait for agent replies", { timeout: 5000 }, async t => {
  const { ctx, transport, deps } = harness({
    channels: channelsFor({ ...lab, access: { communityIds: ["11"] } }),
  });
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  const second = Promise.withResolvers<string>();
  const downloaded = Promise.withResolvers<void>();
  const calls: string[] = [];
  const dispatched: string[] = [];
  t.after(() => { release.resolve(); held.resolve(); });
  transport.downloadVoice = async input => {
    if (input.channelId === "23") downloaded.resolve();
    return { format: "wav", bytes: Buffer.from("fixture") };
  };
  transport.send = async (_target, body) => { second.resolve(body); return "999"; };
  ctx.channelRuntime.inbound.dispatch = async input => {
    input.assertAuthority();
    dispatched.push(input.ctxPayload.messageId);
    if (input.ctxPayload.messageId === "101") await held.promise;
    else second.resolve("dispatched");
  };
  const enqueue = createInboundQueue(ctx, transport, log, () => false, undefined, undefined, deps,
    async ({ scopeContext }) => {
      calls.push(scopeContext!.sessionKey!);
      started.resolve();
      if (calls.length === 1) await release.promise;
      return { text: "voice received" };
    });
  const note = { ...message, text: "<@44> media", voiceMessage: { attachment: {
    id: "77", url: "https://fluxer.example/test", size: 1, format: "wav" as const, fileName: "fixture.wav",
  } } };
  enqueue(note);
  await started.promise;
  enqueue({ ...note, channelId: "23", id: "102" });
  await downloaded.promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1);
  release.resolve();
  assert.equal(await second.promise, "dispatched");
  assert.deepEqual(dispatched.sort(), ["101", "102"]);
  assert.equal(new Set(calls).size, 2);
});

test("a voice note after /stop gets linked busy feedback until the stopped provider settles", { timeout: 5000 }, async () => {
  const { ctx, transport, deps, dispatched } = harness();
  const started = Promise.withResolvers<string>();
  const release = Promise.withResolvers<void>();
  const busy = Promise.withResolvers<void>();
  const replies: unknown[][] = [];
  let calls = 0;
  transport.downloadVoice = async () => ({ format: "wav", bytes: Buffer.from("fixture") });
  transport.send = async (target, body, anchor) => {
    replies.push([target, body, anchor]);
    if (anchor === "104") busy.resolve();
    return "999";
  };
  const enqueue = createInboundQueue(ctx, transport, log, text => text === "/stop", undefined, undefined, deps,
    async ({ filePath }) => {
      calls++;
      started.resolve(filePath);
      await release.promise;
      return { text: "late" };
    });
  const note = { ...message, text: "<@44> media", voiceMessage: { attachment: {
    id: "77", url: "https://fluxer.example/test", size: 1, format: "wav" as const, fileName: "fixture.wav",
  } } };
  try {
    enqueue(note);
    const scratch = await started.promise;
    enqueue({ ...message, id: "102", text: "<@44> /stop" });
    enqueue({ ...message, id: "103", text: "<@44> /stop" });
    enqueue({ ...note, id: "104" });
    await busy.promise;
    assert.equal(calls, 1);
    assert.deepEqual(replies, [["22", "Stop requested.", "102"], ["22", "Stop already requested.", "103"],
      ["22", "Transcription is still busy. Please resend this voice message later or send text.", "104"]]);
    await assert.rejects(stat(dirname(scratch)), { code: "ENOENT" });
  } finally { release.resolve(); }
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(dispatched, []);
});

test("DM menus require direct admission and command rights on opening and selection", async () => {
  const { ctx, transport, deps, state, dispatched, authorization } = harness({
    channels: channelsFor({ ...lab, dm: { policy: "pairing" } }),
  });
  const direct = { ...message, scope: "direct" as const, guildId: undefined, channelId: "66", mentionedIds: [] };
  state.route = { ...route, sessionKey: "agent:example:fluxer-for-openclaw:lab:direct:33" };
  let admitted = true;
  const proof = { ingress: { admission: "dispatch" } };
  Object.assign(ctx.channelRuntime.inbound, { ingress: { resolveStable: async (input: any) => {
    assert.equal(input.subject.stableId, "33");
    assert.equal(input.conversation.id, "66");
    assert.equal(input.contextBinding.sessionKey, state.route.sessionKey);
    return admitted ? proof : { ingress: { admission: "pairing-required" } };
  } } });
  const open: string[] = [];
  deps.onMenu = async ({ name }) => { open.push(name); return true; };
  const send = (text: string) => dispatchInbound(ctx, transport, { ...direct, text }, log, undefined, undefined, undefined, deps);
  for (const name of ["model", "think", "reasoning", "verbose"]) await send("/" + name);
  assert.deepEqual(open, ["model", "think", "reasoning", "verbose"]);
  assert.equal(dispatched.length, 0);
  assert.ok(authorization.every(a => a.ctx.ChatType === "direct"));
  await send("/verbose on");
  state.allowed = false;
  await send("/model");
  assert.equal(open.length, 4);
  assert.equal(dispatched.length, 2);
  assert.equal(dispatched[1].ctxPayload.command, undefined);
  const event = { ...reaction, guildId: undefined, channelId: "66" };
  const owner = { ...expected, scope: "direct" as const, channelId: "66", sessionKey: state.route.sessionKey };
  const select = (input: FluxerReaction = event) =>
    dispatchFluxerMenuSelection(ctx, transport, input, owner, "/verbose on", log, deps);
  assert.equal(await select(), false);
  state.allowed = true;
  admitted = false;
  assert.equal(await recheckFluxerMenu(ctx, transport, event, owner, "model", deps), undefined);
  assert.equal(await select(), false);
  admitted = true;
  assert.equal(await select({ ...event, guildId: "11" }), false);
  assert.equal(await select({ ...event, userId: "77" }), false);
  assert.equal(await select({ ...event, channelId: "22" }), false);
  state.revision = "new";
  assert.equal(await select(), false);
  state.revision = expected.lifecycleRevision;
  assert.equal(dispatched.length, 2);
  assert.equal(await select(), true);
  assert.equal(authorization.at(-1).ctx.ChatType, "direct");
  const turn = dispatched[2].ctxPayload;
  assert.equal(turn.channelIngress, proof);
  assert.equal(turn.conversation.kind, "direct");
  assert.equal(turn.route.routeSessionKey, owner.sessionKey);
  assert.equal(turn.command.body, "/verbose on");
});

test("DM commands stay on native text with an account, DM or per-command opt-out", async () => {
  for (const [behavior, dmBehavior] of [
    [{ reactionMenus: { enabled: false } }, undefined],
    [{ reactionMenus: { enabled: true } }, { reactionMenus: { enabled: false } }],
    [undefined, { reactionMenus: { commands: { model: false } } }],
  ]) {
    const { ctx, transport, deps, dispatched } = harness({
      channels: channelsFor({ ...lab, behavior, dm: { policy: "allowlist", allowFrom: ["33"], behavior: dmBehavior } }),
    });
    Object.assign(ctx.channelRuntime.inbound, { ingress: {
      resolveStable: async () => ({ ingress: { admission: "dispatch" } }),
    } });
    deps.onMenu = async () => assert.fail("disabled DM menu");
    await dispatchInbound(ctx, transport, { ...message, scope: "direct", guildId: undefined, text: "/model" },
      log, undefined, undefined, undefined, deps);
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0].ctxPayload.command, undefined);
    assert.equal(dispatched[0].ctxPayload.message.rawBody, "/model");
  }
});

test("channel menus default on and respect explicit opt-outs and timeouts", async () => {
  for (const name of ["model", "think", "reasoning", "verbose"]) {
    for (const [reactionMenus, expectedTimeout] of [
      [undefined, 120],
      [{ commands: { [name]: true } }, 120],
      [{ enabled: false }, null],
      [{ commands: { [name]: false } }, null],
      [{ enabled: true, commands: { [name]: false } }, null],
      [{ enabled: true }, 120],
      [{ timeoutSeconds: 37 }, 37],
      [{ enabled: true, commands: { [name]: true }, timeoutSeconds: 37 }, 37],
    ] as const) {
      const { ctx, transport, deps, dispatched } = harness({
        channels: channelsFor({ ...lab, behavior: { reactionMenus } }),
      });
      const opened: number[] = [];
      deps.onMenu = async request => { opened.push(request.timeoutSeconds); return true; };
      await dispatchInbound(ctx, transport, { ...message, text: "<@44> /" + name }, log,
        undefined, undefined, undefined, deps);
      if (expectedTimeout !== null) {
        assert.deepEqual(opened, [expectedTimeout]);
        assert.equal(dispatched.length, 0);
      } else {
        assert.deepEqual(opened, []);
        assert.equal(dispatched.length, 1);
        assert.equal(dispatched[0].ctxPayload.command.body, "/" + name);
      }
    }
  }
});

test("failed handoff reports once to an authorized human, not after recording or revoked access", async () => {
  for (const direct of [false, true]) {
    for (const mode of ["early", "recorded", "revoked", "aborted", "delivery", "notice failed"]) {
      const { ctx, transport, deps } = harness({
        channels: channelsFor({ ...lab, dm: { policy: "allowlist", allowFrom: ["33"] } }),
      });
      const stop = new AbortController();
      let admitted = true;
      const posts: string[] = [], events: any[] = [];
      Object.assign(transport, { signal: stop.signal });
      transport.send = async (target, text, replyTo, options) => {
        posts.push(text);
        if (mode === "notice failed") throw Object.assign(new Error("PRIVATE"), { code: "ECONNRESET" });
        events.push({ target, replyTo, single: options?.singleAttempt });
        return "123";
      };
      const failure = new Error("PRIVATE", { cause: Object.assign(new Error("PRIVATE"), { name: "PluginInstanceUnavailableError" }) });
      Object.assign(ctx.channelRuntime.inbound, { ingress: {
        resolveStable: async () => ({ ingress: { admission: admitted ? "dispatch" : "deny" } }),
      } });
      ctx.channelRuntime.inbound.dispatch = async input => {
        if (mode === "recorded") await input.afterRecord();
        if (mode === "revoked") {
          admitted = false;
          if (!direct) ctx.channelRuntime.routing.resolveAgentRoute = () => ({ ...route, agentId: "other" });
        }
        if (mode === "aborted") stop.abort();
        if (mode === "delivery") await input.delivery.deliver({ text: "answer" }, { kind: "final" });
        throw failure;
      };
      const incoming = { ...message, text: "PRIVATE", ...(direct && { scope: "direct" as const, guildId: undefined, mentionedIds: [] }) };
      await assert.rejects(dispatchInbound(ctx, transport, incoming, (_level, event, details) => {
        if (event === "dispatch_notice_failed") events.push(details);
      }, undefined, undefined, undefined, deps), error => error === failure);
      if (mode === "early") {
        assert.deepEqual(events, [{ target: "22", replyTo: "101", single: true }]);
        assert.equal(posts.length, 1);
        assert.match(posts[0], /couldn.t confirm/i);
      } else if (mode === "notice failed") {
        assert.equal(posts.length, 1);
        assert.equal(events[0].reason, "network");
      } else assert.deepEqual(posts, mode === "delivery" ? ["answer"] : []);
      assert.doesNotMatch(JSON.stringify({ posts, events }), /PRIVATE/);
    }
  }
});

test("queued dispatch failures log safe details with or without delivery tracing", async () => {
  for (const trace of [false, true]) {
    const { ctx, transport, deps } = harness();
    const lines: string[] = [], posts: string[] = [];
    const done = Promise.withResolvers<void>();
    Object.assign(ctx, { isDiagnosticFlagEnabled: () => trace, log: {
      error: (line: string) => { lines.push(line); done.resolve(); },
      info: (line: string) => lines.push(line),
    } });
    transport.send = async (_id, text) => { posts.push(text); return "121"; };
    ctx.channelRuntime.inbound.dispatch = async () => {
      throw new Error("PRIVATE", { cause: Object.assign(new Error("PRIVATE"), { name: "PluginInstanceUnavailableError" }) });
    };
    createInboundQueue(ctx, transport, createLogger(ctx), () => false, undefined, undefined, deps)({ ...message, text: "PRIVATE" });
    await done.promise;
    await new Promise(resolve => setImmediate(resolve));
    const failures = lines.map(line => JSON.parse(line)).filter(row => row.level === "error");
    assert.equal(failures.length, 1);
    assert.equal(failures[0].reason, "plugin_unavailable");
    assert.equal(failures[0].source, "openclaw");
    assert.equal(Boolean(failures[0].correlation), trace);
    assert.equal(posts.length, 1);
    assert.doesNotMatch(JSON.stringify({ posts, lines }), /PRIVATE/);
  }
});

test("ordinary saturation does not consume stop or approval capacity", async t => {
  const { ctx, transport, deps } = harness();
  const controller = new AbortController();
  const wait = Promise.withResolvers<void>();
  t.after(() => { controller.abort(); wait.resolve(); });
  const events: string[] = [];
  const calls = new Map<string, AbortSignal>();
  ctx.channelRuntime.inbound.dispatch = async input => {
    input.assertAuthority();
    const id = input.ctxPayload.messageId;
    calls.set(id, input.replyOptions.abortSignal);
    if (id === "101") await wait.promise;
  };
  const enqueue = createInboundQueue(ctx, { ...transport, signal: controller.signal, send: async () => "900" },
    (_level, event) => { events.push(event); }, text => text === "/stop", undefined, undefined, deps);
  const send = (id: string, text = "work") => enqueue({ ...message, id, text });
  send("101");
  await new Promise(resolve => setImmediate(resolve));
  for (let i = 0; i < 65; i++) send(String(200 + i));
  assert.ok(events.includes("inbound_dispatch_full"));
  send("102", "/approve abc123 deny");
  send("103", "/stop");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([...calls.keys()], ["101", "102"]);
  assert.equal(calls.get("101")!.aborted, true);
});

test("only authorized side questions carry Core's active-run-safe command metadata", async () => {
  const { ctx, transport, deps, state, dispatched } = harness({
    channels: channelsFor({ ...lab, dm: { policy: "allowlist", allowFrom: ["33"] } }),
  });
  Object.assign(ctx.channelRuntime.inbound, { ingress: {
    resolveStable: async () => ({ ingress: { admission: "dispatch" } }),
  } });
  deps.onMenu = async () => assert.fail("side questions are not menus");
  for (const input of [
    { ...message, text: "/btw question" },
    { ...message, scope: "direct" as const, guildId: undefined, text: "/side question" },
  ]) {
    const { text } = input;
    await dispatchInbound(ctx, transport, input, log, undefined, undefined, undefined, deps);
    assert.deepEqual(dispatched.at(-1).ctxPayload.command, {
      kind: "text-slash", name: "btw", body: text, authorized: true,
    });
  }
  state.allowed = false;
  await dispatchInbound(ctx, transport, { ...message, text: "/btw question" }, log, undefined, undefined, undefined, deps);
  assert.equal(dispatched.length, 3);
  assert.equal(dispatched.at(-1).ctxPayload.command, undefined);
  assert.equal(dispatched.at(-1).ctxPayload.access.commands.authorized, false);
});

test("a retained waiting card and its independent continuation are not local /stop targets", {
  timeout: 15000, skip: !sdkRoot,
}, async t => {
  const { ctx, transport, deps } = harness({ channels: channelsFor({
    ...lab, behavior: { streaming: { mode: "progress", progress: { toolProgress: true } } },
  }) });
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const inputs: any[] = [];
  const replies: string[][] = [];
  const updates: string[] = [];
  const visible = Promise.withResolvers<void>();
  const waiting = Promise.withResolvers<void>();
  const removed: string[] = [];
  const handlers = new Set<Parameters<NonNullable<typeof deps.waiting>["subscribe"]>[0]>();
  deps.waiting = {
    subscribe(fn) { handlers.add(fn); return () => { handlers.delete(fn); }; },
    isWaiting: data => data.yielded === true,
  };
  function emit(runId: string, data: Record<string, unknown>, execSourceRunId?: string) {
    for (const fn of handlers) fn({ stream: "lifecycle", runId, sessionKey: route.sessionKey, data, execSourceRunId });
  }
  transport.send = async (_, text, replyTo) => {
    if (replyTo) replies.push([replyTo, text]);
    else { updates.push(text); visible.resolve(); }
    return "201";
  };
  transport.editText = async (_, _id, text) => { updates.push(text); if (text.includes("Waiting for background work")) waiting.resolve(); };
  transport.deleteMessage = async (_, id) => { removed.push(id); };
  ctx.channelRuntime.inbound.dispatch = async (input: any) => {
    inputs.push(input);
    if (inputs.length > 1) return held.promise;
    await input.replyOptions.onPreparedAgentRunStart({ runId: "source" });
    await input.replyOptions.onItemEvent({
      itemId: "tool:probe", toolCallId: "probe", kind: "tool", name: "read", phase: "start", status: "running",
    });
    await visible.promise;
    emit("source", { phase: "end", executionSettled: true, yielded: true, livenessState: "paused" });
    return { dispatchResult: {} } as any;
  };
  const enqueue = createInboundQueue(ctx, transport, log, text => text === "/stop", undefined, name => ({ label: name }), deps);
  async function send(id: string, text: string) {
    enqueue({ ...message, id, text: "<@44> " + text });
    await new Promise(resolve => setImmediate(resolve));
  }
  await send("101", "background work");
  await waiting.promise;
  assert.match(updates.at(-1) ?? "", /Waiting for background work/);
  await send("102", "/stop");
  await send("102", "/stop");
  emit("resume", { phase: "start" }, "source");
  await send("103", "/stop");
  assert.match(updates.at(-1) ?? "", /Continuing background work/);
  assert.deepEqual(replies, [["102", noStopTarget], ["103", noStopTarget]]);
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].replyOptions.abortSignal.aborted, false);
  await send("104", "new work");
  emit("resume", { phase: "end", executionSettled: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(removed, ["201"]);
  assert.equal(inputs.length, 2);
  assert.equal(inputs[1].replyOptions.abortSignal.aborted, false);
  await send("105", "/stop");
  assert.equal(inputs[1].replyOptions.abortSignal.aborted, true);
  assert.deepEqual(replies.at(-1), ["105", "Stop requested."]);
});

for (const [first, next, disposition, sender, expected] of [
  ["Lab/#project", "Workshop/#project", "steer", "33", "Workshop/#project"],
  ["here", "Workshop/#project", "steer", "33", "Workshop/#project"],
  ["Lab/#project", "Workshop/#project", "followup", "33", "Lab/#project"],
  ["Lab/#project", "Workshop/#project", "steer", "34", false],
  ["Lab/#project", "One/#project or Two/#project", "steer", "33", false],
  ["Lab/#project", "at noon", "steer", "33", "Lab/#project"],
] as const) {
  test(`room correction: ${first} → ${next} via ${disposition} from ${sender}`, async t => {
    const { ctx, transport, deps } = harness();
    const hold = Promise.withResolvers<void>();
    t.after(() => hold.resolve());
    const turns: Parameters<NonNullable<FluxerCommandIngress["onAdmittedCommunityDispatch"]>>[0][] = [];
    deps.onAdmittedCommunityDispatch = turn => { turns.push(turn); return () => {}; };
    let calls = 0;
    ctx.channelRuntime.inbound.dispatch = async (input: any) => {
      await input.replyOptions.turnAdoptionLifecycle.onAdopted();
      if (++calls === 1) await hold.promise;
      else return { dispatchResult: { deferredToActiveRun: disposition } } as any;
    };
    const enqueue = createInboundQueue(ctx, transport, log, () => false, undefined, undefined, deps);
    enqueue({ ...message, text: "<@44> Tell Herbert " + first });
    enqueue({ ...message, id: "102", senderId: sender, text: "<@44> Sorry, I meant " + next });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 2);
    assert.deepEqual(turns.map(turn => turn.anchor), ["101"]);
    const input = turns[0].roomRequest;
    assert.equal(input && requestedRoom(input), expected && expected.toLowerCase());
  });
}
