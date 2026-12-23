import { createReactionEngine } from "../../src/reaction-engine.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { registerHooks } from "node:module";
import { createFluxerReactionMenus } from "../../src/reaction-menu-sdk.ts";
import { dispatchInbound, resolveAccount } from "../../src/channel.ts";
import { getSessionEntryAsync, upsertSessionEntry } from "openclaw/plugin-sdk/session-store-runtime";

const channel = "fluxer-for-openclaw";
const fresh = process.argv[2] === "fresh";
const scenario = process.argv[3];
const dm = scenario === "direct";
const route = { agentId: "fixture", sessionKey: dm ? `agent:fixture:${channel}:primary:direct:30` : `agent:fixture:${channel}:channel:primary-20`, matchedBy: "binding.account" };
const target = { agentId: route.agentId, sessionKey: route.sessionKey, storePath: join(process.cwd(), dm ? "direct.json" : "sessions.json") };
const sessionId = "cade630c-9161-4733-8527-896579fa1331";
if (process.argv[2] === "reopen") {
  const entry = await getSessionEntryAsync(target);
  assert.equal(entry?.sessionId, sessionId);
  assert.equal(entry.providerOverride, "openai");
  assert.equal(entry.modelOverride, "gpt-4o");
} else {
  if (fresh) {
    assert.equal(await getSessionEntryAsync(target), undefined);
  } else {
    assert.equal(process.argv[2], "select");
    await upsertSessionEntry({ ...target, entry: { sessionId, updatedAt: Date.now() } });
  }
  assert.equal((await getSessionEntryAsync(target))?.modelOverride, undefined);
  // Supply an offline menu; session reads, model selection and persistence are real SDK operations.
  const hook = registerHooks({ resolve(specifier, context, next) {
    if (specifier !== "openclaw/plugin-sdk/models-provider-runtime") return next(specifier, context);
    const code = `export const buildPreparedModelsProviderData = () => ({
      providers: ["openai"], byProvider: new Map([["openai", new Set(["gpt-4o"])]]),
      modelNames: new Map(), modelCatalog: [], resolvedDefault: {provider: "openai", model: "gpt-4o-mini"},
    });`;
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(code) };
  } });
  try {
    const cfg = {
      ...(fresh && { agents: { defaults: { model: { primary: scenario === "think" ? "openai/gpt-5.4" : "openai/gpt-4o-mini" } } } }),
      session: { store: target.storePath },
      commands: { allowFrom: { [channel]: ["30"] } },
      channels: { [channel]: { accounts: { primary: {
        enabled: true, origin: "https://example.invalid", token: "fixture-token", agentId: "fixture",
        dm: { policy: "allowlist", allowFrom: ["30"] },
        access: { communityIds: ["10"], channelIds: ["20"] },
        behavior: { reactionMenus: { enabled: true } },
      } } } },
      bindings: [{ agentId: "fixture", match: { channel, accountId: "primary" } }],
    };
    const posts: string[] = [];
    const reactions: unknown[][] = [];
    const transport = { botId: "99", signal: new AbortController().signal,
      async setOwnReaction(...args: unknown[]) { reactions.push(args); },
      async send(_channel: string, value: string) { posts.push(value); return String(100 + posts.length); },
    };
    const engine = createReactionEngine(transport);
    const turns: any[] = [];
    const ctx = { cfg, account: resolveAccount(cfg), channelRuntime: {
      inbound: {
        buildContext: (await import("openclaw/plugin-sdk/channel-inbound")).buildChannelInboundEventContext,
        dispatch: async (input: any) => { turns.push(input); },
        ingress: { resolveStable: async () => ({ ingress: { admission: "dispatch" } }) },
      },
      routing: { resolveAgentRoute: () => route },
    } };
    const menus = createFluxerReactionMenus(ctx, transport as any, () => {}, engine);
    const send = (id: string, text: string) => dispatchInbound(ctx, transport as any, {
      id, channelId: "20", guildId: "10", senderId: "30", senderIsBot: false,
      text: "<@99> " + text, mentionedIds: ["99"],
    }, () => {}, undefined, undefined, undefined, menus);
    if (fresh) {
      await send("1", "/" + scenario);
      assert.equal(turns.length, 0, "Opening a first-command menu must not dispatch a turn");
      const initial = await getSessionEntryAsync(target);
      assert.ok(initial?.sessionId);
      assert.equal(initial.modelOverride, undefined);
      assert.equal(posts.length, 1);
      assert.match(posts[0], /1️⃣/);
      assert.deepEqual(reactions[0], ["20", "101", "1️⃣", false]);
    } else {
      assert.equal(await menus.onMenu({ timeoutSeconds: 120, name: "model", commandSenderId: "30", route, assertAuthorizedCurrent() {},
        message: { id: "1", channelId: "20", ...(dm ? { scope: "direct" as const } : { guildId: "10" }), senderId: "30", senderIsBot: false, text: "/model", mentionedIds: [] },
      }), true);
    }
    if (!fresh || scenario === "model") {
      assert.match(posts[0], /Choose a provider/);
      const initial = await getSessionEntryAsync(target);
      const react = (messageId: string) => engine.react({ messageId, emoji: "1️⃣", channelId: "20", guildId: dm ? undefined : "10", userId: "30" });
      await react("101");
      assert.match(posts[1], /Choose a model from openai/);
      await react("102");
      assert.match(posts[2], /Model set to openai\/gpt-4o\./);
      assert.deepEqual(reactions, [["20", "101", "1️⃣", false], ["20", "102", "1️⃣", false]]);
      if (fresh) {
        assert.equal(turns.length, 0);
        await send("2", "Hello");
        assert.equal(turns.length, 1);
        const next = turns[0].route;
        assert.equal(next.sessionKey, route.sessionKey);
        assert.equal(turns[0].ctxPayload.SessionKey, route.sessionKey);
        const entry = await getSessionEntryAsync({ ...target, ...next });
        assert.equal(entry?.sessionId, initial?.sessionId);
        const { resolveSessionModelRef } = await import("openclaw/plugin-sdk/model-session-runtime");
        const ref = resolveSessionModelRef(turns[0].cfg, entry!, next.agentId);
        assert.equal(ref?.provider, "openai");
        assert.equal(ref?.model, "gpt-4o");
      }
    }
  } finally { hook.deregister(); }
}
