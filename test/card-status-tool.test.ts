import assert from "node:assert/strict";
import nodeTest from "node:test";
import { setImmediate } from "node:timers/promises";
import { createStatusCard } from "../src/status-card.ts";

const channel = "fluxer-for-openclaw";
let hasSdk = true;
try {
  import.meta.resolve("openclaw/plugin-sdk/channel-outbound");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
  hasSdk = false;
}
const sdk = hasSdk ? await import("openclaw/plugin-sdk/channel-outbound") : undefined;
const test = hasSdk ? nodeTest : nodeTest.skip;

const caller = {
  messageChannel: channel, agentAccountId: "alpha", nativeChannelId: "20", sessionKey: "fixture",
  runId: "one", agentId: "agent", assertInvocationCurrent() { },
};
async function factory() {
  const { default: entry } = await import("../src/index.ts");
  let create;
  const config = {
    channels: {
      [channel]: {
        behavior: {
          streaming: { mode: "progress" },
          statusCard: { status: { mode: "list" } }
        }, accounts: { alpha: { enabled: true } }
      }
    }
  };
  entry.register({
    registrationMode: "full", config, registerChannel() { }, on() { },
    registerTool(tool, options) {
      if (options.name === "fluxer_status") {
        assert.equal(tool.contextVersion, 2);
        create = tool.create;
      }
    },
  });
  assert.equal(typeof create, "function");
  return create;
}

function fixture(t, runId: string | null = "one", mode = "list", summary = false) {
  const events: string[][] = [];
  const abort = new AbortController();
  const card = createStatusCard({
    sdk: sdk!, signal: abort.signal, summary, summaryPlacement: "append", recap: false, target: "20",
    scope: { accountId: "alpha", agentId: "agent", sessionKey: "fixture" },
    behavior: {
      streaming: { mode: "progress", progress: { toolProgress: true, commentary: true } },
      fluxer: { status: { mode } }
    },
    toolPresentation: name => ({ label: name }),
    transport: {
      signal: new AbortController().signal,
      async send(target, text, _reply, options) {
        assert.equal(options?.silent, true);
        events.push(["POST", target, text]);
        return "123";
      },
      async editText(_target, id, text) { events.push(["PATCH", id, text]); },
      async deleteMessage(_target, id) { events.push(["DELETE", id]); },
    }, onError: assert.fail,
  });
  t.after(() => card.close());
  if (runId) card.options.onPreparedAgentRunStart({ runId, transcriptStart: null });
  const result = (id: string, extra = {}) => card.options.onItemEvent({
    kind: "tool", name: "fluxer_status", toolCallId: id, phase: "end", status: "completed", ...extra,
  });
  return { card, result, events, abort };
}

test("first-attempt tools require the same card and confirmed run at execution", async t => {
  const create = await factory();
  const first = fixture(t, null);
  const tool = create(caller);
  assert.ok(tool);
  for (const key of ["messageChannel", "agentId", "sessionKey", "agentAccountId", "nativeChannelId"]) {
    assert.equal(create({ ...caller, [key]: "wrong" }), null);
  }
  assert.equal(create({ ...caller, runId: undefined }), null);
  await assert.rejects(tool.execute("x", { text: "Too early" }), /no longer available/);
  const second = fixture(t, null);
  assert.equal(create(caller), null);
  first.card.options.onPreparedAgentRunStart({ runId: "two", transcriptStart: null });
  second.card.options.onPreparedAgentRunStart({ runId: "one", transcriptStart: null });
  await assert.rejects(tool.execute("x", { text: "Wrong card" }), /no longer available/);
  first.result("x"); second.result("x");
  await setImmediate();
  assert.deepEqual(first.events, []);
  assert.deepEqual(second.events, []);
});

test("a card closed before run start cannot be reused by an early tool handle", async t => {
  const create = await factory();
  const early = fixture(t, null);
  const tool = create(caller);
  assert.ok(tool);
  await early.card.close();
  assert.equal(create(caller), null);
  fixture(t);
  await assert.rejects(tool.execute("x", { text: "Late" }), /no longer available/);
});

