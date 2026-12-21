import "./offline-routing.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { configurationError, createInboundQueue, resolveAccount } from "../src/channel.ts";
import { channel } from "../src/identity.ts";
import { openIngressRecovery, plainText } from "../src/ingress-recovery.ts";
import type { FluxerMessage } from "../src/transport.ts";

const config = (settings: object = {}) => ({ channels: { [channel]: { accounts: { lab: {
  enabled: true, origin: "https://example.org", token: "fixture.token", dm: { policy: "pairing" },
  inboundRecovery: { enabled: true }, ...settings,
} } } } });
const text = (id: string, extra: Partial<FluxerMessage> = {}): FluxerMessage => ({
  id, guildId: "11", channelId: "22", senderId: "33", senderIsBot: false,
  senderName: "Example", text: "<@44> Secret text " + id, mentionedIds: ["44"], ...extra,
});
const dm = text("104", { scope: "direct", guildId: undefined, channelId: "77" });

async function until(check: () => boolean) {
  for (let i = 0; i < 500 && !check(); i++) await setImmediate();
  assert.ok(check());
}

// Model only the public SDK contract; each restart gets a new adapter, drain
// and in-memory queue. No host-internal worker or package paths in the tests.
function fixture() {
  const pending = new Map<string, any>();
  const completed = new Set<string>();
  const dispatched: string[] = [];
  const reads: string[] = [];
  const events: string[] = [];
  const messages = new Map([text("101"), text("102"), text("103", { channelId: "23" }), dm].map(m => [m.id, m]));
  const control = {
    approved: true, loseClaim: false, ambiguous: false, botId: "44", agentId: "example",
    cfg: config(), dispatch: async (_id: string) => {}, beforeCommit: () => {},
  };
  const queue = {
    async enqueueAuthorized(id: string, payload: any, options: any) {
      control.beforeCommit();
      options.assertCurrent();
      if (completed.has(id)) return { kind: "completed" };
      if (pending.has(id)) return { kind: "pending" };
      pending.set(id, { id, laneKey: options.laneKey, receivedAt: options.receivedAt, payload: JSON.parse(JSON.stringify(payload)) });
      return { kind: "accepted" };
    },
    async listPending() { return [...pending.values()]; },
    async prune({ pendingMaxEntries, pendingTtlMs }: any) {
      // The SDK treats omitted limits as unlimited, but zero as delete-all.
      events.push(`prune:${pendingMaxEntries}:${pendingTtlMs}`);
      if (pendingMaxEntries === undefined) return 0;
      const overflow = [...pending.keys()].slice(0, Math.max(0, pending.size - pendingMaxEntries));
      return overflow.filter(id => pending.delete(id)).length;
    },
    async complete(row: any) {
      assert.equal(row.claim.token, "current");
      if (control.loseClaim) return false;
      pending.delete(row.id);
      completed.add(row.id);
      if (control.ambiguous) throw new Error("Unconfirmed completion");
      return true;
    },
  };
  const state = {
    openChannelIngressQueue({ accountId }: any) { assert.equal(accountId, "lab"); return queue; },
    openChannelIngressDrain({ dispatchClaimedEvent, abortSignal, startLimit, prioritizePending }: any) {
      assert.equal(startLimit, 1);
      let task: Promise<void>;
      return {
        async recoverStaleClaims() { events.push("recover"); },
        async drainOnce() {
          const first = [...pending.values()].find(prioritizePending) ?? pending.values().next().value;
          if (!first) return { started: 0 };
          task = dispatchClaimedEvent({ ...first, claim: { token: "current" } }, { abortSignal });
          return { started: 1 };
        },
        async waitForIdle() { await task; },
        dispose() { events.push("dispose"); },
      };
    },
  };
  async function start() {
    const controller = new AbortController();
    const account = resolveAccount(control.cfg);
    const transport = {
      signal: controller.signal, botId: control.botId,
      readIngressMessage: async (_channel: string, id: string) => { reads.push(id); return messages.get(id); },
      typing: async () => {}, send: async () => { events.push("send"); return "999"; },
    } as any;
    const channelRuntime = {
      routing: { resolveAgentRoute: () => ({ agentId: control.agentId, sessionKey: "fixture", matchedBy: "binding.peer" }) },
      pairing: { upsertPairingRequest: async () => { events.push("challenge"); } },
      inbound: {
        ingress: { resolveStable: async () => ({ ingress: { admission: control.approved ? "dispatch" : "pairing-required" } }) },
        buildContext: (facts: any) => facts,
        dispatch: async ({ ctxPayload }: any) => {
          dispatched.push(ctxPayload.messageId);
          await control.dispatch(ctxPayload.messageId);
        },
      },
    };
    const recovery = await openIngressRecovery(state as any, account, transport, event => events.push(event));
    const send = createInboundQueue({ cfg: control.cfg, account, channelRuntime }, transport,
      (_level, event) => { events.push(event); }, body => body === "stop", undefined, undefined,
      { readConfig: () => control.cfg }, undefined, recovery);
    return { send, recovery, stop: () => controller.abort() };
  }
  async function interrupt() {
    const blocker = Promise.withResolvers<void>();
    control.dispatch = () => blocker.promise;
    const first = await start();
    // Hold each independent chat at dispatch. Only a predecessor on
    // the same key can keep an admitted message waiting for a restart.
    first.send(text("101"));
    first.send(text("201", { channelId: "23" }));
    first.send({ ...dm, id: "202" });
    await until(() => dispatched.length === 3);
    assert.deepEqual(dispatched, ["101", "201", "202"]);
    assert.deepEqual([...completed], ["101", "201", "202"]);
    for (const id of ["102", "103", "104"]) first.send(messages.get(id)!);
    await until(() => pending.size === 3 && dispatched.length === 3);
    assert.ok(completed.has("101"));
    first.stop();
    blocker.resolve();
    control.dispatch = async () => {};
  }
  return { start, interrupt, control, dispatched, events, reads, pending, completed, messages };
}

