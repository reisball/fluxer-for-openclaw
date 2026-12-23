import "./offline-routing.ts";
import { createReactionEngine } from "../src/reaction-engine.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { createFluxerReactionMenus } from "../src/reaction-menu-sdk.ts";
import { resolveAccount, textChunkLimit } from "../src/channel.ts";

const hook = registerHooks({
  resolve(specifier, context, next) {
    if (!specifier.startsWith("openclaw/plugin-sdk/")) return next(specifier, context);
    const name = specifier.split("/").at(-1);
    const exports: Record<string, string[]> = {
      "runtime-config-snapshot": ["getRuntimeConfigSnapshot", "createRuntimeConfigReader"],
      "command-auth-native": ["resolveCommandAuthorizationAsync", "findCommandByNativeName",
        "resolveCommandArgMenuAsync", "formatCommandArgMenuTitle"],
      "session-store-runtime": ["getSessionEntryAsync", "resolveStorePath", "recordSessionMetaFromInbound"],
      "models-provider-runtime": ["buildPreparedModelsProviderData"],
      "model-session-runtime": ["resolveSessionModelRef", "applySessionModelSelection"],
      "reply-chunking": ["chunkText"],
    };
    if (!name || !exports[name]) return next(specifier, context);
    const src = exports[name].map(key =>
      `export const ${key} = (...args) => globalThis.__fluxerMenuSdk[${JSON.stringify(key)}](...args);`).join("\n");
    return { url: "data:text/javascript," + encodeURIComponent(src), shortCircuit: true };
  },
});
test.after(() => hook.deregister());

function fixture(replyToMode?: "off" | "first" | "all") {
  const channel = "fluxer-for-openclaw";
  const cfg = { channels: { [channel]: { accounts: { fixture: {
    enabled: true, origin: "https://example.invalid", token: "test", agentId: "fixture",
    access: { communityIds: ["10"], channelIds: ["20"] },
  } } } } };
  const route = { agentId: "fixture", sessionKey: "agent:fixture:fluxer-for-openclaw:channel:fixture-20", matchedBy: "binding.guild" };
  const entry = { sessionId: "one", lifecycleRevision: "rev", reasoningLevel: "on", verboseLevel: "off" };
  const notice = "API-key usage is billed separately from a Claude subscription.";
  const catalog = {
    providers: ["anthropic"], byProvider: new Map([["anthropic", new Set(["api", "cli"] as const)]]),
    refreshWarning: "Catalog refresh warning.",
    modelMenu: { byProvider: new Map([["anthropic", { notice, available: 1 }]]),
      modelNames: new Map([["anthropic/api", "API · Example"], ["anthropic/cli", "Sign-in needed — Claude CLI · Example"]]) },
    modelNames: new Map(), modelCatalog: [], resolvedDefault: undefined,
  };
  const posts: string[] = [];
  const reactions: unknown[][] = [];
  const links: (string | undefined)[] = [];
  const requests: any[] = [];
  const log: string[] = [];
  let unavailable = false;
  let rejected = false;
  let modelRef: { provider: string; model: string } | undefined;
  const sdk = (globalThis as any).__fluxerMenuSdk = {
    getRuntimeConfigSnapshot: () => undefined,
    createRuntimeConfigReader: (cfg: unknown) => () => cfg,
    resolveCommandAuthorizationAsync: async () => ({
      providerId: channel, isAuthorizedSender: true, assertAuthorizedCurrent() {},
    }),
    getSessionEntryAsync: async () => entry,
    resolveStorePath: () => "/fixture/sessions.json",
    buildPreparedModelsProviderData: async () => {
      if (unavailable) throw new Error("Model catalog is not ready");
      return catalog;
    },
    resolveSessionModelRef: () => modelRef,
    applySessionModelSelection: async (params: any) => {
      requests.push(params);
      return rejected ? { status: "rejected", message: "Model selection is locked." }
        : { status: "applied", effectiveModelRef: "anthropic/api", agentRuntime: "pi" };
    },
    findCommandByNativeName: (key: string) => ({ key }),
    resolveCommandArgMenuAsync: async ({ command }: any) => ({ arg: { name: "level" },
      choices: [{ value: "off", label: "Off" }, { value: "on", label: "On" }],
      title: command.key === "verbose" ? "Current verbose level: off" : undefined }),
    formatCommandArgMenuTitle: ({ menu }: any) => menu.title,
    chunkText: (s: string) => [s],
  };
  const transport: any = { botId: "99", signal: new AbortController().signal,
    async setOwnReaction(...args: unknown[]) { reactions.push(args); },
    async send(_channel: string, value: string, replyTo?: string) { links.push(replyTo); posts.push(value); return String(100 + posts.length); } };
  const engine = createReactionEngine(transport);
  const menus = createFluxerReactionMenus({ cfg, account: resolveAccount(cfg), channelRuntime: {
    routing: { resolveAgentRoute: () => route },
  } }, transport, (_level: string, event: string) => log.push(event), engine);
  return {
    sdk, notice, posts, links, requests, log, reactions, catalog, setUnavailable: () => { unavailable = true; },
    setRejected: () => { rejected = true; },
    setCurrent: (model: string) => { modelRef = { provider: "anthropic", model }; },
    open: (name: "model" | "reasoning" | "verbose", assertAuthorizedCurrent = () => {}) =>
      menus.onMenu({ replyToMode, timeoutSeconds: 120, name, route, commandSenderId: "fixture:30",
        message: { id: "1", channelId: "20", guildId: "10", senderId: "30",
          senderIsBot: false, text: "/" + name, mentionedIds: [] }, assertAuthorizedCurrent }),
    react: (messageId: string, emoji = "1️⃣") => engine.react({ messageId, emoji,
      channelId: "20", guildId: "10", userId: "30" }),
  };
}

