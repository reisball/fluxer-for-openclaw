import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { channel } from "../src/identity.ts";
import { setupWizard } from "../src/setup-wizard.ts";

const sdk = { skip: !process.env.OPENCLAW_SDK_ROOT };
const token = "synthetic-token";
const cloud = "https://fluxer.com";
const ref = { source: "env", provider: "default", id: "FLUXER_WIZARD_TEST_TOKEN" };
const agents = { list: [{ id: "main" }, { id: "desk" }] };

function fixture(t: TestContext, cfg: any = { agents }, advanced = false) {
  const origin = advanced ? "https://chat.invalid" : cloud;
  const text = ["lab", ...(advanced ? [origin] : []), token];
  const choices = [advanced ? "advanced" : "quick", advanced ? "custom" : "cloud", "desk", advanced ? "block" : "20"];
  const confirms = advanced ? [true, false, true, true, false, true, true] : [true];
  const output: string[] = [];
  const calls: string[] = [];
  const guild = { id: "10", name: "Team", permissions: "3072", owner_id: "99", roles: [{ id: "10", permissions: "3072" }] };
  const rooms = ["20", "21"].map(id => ({ id, name: "chat", type: 0, guild_id: "10", permission_overwrites: [] }));
  const responses: Record<string, any> = {
    "/.well-known/fluxer": { endpoints: { api_public: origin + "/api", gateway: advanced ? "wss://chat.invalid" : "wss://gateway.fluxer.com" } },
    "/users/@me": { id: "50", username: "bot\n" + token, bot: true },
    "/users/@me/guilds?limit=200": [guild], "/users/@me/guilds?limit=200&after=10": [],
    "/guilds/10/members/@me": { user: { id: "50" }, roles: [] },
    "/guilds/10/channels": rooms, "/guilds/10": guild, "/channels/20": rooms[0], "/channels/21": rooms[1],
  };
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const path = url.slice(origin.length).replace(/^\/api\/v1/, "");
    calls.push(path);
    assert.ok(url.startsWith(origin + "/"));
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "error");
    assert.equal(new Headers(init.headers).get("Authorization"), path.startsWith("/.well-known") ? null : "Bot " + token);
    const value = typeof responses[path] === "function" ? responses[path]() : responses[path];
    if (typeof value === "number") return new Response(token, { status: value });
    return Response.json(value);
  });
  const prompter = {
    note(value: string) { output.push(value); },
    text(params: any) {
      output.push(JSON.stringify(params));
      if (params.message === "Fluxer bot token") assert.equal(params.sensitive, true);
      assert.ok(text.length, params.message);
      return text.shift()!;
    },
    select(params: any) {
      output.push(JSON.stringify(params));
      const answer = choices.shift();
      assert.ok(params.options.some((o: any) => o.value === answer), params.message);
      return answer;
    },
    multiselect(params: any) {
      output.push(JSON.stringify(params));
      return ["20", "21"];
    },
    confirm(params: any) {
      output.push(JSON.stringify(params));
      assert.ok(confirms.length, params.message);
      return confirms.shift();
    },
  };
  const ctx: any = { cfg, prompter, options: { secretInputMode: "plaintext" }, accountOverrides: {}, forceAllowFrom: false };
  const original = structuredClone(cfg);
  t.after(() => {
    assert.deepEqual(cfg, original);
    assert.ok(!output.join("\n").includes(token));
  });
  const run = async () => setupWizard.configure(ctx) as Promise<any>;
  const cancelled = async () => {
    const { WizardCancelledError } = await import("openclaw/plugin-sdk/setup");
    await assert.rejects(run, WizardCancelledError);
  };
  const interactive = (configured = false) => setupWizard.configureInteractive!({ ...ctx, configured, label: "Fluxer" });
  return { ctx, output, text, choices, confirms, calls, responses, run, cancelled, interactive };
}