test("recovery requires explicit account opt-in and excludes volatile inputs", () => {
  const defaults = { enabled: false, maxAgeMinutes: 15, maxEntries: 32 };
  for (const inboundRecovery of [undefined, {}, { enabled: false }]) {
    assert.deepEqual(resolveAccount(config({ inboundRecovery })).inboundRecovery, defaults);
  }
  assert.deepEqual(resolveAccount(config()).inboundRecovery, { ...defaults, enabled: true });
  for (const inboundRecovery of [true, false, "true", null, [], { enabled: 1 }, { unknown: 0 },
    { maxEntries: -1 }, { maxEntries: 1.5 }, { maxAgeMinutes: null }, { maxAgeMinutes: 0.1 },
    { maxAgeMinutes: Number.MAX_SAFE_INTEGER }, { maxEntries: "0" }]) {
    assert.match(configurationError(resolveAccount(config({ inboundRecovery })))!, /inboundRecovery/);
  }
  for (const extra of [{ senderIsBot: true }, { referenceId: "11" }, { inboundAttachments: {} },
    { stickers: [{}] }, { voiceMessage: {} }, { voiceMessage: { live: {} } }]) {
    assert.equal(plainText(text("7", extra as any)), false);
  }
});

test("40 live texts survive the age and count thresholds while another chat starts", async t => {
  const f = fixture();
  const blocker = Promise.withResolvers<void>();
  f.control.dispatch = async id => { if (id === "101") await blocker.promise; };
  const run = await f.start();
  t.after(() => { run.stop(); blocker.resolve(); });
  run.send(text("101"));
  await until(() => f.dispatched.includes("101"));
  const backlog = Array.from({ length: 40 }, (_, index) => String(301 + index));
  for (const id of backlog) run.send(text(id));
  await until(() => f.pending.size === 40);
  run.send(dm);
  await until(() => f.dispatched.includes(dm.id));
  assert.deepEqual(f.dispatched, ["101", dm.id]);
  assert.deepEqual([...f.pending.keys()], backlog);
  for (const row of f.pending.values()) row.receivedAt -= 16 * 60_000;
  blocker.resolve();
  await until(() => f.dispatched.length === 42);
  assert.deepEqual(f.dispatched, ["101", dm.id, ...backlog]);
  assert.deepEqual(f.events.filter(e => e.startsWith("prune:") && e !== "prune:undefined:undefined"),
    ["prune:32:900000"]);
  assert.equal(f.pending.size, 0);
});