test("adds reactions to provider and model choices only, skipping separate notices and confirmation", async () => {
  const menu = fixture();
  menu.catalog.refreshWarning = "x".repeat(textChunkLimit);
  await menu.open("model");
  assert.match(menu.posts[1], /Choose a provider/);
  await menu.react("102");
  assert.match(menu.posts[3], /Choose a model/);
  await menu.react("104");
  assert.match(menu.posts[4], /Model set/);
  assert.deepEqual(menu.reactions, [
    ["20", "102", "1️⃣", false], ["20", "104", "1️⃣", false], ["20", "104", "2️⃣", false],
  ]);
});

test("carries native billing, sign-in and refresh info through both model menu stages", async () => {
  const menu = fixture();
  menu.setCurrent("cli");
  await menu.open("model");
  assert.ok(menu.posts[0].includes(menu.notice));
  assert.match(menu.posts[0], /Catalog refresh warning/);
  await menu.react("101");
  assert.ok(menu.posts[1].includes(menu.notice));
  assert.match(menu.posts[1], /Selecting a model also applies its configured runtime/);
  assert.match(menu.posts[1], /API · Example/);
  assert.match(menu.posts[1], /Sign-in needed — Claude CLI · Example.*current/i);
});

test("supports a beta session with no default and forwards native selection results", async () => {
  for (const rejected of [false, true]) {
    const menu = fixture();
    if (rejected) menu.setRejected();
    await menu.open("model");
    await menu.react("101");
    await menu.react("102");
    assert.equal(menu.requests.length, 1);
    assert.equal(menu.requests[0].defaultModel, undefined);
    assert.equal(menu.requests[0].defaultProvider, "anthropic");
    assert.equal(menu.requests[0].request.isDefault, false);
    assert.match(menu.posts[2], rejected ? /Model selection is locked/ : /Model set to anthropic\/api/);
  }
});

test("shows current native or stored settings", async () => {
  const menu = fixture();
  await menu.open("verbose");
  assert.match(menu.posts[0], /Current verbose level: off/);
  await menu.open("reasoning");
  assert.match(menu.posts[1], /Current reasoning level: on/);
});

test("catalog errors fall back on open and prompt a retry for an already claimed menu", async () => {
  const opening = fixture();
  opening.setUnavailable();
  assert.equal(await opening.open("model"), false);
  assert.deepEqual(opening.posts, []);
  const reacting = fixture();
  await reacting.open("model");
  reacting.setUnavailable();
  await reacting.react("101");
  assert.match(reacting.posts[1], /Open the menu again/i);
  assert.deepEqual(reacting.requests, []);
});

test("model menu, submenu, confirmation and catalog errors share one command reference policy", {
  skip: !process.env.OPENCLAW_SDK_ROOT && "Requires the SDK reply planner",
}, async () => {
  for (const mode of [undefined, "off", "first", "all"] as const) {
    const first = mode === "first" || mode === "all" ? "1" : undefined;
    const later = mode === "all" ? "1" : undefined;
    const menu = fixture(mode);
    await menu.open("model");
    await menu.react("101");
    await menu.react("102");
    assert.deepEqual(menu.links, [first, later, later], String(mode));
    const retry = fixture(mode);
    await retry.open("model");
    retry.setUnavailable();
    await retry.react("101");
    assert.deepEqual(retry.links, [first, later]);
  }
});

test("only an authorized opening can initialize a missing channel session", async () => {
  const menu = fixture();
  let current: { sessionId: string; lifecycleRevision: string } | undefined;
  let writes = 0;
  menu.sdk.getSessionEntryAsync = async () => current;
  menu.sdk.recordSessionMetaFromInbound = async (input: any) => {
    input.assertCommitAllowed();
    writes++;
    assert.equal(input.storePath, "/fixture/sessions.json");
    assert.equal(input.sessionKey, "agent:fixture:fluxer-for-openclaw:channel:fixture-20");
    assert.equal(input.ctx.AccountId, "fixture");
    assert.equal(input.ctx.SenderId, "fixture:30");
    assert.equal(input.ctx.NativeChannelId, "20");
    assert.equal(input.ctx.ChatType, "channel");
    current = { sessionId: "new", lifecycleRevision: "first" };
    return current;
  };
  await assert.rejects(menu.open("model", () => { throw new Error("revoked"); }), /revoked/);
  assert.equal(writes, 0);
  assert.equal(await menu.open("model"), true);
  await menu.react("101");
  assert.match(menu.posts[1], /Choose a model/);
  current = undefined;
  await menu.react("102");
  assert.equal(writes, 1);
  assert.equal(menu.posts.length, 2);
  assert.deepEqual(menu.requests, []);
});

test("a reset between first-command creation and readback cannot bind the replacement", async () => {
  const menu = fixture();
  let reset = false;
  menu.sdk.getSessionEntryAsync = async () => reset ? { sessionId: "one", lifecycleRevision: "two" } : undefined;
  menu.sdk.recordSessionMetaFromInbound = async () => {
    reset = true;
    return { sessionId: "one", lifecycleRevision: "one" };
  };
  assert.equal(await menu.open("model"), false);
  assert.equal(reset, true);
  assert.deepEqual(menu.posts, []);
});
