import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const [staged, stateDir] = process.argv.slice(2);
process.env.OPENCLAW_STATE_DIR = stateDir;
process.env.OPENCLAW_CONFIG_PATH = join(stateDir, "openclaw.json");

async function checkAccountLifecycle() {
  const channel = "fluxer-for-openclaw";
  const origin = "https://lifecycle.fluxer.invalid";
  const otherOrigin = "https://other-lifecycle.fluxer.invalid";
  const gatewayUrl = site => site.replace("https:", "wss:") + "/ws";
  const token = "fixture-lifecycle-token";
  const guildId = "30";
  const named = site => ({ enabled: true, origin: site, access: { communityIds: [guildId] }, token });
  const cfg = { channels: { [channel]: { accounts: {
    primary: named(origin),
    dm: { ...named(origin), dm: { policy: "allowlist", allowFrom: ["42"] } },
    duplicate: named("https://LifeCycle.Fluxer.invalid:443/"),
    independent: named(otherOrigin),
  } } } };
  const sockets = [];
  const requests = [];
  const posts = [];
  const runs = [];
  const originalFetch = globalThis.fetch;
  const OriginalWebSocket = globalThis.WebSocket;
  const allowedGateways = [origin, otherOrigin].map(site => gatewayUrl(site) + "?v=1&encoding=json");

  globalThis.WebSocket = class extends EventEmitter {
    readyState = 1;
    constructor(url) {
      super();
      sockets.push(this);
      assert.ok(allowedGateways.includes(url), "Unexpected fixture gateway");
      this.url = url;
      queueMicrotask(() => this.frame({ op: 10, d: { heartbeat_interval: 60_000 } }));
    }
    frame(frame) {
      if (this.readyState === 1) this.emit("message", JSON.stringify(frame));
    }
    send(data) {
      const { op, d } = JSON.parse(data);
      if (op === 1) return this.frame({ op: 11 });
      if (op === 2) this.identify = d;
      if (op === 6) this.resume = d;
    }
    ready(sessionId, botId) {
      this.frame({ op: 0, t: "READY", s: 1, d: {
        user: { id: botId, bot: true }, session_id: sessionId, guilds: [],
      } });
    }
    close(code = 1000) {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.emit("close", code);
    }
  };
  globalThis.fetch = async (url, init) => {
    const { pathname, origin: site } = new URL(url);
    requests.push({ site, pathname });
    assert.ok([origin, otherOrigin].includes(site), "Unexpected fixture origin");
    assert.equal(init.redirect, "error");
    const authorization = new Headers(init.headers).get("Authorization");
    if (init.method === "GET" && pathname === "/.well-known/fluxer") {
      assert.equal(authorization, null);
      return Response.json({ endpoints: { api_public: site + "/api", gateway: gatewayUrl(site) } });
    }
    assert.equal(authorization, "Bot " + token);
    if (init.method === "GET" && pathname === "/api/v1/gateway/bot") {
      return Response.json({ url: gatewayUrl(site), shards: 1 });
    }
    if (init.method === "GET" && pathname === "/api/v1/channels/20") {
      return Response.json({ id: "20", guild_id: guildId });
    }
    assert.equal(init.method, "POST");
    assert.equal(pathname, "/api/v1/channels/20/messages");
    posts.push({ site, authorization, text: JSON.parse(init.body).content });
    return Response.json({ id: "1000", channel_id: "20" });
  };
  globalThis.fetch.mock = {};

  const { plugin } = await import(pathToFileURL(join(staged, "dist/index.js")));
  const { version } = JSON.parse(await readFile(join(staged, "node_modules/openclaw/package.json"), "utf8"));
  const notExpected = () => assert.fail("Lifecycle smoke must not dispatch inbound messages");
  const channelRuntime = {
    routing: { resolveAgentRoute: notExpected },
    text: { chunkText: notExpected },
    inbound: { buildContext: notExpected, dispatch: notExpected },
  };

  function start(accountId, runtime = channelRuntime) {
    const run = { abort: new AbortController(), status: { accountId }, logs: [] };
    runs.push(run);
    run.task = plugin.gateway.startAccount({
      cfg, accountId, account: plugin.config.resolveAccount(cfg, accountId),
      abortSignal: run.abort.signal, channelRuntime: runtime,
      log: Object.fromEntries(["info", "warn", "error"].map(level =>
        [level, line => run.logs.push([level, JSON.parse(line).event])])),
      getStatus: () => run.status, setStatus: status => { run.status = status; },
    });
    run.task.then(() => { run.settled = true; }, () => { run.settled = true; });
    return run;
  }
  async function waitFor(predicate, message) {
    const deadline = performance.now() + 4000;
    while (!predicate() && performance.now() < deadline) await sleep(10);
    assert.ok(predicate(), message);
  }

  try {
    const partialRuntime = { ...channelRuntime, inbound: { ...channelRuntime.inbound, ingress: {} } };
    const dm = start("dm", partialRuntime);
    await assert.rejects(dm.task, /incompatible OpenClaw channel runtime.*resolveStable/);
    assert.deepEqual([requests.length, sockets.length], [0, 0], "DM verification is required before connecting");

    const primary = start("primary", partialRuntime);
    await waitFor(() => sockets[0]?.identify, "Primary must identify");
    assert.equal(sockets[0].url, allowedGateways[0]);
    assert.equal(sockets[0].identify.token, token);
    sockets[0].ready("fixture-primary-session", "90");
    await waitFor(() => primary.status.connected === true, "Primary must be connected");

    const beforeDuplicate = [requests.length, sockets.length];
    const duplicate = start("duplicate");
    await waitFor(() => duplicate.settled, "Duplicate must reject without waiting for a handshake");
    await assert.rejects(duplicate.task, /bot token already in use for this origin/i);
    assert.deepEqual([requests.length, sockets.length], beforeDuplicate, "Duplicate must not start discovery or open a socket");
    assert.equal(primary.status.connected, true);

    const independent = start("independent");
    await waitFor(() => sockets[1]?.identify, "Same token on another origin must identify");
    assert.equal(sockets[1].url, allowedGateways[1]);
    assert.equal(sockets[1].identify.token, token);
    sockets[1].ready("fixture-independent-session", "91");
    await waitFor(() => independent.status.connected === true, "Independent account must be connected");

    sockets[0].close(1006);
    await waitFor(() => primary.status.connected === false, "Reconnectable close must mark the primary disconnected");
    assert.ok(primary.logs.some(([level, event]) => level === "warn" && event === "fluxer_gateway_disconnected"));
    await waitFor(() => sockets[2]?.resume, "Primary must try to resume its original session");
    assert.equal(sockets[2].url, allowedGateways[0]);
    assert.deepEqual(sockets[2].resume, { token, session_id: "fixture-primary-session", seq: 1 });
    // Hold back RESUMED so this cannot accidentally test a send after reconnect.
    assert.equal(primary.status.connected, false);
    await plugin.outbound.sendText({ cfg, to: channel + ":20", accountId: "primary", text: "During reconnect" });
    assert.deepEqual(posts, [{ site: origin, authorization: "Bot " + token, text: "During reconnect" }]);
    assert.equal(primary.status.connected, false);
    assert.equal(independent.status.connected, true);

    sockets[2].frame({ op: 0, t: "RESUMED", s: 2, d: null });
    await waitFor(() => primary.status.connected === true, "RESUMED must restore the primary's connected status");

    sockets[2].close(4004);
    await assert.rejects(primary.task, /Fluxer connection failed/);
    assert.equal(primary.status.connected, false);
    assert.deepEqual(primary.logs.filter(([level]) => level === "error"), [["error", "fluxer_gateway_auth_failed"]]);
  } finally {
    for (const run of runs) run.abort.abort();
    try {
      await Promise.allSettled(runs.map(run => run.task));
    } finally {
      globalThis.fetch = originalFetch;
      globalThis.WebSocket = OriginalWebSocket;
    }
  }
  console.log("OpenClaw " + version + " packaged account lifecycle smoke passed (mock Fluxer)");
}

// The Fluxer SDK caches its first WebSocket constructor; use a separate process.
await checkAccountLifecycle();
