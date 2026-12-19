import { createReactionEngine } from "../../src/reaction-engine.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { registerHooks } from "node:module";
import { createFluxerReactionMenus } from "../../src/reaction-menu-sdk.ts";
import { resolveAccount } from "../../src/channel.ts";
import { getSessionEntryAsync, upsertSessionEntry } from "openclaw/plugin-sdk/session-store-runtime";

const channel = "fluxer-for-openclaw";
const dm = process.argv[3] === "direct";
const route = { agentId: "fixture", sessionKey: dm ? `agent:fixture:${channel}:primary:direct:30` : `agent:fixture:${channel}:channel:primary-20`, matchedBy: "binding.account" };
const target = { agentId: route.agentId, sessionKey: route.sessionKey, storePath: join(process.cwd(), dm ? "direct.json" : "sessions.json") };
const sessionId = "cade630c-9161-4733-8527-896579fa1331";
if (process.argv[2] === "reopen") {
  const entry = await getSessionEntryAsync(target);
  assert.equal(entry?.sessionId, sessionId);
  assert.equal(entry.providerOverride, "openai");
  assert.equal(entry.modelOverride, "gpt-4o");
} else {
  assert.equal(process.argv[2], "select");
  await upsertSessionEntry({ ...target, entry: { sessionId, updatedAt: Date.now() } });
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
    const menus = createFluxerReactionMenus({ cfg, account: resolveAccount(cfg), channelRuntime: {
      inbound: { ingress: { resolveStable: async () => ({ ingress: { admission: "dispatch" } }) } },
      routing: { resolveAgentRoute: () => route },
    } }, transport as any, () => {}, engine);
    assert.equal(await menus.onMenu({ timeoutSeconds: 120, name: "model", route, assertAuthorizedCurrent() {},
      message: { id: "1", channelId: "20", ...(dm ? { scope: "direct" as const } : { guildId: "10" }), senderId: "30", senderIsBot: false, text: "/model", mentionedIds: [] },
    }), true);
    assert.match(posts[0], /Choose a provider/);
    const react = (messageId: string) => engine.react({ messageId, emoji: "1️⃣", channelId: "20", guildId: dm ? undefined : "10", userId: "30" });
    await react("101");
    assert.match(posts[1], /Choose a model from openai/);
    await react("102");
    assert.match(posts[2], /Model set to openai\/gpt-4o\./);
    assert.deepEqual(reactions, [["20", "101", "1️⃣", false], ["20", "102", "1️⃣", false]]);
  } finally { hook.deregister(); }
}