test("quick setup checks a named bot, restricts access and verifies an explicit binding without sending", sdk, async t => {
  const { ctx, run, calls, output } = fixture(t);
  assert.equal((await setupWizard.getStatus(ctx)).configured, false);
  assert.equal(calls.length, 0);
  const { cfg, accountId } = await run();
  assert.equal(accountId, "lab");
  const account = cfg.channels[channel].accounts.lab;
  assert.equal(account.origin, cloud);
  assert.equal(account.agentId, "desk");
  assert.deepEqual(account.access, { communityIds: ["10"], channelIds: ["20"] });
  assert.equal(account.behavior.requireMention, true);
  assert.equal(account.behavior.voiceNote.showTranscript, false);
  assert.equal(account.behavior.streaming.mode, "off");
  assert.deepEqual(account.dm, { policy: "disabled", allowFrom: [], outboundRecipients: [] });
  assert.deepEqual(cfg.bindings, [{ agentId: "desk", match: { channel, accountId } }]);
  assert.equal(calls.filter(p => p === "/users/@me").length, 2);
  assert.ok(calls.includes("/channels/20"));
  assert.match(output.at(-2)!, /lab → desk.*\(50\).*Team\/#chat \(20\).*all humans.*Mention.*DMs: off/s);
});

test("advanced setup appends a self-hosted SecretRef account, preserving shared settings and unrelated routes", sdk, async t => {
  const existing = { enabled: true, origin: cloud, token: "previous", agentId: "main" };
  const config = {
    agents, session: { dmScope: "per-peer" },
    channels: { [channel]: { accounts: { first: existing }, behavior: { requireMention: true },
      dm: { behavior: { voiceNote: { showTranscript: false } } } }, other: { enabled: false } },
    bindings: [{ agentId: "main", match: { channel, accountId: "first" } }],
  };
  const { ctx, choices, text, output } = fixture(t, config, true);
  ctx.options.secretInputMode = "ref";
  const old = process.env[ref.id];
  process.env[ref.id] = token;
  t.after(() => { if (old === undefined) delete process.env[ref.id]; else process.env[ref.id] = old; });
  text.splice(2, 1, ref.id, "71, 72", "73", "74");
  choices.splice(2, 0, "env");
  const result = await setupWizard.configureInteractive!({ ...ctx, configured: true, label: "Fluxer" });
  assert.ok(result !== "skip");
  const cfg: any = result.cfg;
  const account = cfg.channels[channel].accounts.lab;
  assert.deepEqual(account.token, ref);
  assert.ok(!JSON.stringify(cfg).includes(token));
  assert.equal(account.origin, "https://chat.invalid");
  assert.deepEqual(account.access.channelIds, ["20", "21"]);
  assert.deepEqual(account.access.channelAllowFrom, { "20": ["71", "72"], "21": ["71", "72"] });
  assert.deepEqual(account.dm, { policy: "allowlist", allowFrom: ["73"], outboundRecipients: ["74"] });
  assert.equal(account.behavior.requireMention, false);
  assert.equal(account.behavior.streaming.mode, "block");
  assert.equal(account.behavior.reactionMenus.enabled, false);
  assert.equal(account.behavior.voiceNote.showTranscript, true);
  assert.deepEqual(cfg.bindings, [...config.bindings, { agentId: "desk", match: { channel, accountId: "lab" } }]);
  assert.match(output.at(-2)!, /71, 72.*No mention.*73.*74/s);
  assert.match(output.at(-2)!, /Channel updates: block.*transcripts: yes.*DM updates: block.*transcripts: no/s);
  const onlyNew = { channels: { [channel]: { accounts: { lab: account } } } };
  assert.equal((await setupWizard.getStatus({ ...ctx, cfg: onlyNew })).configured, true);
  assert.deepEqual(cfg.channels[channel], {
    ...config.channels[channel], enabled: true, accounts: { first: existing, lab: account },
  });
  assert.deepEqual(cfg.channels.other, config.channels.other);
  assert.deepEqual(cfg.session, config.session);
  assert.deepEqual(cfg.agents, agents);
});

test("no discovery list: manual entry still requires verified IDs", sdk, async t => {
  const { responses, text, run, output } = fixture(t, { agents: { list: [{ id: "desk" }] } });
  responses["/users/@me/guilds?limit=200"] = 403;
  text.push("20");
  const { cfg } = await run();
  assert.deepEqual(cfg.channels[channel].accounts.lab.access, { channelIds: ["20"], communityIds: ["10"] });
  assert.equal(cfg.bindings[0].agentId, "desk");
  assert.match(output.at(-2)!, /Community 10: 20/);
});

test("reserved or used IDs, disabled roots and unsafe origins abort before a probe", sdk, async t => {
  for (const [id, cfg] of [
    ["default", {}], ["dup", { channels: { [channel]: { accounts: { dup: {} } } } }],
    ["route", { bindings: [{ agentId: "main", match: { channel, accountId: "route" } }] }],
    ["lab", { channels: { [channel]: { enabled: false } } }],
  ] as const) await t.test(id, async t => {
    const f = fixture(t, cfg);
    f.text[0] = id;
    await f.cancelled();
    assert.equal(f.calls.length, 0);
  });
  await t.test("origin", async t => {
    const f = fixture(t, { agents }, true);
    f.text[1] = "https://name@chat.invalid/path";
    await f.cancelled();
    assert.equal(f.calls.length, 0);
  });
});

test("invalid credentials, discovery outage, missing permissions or cancellation never return a partial config", sdk, async t => {
  for (const [path, status] of [["/users/@me", 401], ["/.well-known/fluxer", 503], ["/channels/20", 403]] as const) {
    await t.test(path, async t => {
      const f = fixture(t);
      f.responses[path] = status;
      await f.cancelled();
      assert.ok(f.calls.includes(path));
    });
  }
  await t.test("bot changed while selecting channels", async t => {
    const f = fixture(t);
    let count = 0;
    f.responses["/users/@me"] = () => ({ id: count++ ? "51" : "50", bot: true });
    await f.cancelled();
    assert.match(f.output.at(-1)!, /identity changed/);
    assert.ok(!f.calls.includes("/channels/20"));
  });
  await t.test("declined preview", async t => {
    const f = fixture(t);
    f.confirms[0] = false;
    await f.cancelled();
    assert.match(f.output.at(-2)!, /lab → desk/);
  });
  await t.test("conflicting peer route", async t => {
    const f = fixture(t, { agents, bindings: [{ agentId: "main", match: {
      channel, accountId: "*", peer: { kind: "channel", id: "20" },
    } }] });
    await f.cancelled();
    assert.match(f.output.at(-1)!, /routing failed/);
  });
});

function anotherBot(credential: unknown) {
  return { agents, channels: { [channel]: { enabled: true, accounts: {
    ops: { enabled: true, origin: cloud + "/", token: credential, agentId: "main" },
  } } }, bindings: [{ agentId: "main", match: { channel, accountId: "ops" } }] };
}

test("second account refuses the same token or SecretRef on the same origin", sdk, async t => {
  await t.test("matching resolved token", async t => {
    const f = fixture(t, anotherBot(" " + token + " "));
    await f.cancelled();
    assert.equal(f.calls.length, 0);
    assert.match(f.output.at(-1)!, /already used/);
  });
  await t.test("pasted token matches an existing setup-store reference", async t => {
    const stored = { source: "store", provider: "default", id: "CHANNEL_SETUP_TEST" };
    // Simulate only the host's store lookup. Never open a developer's real secret store.
    const stub = `export async function resolveConfiguredSecretInputString({ config, value, path }) {
      if (value !== config.channels["${channel}"].accounts.ops.token ||
          value.id !== "${stored.id}" || path !== "channels.${channel}.accounts.ops.token") throw Error("wrong lookup");
      return { value: "${token}" };
    }`;
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        return specifier === "openclaw/plugin-sdk/secret-input-runtime"
          ? { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(stub) }
          : next(specifier, context);
      },
    });
    t.after(() => hooks.deregister());
    const f = fixture(t, anotherBot(stored));
    assert.equal(await f.interactive(true), "skip");
    assert.equal(f.calls.length, 0);
    assert.match(f.output.at(-1)!, /already used/);
    assert.ok(!f.output.join(" ").includes(stored.id));
  });
  await t.test("distinct references with the same resolved value", async t => {
    const f = fixture(t, anotherBot(ref));
    const other = "FLUXER_WIZARD_TEST_SECOND";
    const old = [process.env[ref.id], process.env[other]];
    for (const id of [ref.id, other]) process.env[id] = token;
    t.after(() => [ref.id, other].forEach((id, i) => {
      if (old[i] === undefined) delete process.env[id]; else process.env[id] = old[i];
    }));
    f.ctx.options.secretInputMode = "ref";
    f.text[1] = other;
    f.choices.splice(2, 0, "env");
    assert.equal(await f.interactive(true), "skip");
    assert.equal(f.calls.length, 0);
    assert.match(f.output.at(-1)!, /already used/);
  });
  await t.test("matching reference", async t => {
    const f = fixture(t, anotherBot(ref));
    f.ctx.options.secretInputMode = "ref";
    const old = process.env[ref.id];
    process.env[ref.id] = token;
    t.after(() => { if (old === undefined) delete process.env[ref.id]; else process.env[ref.id] = old; });
    f.text[1] = ref.id;
    f.choices.splice(2, 0, "env");
    await f.cancelled();
    assert.equal(f.calls.length, 0);
    assert.match(f.output.at(-1)!, /already used/);
  });
});