for (const [maxAgeMinutes, maxEntries, expected] of [
  [5, 0, ["103", "104"]], [0, 1, ["104"]], [0, 0, ["102", "103", "104"]], [30, 2, ["103", "104"]],
] as const) {
  test(`restart applies independent limits: age ${maxAgeMinutes}, count ${maxEntries}`, async t => {
    const f = fixture();
    await f.interrupt();
    f.control.cfg = config({ inboundRecovery: { enabled: true, maxAgeMinutes, maxEntries } });
    f.pending.get("102").receivedAt -= 20 * 60_000;
    f.pending.get("103").receivedAt -= 2 * 60_000;
    const run = await f.start();
    t.after(run.stop);
    await until(() => f.pending.size === 0 && f.dispatched.length === 3 + expected.length);
    assert.deepEqual(f.reads, expected);
    assert.deepEqual(f.dispatched.slice(3), expected);
    assert.ok(f.events.includes(`prune:${maxEntries || undefined}:${maxAgeMinutes ? maxAgeMinutes * 60_000 : undefined}`));
  });
}

test("recovered messages do not expire while waiting after a restart", async t => {
  const f = fixture();
  await f.interrupt();
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  f.control.dispatch = async () => { t.mock.timers.tick(20 * 60_000); };
  const run = await f.start();
  t.after(run.stop);
  await until(() => f.dispatched.length === 6);
  assert.deepEqual(f.reads, ["102", "103", "104"]);
});

test("restart consumes waiting text in order, not a dispatched turn or gateway duplicates", async () => {
  const f = fixture();
  await f.interrupt();
  assert.doesNotMatch(JSON.stringify([...f.pending.values()]), /Secret|Example|fixture|https:|<@44>/);
  const next = await f.start();
  f.messages.forEach(next.send);
  await until(() => f.dispatched.length === 6);
  assert.deepEqual(f.dispatched, ["101", "201", "202", "102", "103", "104"]);
  assert.deepEqual(f.reads, ["102", "103", "104"]);
  assert.equal(f.pending.size, 0);
  next.stop();
});

test("restart rechecks pairing and sender filters without issuing a new challenge", async () => {
  const f = fixture();
  await f.interrupt();
  f.control.cfg = config({ access: { channelAllowFrom: { "22": ["55"] } } });
  f.control.approved = false;
  const next = await f.start();
  next.send(dm);
  await until(() => f.completed.size === 6);
  await setImmediate();
  assert.deepEqual(f.dispatched, ["101", "201", "202", "103"]);
  assert.deepEqual(f.reads, ["103"]);
  assert.ok(!f.events.includes("challenge") && !f.events.includes("send"));
  next.stop();
});

for (const change of ["bot", "origin", "route", "message", "expired"]) {
  test("restart rejects a changed or expired row: " + change, async () => {
    const f = fixture();
    await f.interrupt();
    if (change === "bot") f.control.botId = "45";
    if (change === "origin") f.control.cfg = config({ origin: "https://different.example" });
    if (change === "route") f.control.agentId = "different";
    if (change === "expired") for (const row of f.pending.values()) row.receivedAt -= 16 * 60_000;
    if (change === "message") {
      f.messages.get("102")!.senderId = "55";
      f.messages.get("103")!.channelId = "22";
      f.messages.get("104")!.text = "edited";
    }
    const next = await f.start();
    await until(() => f.completed.size === 6);
    await setImmediate();
    assert.deepEqual(f.dispatched, ["101", "201", "202"]);
    if (change !== "message") assert.deepEqual(f.reads, []);
    next.stop();
  });
}

test("no fallback dispatch on lost authority or lost claim; controls stay volatile", async () => {
  const f = fixture();
  const first = await f.start();
  f.control.beforeCommit = () => { f.control.cfg = config({ enabled: false }); };
  first.send(text("101"));
  await until(() => f.events.includes("ingress_admission_failed"));
  assert.equal(f.pending.size, 0);
  f.control.beforeCommit = () => {};
  f.control.cfg = config();
  f.control.loseClaim = true;
  first.send(text("102"));
  first.send(text("103", { text: "stop" }));
  first.send(text("105", { text: "/help" }));
  await until(() => f.dispatched.includes("105"));
  assert.deepEqual([...f.pending.keys()], ["102"]);
  assert.deepEqual(f.dispatched, ["105"]);
  assert.ok(f.events.includes("ingress_claim_lost"));
  first.stop();
});

