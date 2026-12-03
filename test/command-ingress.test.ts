import assert from "node:assert/strict";
import test from "node:test";
import {
  dispatchFluxerMenuSelection, dispatchInbound, recheckFluxerMenu, resolveAccount,
} from "../src/channel.ts";
import type { FluxerCommandIngress } from "../src/channel.ts";
import type { FluxerMessage, FluxerReaction, Transport } from "../src/transport.ts";
import { channel } from "../src/identity.ts";

const cfg = { channels: { [channel]: { guildId: "11", channelId: "22", agentId: "example", botAllowFrom: ["55"] } } };
const route = { agentId: "example", sessionKey: "agent:example:fluxer-for-openclaw:channel:22", matchedBy: "binding.peer" };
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
  const ctx = { account: resolveAccount(config), cfg: config, channelRuntime: {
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
  state.route = { ...route, sessionKey: "agent:example:wrong" };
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
  Object.assign(settings, { enabled: true, origin: "https://first.invalid" });
  const { ctx, transport, deps, dispatched, authorization } = harness(config);
  ctx.channelRuntime.inbound.buildContext = input => {
    settings.accounts = { other: { enabled: true, origin: "https://second.invalid" } };
    return input;
  };
  await assert.rejects(dispatchFluxerMenuSelection(ctx, transport, reaction, expected, "/verbose on", log, deps),
    /command account scope changed/);
  assert.equal(authorization[0].ctx.SenderId, reaction.userId);
  assert.equal(dispatched.length, 0);
});

test("multi-origin DM admission and the SDK context builder receive the raw ID", async () => {
  const config = structuredClone(cfg) as any;
  Object.assign(config.channels[channel], {
    enabled: true, origin: "https://first.invalid", dmPolicy: "allowlist", allowFrom: ["33"],
    accounts: { other: { enabled: true, origin: "https://second.invalid" } },
  });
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
  assert.equal(ctxPayload.extra.SenderId, "default:33");
  assert.equal(ctxPayload.extra.NativeDirectUserId, message.senderId);
});