test("preview reports only unresolved credentials on this instance without exposing the reference", sdk, async t => {
  const absent = { ...ref, id: "FLUXER_WIZARD_TEST_ABSENT" };
  const old = process.env[absent.id];
  delete process.env[absent.id];
  t.after(() => { if (old !== undefined) process.env[absent.id] = old; });
  const cfg = anotherBot(absent);
  const f = fixture(t, cfg);
  assert.notEqual(await f.interactive(true), "skip");
  assert.match(f.output.at(-2)!, /could not check.*ops/i);
  assert.ok(!f.output.join(" ").includes(absent.id));
});

test("credentials from a different instance do not participate in the comparison", sdk, async t => {
  const cfg = anotherBot(ref);
  cfg.channels[channel].accounts.ops.origin = "https://other.invalid";
  const f = fixture(t, cfg);
  assert.notEqual(await f.interactive(true), "skip");
  assert.doesNotMatch(f.output.at(-2)!, /could not check/i);
});

test("host resuming an existing channel cannot silently reactivate other bots", sdk, async t => {
  const f = fixture(t, anotherBot(ref));
  const { WizardCancelledError } = await import("openclaw/plugin-sdk/setup");
  // Targeted channels add can set enabled=true and pass configured=false.
  await assert.rejects(() => f.interactive(false), WizardCancelledError);
  assert.equal(f.calls.length, 0);
  assert.match(f.output.at(-1)!, /ops/);
});