test("a lost claim does not block later ordinary messages on the same account", async () => {
  const f = fixture();
  const first = await f.start();
  f.control.loseClaim = true;
  first.send(text("101"));
  await until(() => f.events.includes("ingress_claim_lost"));
  f.control.loseClaim = false;
  first.send(text("102"));
  first.send(dm);
  // DMs pass a separate, asynchronous pairing check before joining dispatch.
  await until(() => f.pending.has(dm.id) || f.completed.has(dm.id));
  first.send(text("105", { text: "/help" }));
  await until(() => f.dispatched.includes("105"));
  assert.deepEqual(f.dispatched, ["102", "104", "105"]);
  assert.deepEqual([...f.pending.keys()], ["101"]);
  assert.equal(f.pending.get("101").laneKey, "101");
  first.stop();
});

for (const stage of ["completion", "dispatch"]) {
  test("no automatic retry after ambiguous " + stage, async () => {
    const f = fixture();
    f.control.ambiguous = stage === "completion";
    f.control.dispatch = async () => { throw new Error("Dispatch may already have had effects"); };
    const first = await f.start();
    first.send(text("101"));
    await until(() => f.events.includes("inbound_dispatch_failed"));
    first.stop();
    f.control.ambiguous = false;
    f.control.dispatch = async () => {};
    const next = await f.start();
    next.send(text("101"));
    next.send(text("102"));
    await until(() => f.dispatched.includes("102"));
    assert.deepEqual(f.dispatched, stage === "completion" ? ["102"] : ["101", "102"]);
    next.stop();
  });
}

test("overflow is not persisted; an older oversized snapshot drains in order without blocking other DMs", async t => {
  const f = fixture();
  f.control.cfg = config({ inboundRecovery: { enabled: true, maxEntries: 0 } });
  const blocker = Promise.withResolvers<void>();
  f.control.dispatch = async id => { if (id === "101") await blocker.promise; };
  const run = await f.start();
  t.after(() => { run.stop(); blocker.resolve(); });
  run.send(text("101"));
  await until(() => f.dispatched.includes("101"));
  for (let i = 0; i < 65; i++) run.send(text(String(500 + i)));
  await until(() => f.pending.size === 64);
  assert.ok(f.events.includes("inbound_dispatch_full"));
  assert.ok(!f.pending.has("564"));
  run.stop();
  blocker.resolve();

  // Populate a legacy snapshot via guarded persistence without passing
  // through the current live limits. Use a genuine DM binding from admission.
  const hold = Promise.withResolvers<void>();
  f.control.dispatch = async () => hold.promise;
  const seed = await f.start();
  t.after(() => { seed.stop(); hold.resolve(); });
  seed.send(dm);
  await until(() => f.dispatched.includes(dm.id));
  const backlog = Array.from({ length: 70 }, (_, i) => ({ ...dm, id: String(800 + i) }));
  seed.send(backlog[0]);
  await until(() => f.pending.has("800"));
  const binding = f.pending.get("800").payload.binding;
  for (const msg of backlog) {
    f.messages.set(msg.id, msg);
    if (msg.id !== "800") assert.ok(await seed.recovery.persist(msg, binding, () => {}));
  }
  seed.stop();
  hold.resolve();
  const wait = Promise.withResolvers<void>();
  f.control.dispatch = async id => { if (id === "800") await wait.promise; };
  const restart = await f.start();
  t.after(() => { restart.stop(); wait.resolve(); });
  await until(() => f.dispatched.includes("800"));
  const linked = { ...dm, id: "998", channelId: "79" };
  restart.send(linked);
  restart.send({ ...dm, id: "999", channelId: "78", senderId: "34" });
  await setImmediate();
  assert.ok(f.dispatched.includes("999"));
  assert.ok(!f.pending.has(linked.id), "an earlier unregistered session row must not be overtaken");
  wait.resolve();
  await until(() => f.dispatched.includes("869"));
  assert.deepEqual(f.dispatched.filter(id => id.startsWith("8")), backlog.map(m => m.id));
  restart.send(linked);
  restart.send(linked);
  await until(() => f.dispatched.includes(linked.id));
  assert.deepEqual(f.dispatched.filter(id => id === linked.id), [linked.id]);
});