test("a successful, visible status updates the existing card once without replacing plan or tools", async t => {
  const create = await factory();
  const { card, result, events } = fixture(t);
  const tool = create(caller);
  assert.ok(tool);
  card.options.onPlanUpdate({ phase: "update", explanation: "0/1 complete", steps: [{ step: "Build", status: "in_progress" }] });
  card.options.onItemEvent({ kind: "tool", name: "read", toolCallId: "a", phase: "end", status: "completed" });
  await setImmediate();
  assert.equal(events.length, 1);
  await tool.execute("b", { text: "Checking result" });
  result("b");
  result("b");
  await new Promise(resolve => setTimeout(resolve, 1500));
  assert.deepEqual(events.map(e => e.slice(0, 2)), [["POST", "20"], ["PATCH", "123"]]);
  assert.match(events[1][2], /0\/1 complete.*Checking result.*Read.*Build/s);
  assert.equal(events[1][2].split("Checking result").length, 2);
  assert.doesNotMatch(events[1][2], /fluxer.status/i);
});

test("parallel cards with same call ID stay separate and ambiguous or stale handles cannot write", async t => {
  const create = await factory();
  assert.equal(create(caller), null);
  const first = fixture(t);
  const second = fixture(t, "two");
  const tool = create(caller);
  for (const key of ["runId", "messageChannel", "agentId", "sessionKey", "agentAccountId", "nativeChannelId"]) {
    assert.equal(create({ ...caller, [key]: "wrong" }), null);
    assert.equal(create({ ...caller, [key]: undefined }), null);
  }
  await tool.execute("x", { text: "First note" });
  await create({ ...caller, runId: "two" }).execute("x", { text: "Other note" });
  second.result("x"); first.result("x");
  await setImmediate();
  assert.match(first.events[0][2], /First note/);
  assert.match(second.events[0][2], /Other note/);
  const collision = fixture(t);
  assert.equal(create(caller), null);
  await assert.rejects(tool.execute("b", { text: "Ambiguous" }));
  await collision.card.close();
  await first.card.close();
  fixture(t);
  await assert.rejects(tool.execute("c", { text: "Stale" }));
});

test("no status from hidden, suppressed, failed, unconfirmed, withdrawn or cancelled actions", async t => {
  const create = await factory();
  const { result, events, abort, card } = fixture(t);
  const tool = create(caller);
  for (const [i, flags] of [{ hideFromChannelProgress: true }, { suppressChannelProgress: true }, { status: "failed" }].entries()) {
    const id = String(i);
    await tool.execute(id, { text: "Never display" });
    result(id, flags); result(id);
  }
  await tool.execute("missing", { text: "No completion" });
  await assert.rejects(tool.execute("blank", { text: " " }));
  await assert.rejects(tool.execute("abort", { text: "Stopped" }, AbortSignal.abort()));
  await assert.rejects(create({ ...caller, assertInvocationCurrent() { throw Error("revoked"); } }).execute("bad", { text: "revoked" }), /revoked/);
  await setImmediate();
  assert.deepEqual(events, []);
  abort.abort();
  assert.equal(create(caller), null);
  await assert.rejects(tool.execute("d", { text: "Too late" }));
  await card.close();
});

test("no status tool for headline, queued replacement or completed run", async t => {
  const create = await factory();
  const head = fixture(t, "one", "headline");
  assert.equal(create(caller), null);
  await head.card.close();
  const f = fixture(t);
  const tool = create(caller);
  await f.card.options.onQueuedFollowupAdmitted();
  await assert.rejects(tool.execute("q", { text: "Wrong turn" }));
  assert.equal(create(caller), null);
  const g = fixture(t);
  g.card.options.onAgentRunTerminalOutcome("completed");
  assert.equal(create(caller), null);
});

test("late withdrawal by ID clears only the note; retries cannot resurrect it", async t => {
  const create = await factory();
  const { card, result, events } = fixture(t);
  const tool = create(caller);
  await tool.execute("s", { text: "Short note" });
  result("s");
  await setImmediate();
  assert.match(events[0][2], /Short note/);
  card.options.onItemEvent({ itemId: "tool:s", hideFromChannelProgress: true });
  await tool.execute("s", { text: "Retry" });
  result("s");
  await setImmediate();
  assert.deepEqual(events.slice(1), [["DELETE", "123"]]);
});

test("status updates are not extra calls in the final summary", async t => {
  const create = await factory();
  const f = fixture(t, "one", "list", true);
  const tool = create(caller);
  await tool.execute("s", { text: "Only a note" });
  f.result("s", { phase: "start", status: "running" });
  f.result("s");
  await setImmediate();
  assert.equal(f.events.length, 1);
  assert.doesNotMatch(f.events[0][2], /fluxer.status/i);
  await f.card.close({ id: "answer", text: "Done" });
  assert.match(f.events.at(-1)[2], /Done.*0 calls/s);
});