test("read-only setup entry distinguishes an unavailable SecretRef from a missing token", sdk, async () => {
  const { default: { plugin } } = await import("../src/setup-entry.ts");
  const cfg = anotherBot(ref);
  const a = plugin.config.resolveAccount(cfg, "ops");
  assert.equal(a.token, undefined);
  assert.equal(plugin.config.isConfigured(a), true);
  const info = plugin.config.describeAccount(a);
  assert.equal(info.configured, true);
  assert.equal(info.tokenStatus, "configured_unavailable");
  assert.ok(!JSON.stringify(info).includes(ref.id));
  assert.deepEqual(plugin.config.inspectAccount(cfg, "ops"), info);
  const resolved = plugin.config.inspectAccount(anotherBot(token), "ops");
  assert.equal(resolved.tokenStatus, "available");
  assert.equal(resolved.configured, true);
  assert.ok(!JSON.stringify(resolved).includes(token));
  assert.equal(plugin.config.inspectAccount(anotherBot(undefined), "ops").tokenStatus, "missing");
  const missing = plugin.config.resolveAccount(anotherBot(undefined), "ops");
  assert.equal(plugin.config.isConfigured(missing), false);
  const { setupPlugin } = await import("../src/setup-plugin.ts");
  assert.equal(setupPlugin.config.isConfigured(setupPlugin.config.resolveAccount(cfg, "ops")), false);
});

test("interactive setup can retry authentication or skip Fluxer without cancelling the other channels", sdk, async t => {
  await t.test("still disabled: skip only Fluxer", async t => {
    const cfg = anotherBot(ref);
    cfg.channels[channel].enabled = false;
    const f = fixture(t, cfg);
    assert.equal(await f.interactive(false), "skip");
    assert.equal(f.calls.length, 0);
  });
  await t.test("enabled account missing a token is not a resumed channel", async t => {
    const f = fixture(t, anotherBot(undefined));
    assert.equal((await setupWizard.getStatus(f.ctx)).configured, false);
    f.confirms[0] = false;
    assert.equal(await f.interactive(false), "skip");
    assert.doesNotMatch(f.output.join(" "), /disabled Fluxer/);
  });
  await t.test("retry", async t => {
    const f = fixture(t);
    const bot = f.responses["/users/@me"];
    let count = 0;
    f.responses["/users/@me"] = () => count++ ? bot : 401;
    f.text.push(token);
    f.confirms.unshift(true);
    const result = await f.interactive();
    assert.ok(result !== "skip");
    assert.equal(result.accountId, "lab");
    assert.equal(count, 3);
  });
  await t.test("host cancellation is not a channel skip", async t => {
    const f = fixture(t);
    const { WizardCancelledError } = await import("openclaw/plugin-sdk/setup");
    f.ctx.prompter.select = () => { throw new WizardCancelledError(); };
    await assert.rejects(() => f.interactive(), WizardCancelledError);
    assert.equal(f.calls.length, 0);
  });
  await t.test("skip after failed authentication", async t => {
    const f = fixture(t);
    f.responses["/users/@me"] = 401;
    f.confirms[0] = false;
    assert.equal(await f.interactive(), "skip");
  });
  await t.test("skip after preview", async t => {
    const f = fixture(t, anotherBot("other"));
    f.confirms[0] = false;
    assert.equal(await f.interactive(true), "skip");
    assert.match(f.output.at(-2)!, /ops/);
  });
});
