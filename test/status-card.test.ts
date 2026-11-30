import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createStatusCard } from "../src/status-card.ts";

function fixture(mode: "plain" | "icons" | "detailed" = "plain", opts: {
  recap?: boolean; fail?: "send" | "edit"; toolRowLimit?: number; deferEdit?: Promise<void>;
} = {}) {
  const operations: { target: string; id: string; text: string; method: string }[] = [];
  const controller = new AbortController();
  let errors = 0;
  const card = createStatusCard({
    mode, recap: opts.recap ?? false, toolRowLimit: opts.toolRowLimit, target: "22", replyTo: "10",
    toolPresentation: name => ({ label: `Label ${name}`, icon: name === "read" ? "📖" : undefined }),
    onError: () => { errors++; },
    transport: {
      signal: controller.signal,
      async send(target, text, replyTo, options) {
        assert.equal(options?.silent, true);
        operations.push({ target, text, id: replyTo!, method: "POST" });
        if (opts.fail === "send") throw new Error("unconfirmed create");
        return "99";
      },
      async editText(target, id, text) {
        operations.push({ target, id, text, method: "PATCH" });
        await opts.deferEdit;
        if (opts.fail === "edit") throw new Error("unconfirmed edit");
      },
    },
  });
  const { onItemEvent: item, onPlanUpdate: plan, onAgentRunTerminalOutcome: end } = card.options;
  const start = () => card.options.onPreparedAgentRunStart({ runId: "run-1", transcriptStart: null });
  const tool = (id: string, status: string, extra: object = {}) => item({
    kind: "tool", name: id, itemId: "tool:" + id, toolCallId: id,
    phase: status === "running" ? "start" : "end", status, ...extra,
  });
  return { ...card, start, tool, plan, end, operations, controller, errors: () => errors };
}

function mockClock(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  return (ms: number) => {
    now += ms;
    t.mock.timers.tick(ms);
  };
}

test("plain and icons carry the same plan and tool facts; one create and one terminal edit", async (t) => {
  mockClock(t);
  for (const mode of ["plain", "icons"] as const) {
    const card = fixture(mode, { recap: true });
    card.start();
    card.plan({ phase: "update", explanation: "NOT PUBLIC", steps: [
      { step: "Build package", status: "in_progress" }, { step: "Review", status: "pending" },
    ] });
    await setImmediate();
    card.tool("exec", "running", { args: { cmd: "DO NOT SHOW" }, title: "DO NOT SHOW",
      meta: "DO NOT SHOW", summary: "DO NOT SHOW", progressText: "DO NOT SHOW" });
    card.tool("exec", "failed");
    card.tool("exec", "running"); // late start must not overwrite a terminal outcome
    card.tool("read", "running"); // no outcome: unknown at run settlement
    card.tool("skip", "completed", { suppressChannelProgress: true });
    card.tool("hidden", "running", { hideFromChannelProgress: true });
    card.tool("hidden", "completed");
    card.end("completed");
    await card.close();
    assert.deepEqual(card.operations.map(e => [e.method, e.target, e.id]), [
      ["POST", "22", "10"], ["PATCH", "22", "99"],
    ]);
    const text = card.operations[1].text;
    if (mode === "plain") {
      assert.match(text, /\nTools\nUnknown: Label read\nFailed: Label exec\n/);
      assert.match(text, /Visible tool calls: 2/);
    } else {
      assert.match(text, /\n📖 ❔ Label read\n🛠️ ❌ Label exec\n\n⏱️ 00:00 · 2 calls/);
      assert.doesNotMatch(text, /\nTools\n|Failed:|Unknown:/);
    }
    assert.match(text, /Tool recap/);
    assert.doesNotMatch(text, /NOT PUBLIC|DO NOT SHOW|skip|hidden/);
  }
});

test("five tool rows favor active calls, then the latest outcomes; observed total is independent", async (t) => {
  const tick = mockClock(t);
  const card = fixture();
  card.start();
  card.tool("1", "running");
  await setImmediate();
  for (const id of ["2", "3", "4", "5", "6", "7"]) card.tool(id, "completed");
  card.tool("2", "completed");
  card.tool("1", "running");
  tick(1250);
  await setImmediate();
  assert.equal(card.operations.length, 2);
  assert.deepEqual(card.operations[1].text.split("\n").slice(3), [
    "Running: Label 1", "Succeeded: Label 7", "Succeeded: Label 6",
    "Succeeded: Label 5", "Succeeded: Label 4", "", "Elapsed since dispatch: 00:01 · Visible tool calls: 7",
  ]);
  card.end("failed");
  await card.close();
  assert.match(card.operations.at(-1)!.text, /^OpenClaw · Failed/);
  assert.doesNotMatch(card.operations.at(-1)!.text, /Tool recap/);
});

test("out-of-run, queued and aborted callbacks cannot post; a missing terminal is not success", async () => {
  const card = fixture();
  card.tool("before", "running");
  card.start();
  card.options.onQueuedFollowupAdmitted();
  card.tool("later", "running");
  await card.close();
  assert.deepEqual(card.operations, []);

  const missing = fixture();
  missing.start();
  missing.tool("x", "running");
  await missing.close();
  assert.equal(missing.operations.length, 1);
  assert.match(missing.operations[0].text, /^OpenClaw · Outcome unavailable/);

  const aborted = fixture();
  aborted.start();
  aborted.tool("x", "running");
  aborted.controller.abort();
  await aborted.close();
  assert.deepEqual(aborted.operations, []);
});

test("create and patch failures stop card writes without throwing or recreating the card", async () => {
  for (const fail of ["send", "edit"] as const) {
    const card = fixture("plain", { fail });
    card.start();
    card.tool("read", "running");
    await setImmediate();
    card.tool("read", "completed");
    card.end("completed");
    await card.close();
    await card.close();
    assert.equal(card.errors(), 1);
    assert.equal(card.operations.filter(e => e.method === "POST").length, 1);
    assert.equal(card.operations.filter(e => e.method === "PATCH").length, fail === "send" ? 0 : 1);
  }
});

test("idle clock edits only an existing card, uses dispatch time, and freezes at terminal outcome", async (t) => {
  const tick = mockClock(t);
  const card = fixture("plain", { recap: true });
  tick(4000); // Time before the SDK starts the run still counts.
  card.start();
  tick(2000);
  assert.deepEqual(card.operations, []);
  card.plan({ phase: "update", steps: [{ step: "Wait", status: "in_progress" }] });
  await setImmediate();
  assert.match(card.operations[0].text, /00:06 · Visible tool calls: 0/);
  t.mock.timers.setTime(Date.now() + 3_600_000);
  tick(9999);
  await setImmediate();
  assert.equal(card.operations.length, 1);
  tick(1);
  await setImmediate();
  assert.deepEqual(card.operations.map(({ method, id }) => [method, id]), [["POST", "10"], ["PATCH", "99"]]);
  assert.match(card.operations[1].text, /00:16 · Visible tool calls: 0/);
  tick(2500);
  card.end("completed");
  await setImmediate();
  assert.match(card.operations[2].text, /Tool recap · Elapsed since dispatch: 00:18/);
  tick(30000);
  await card.close();
  assert.equal(card.operations.length, 3);
});

test("a terminal callback during an idle edit freezes time and does not begin a concurrent edit", async (t) => {
  const tick = mockClock(t);
  const deferred = Promise.withResolvers<void>();
  const card = fixture("plain", { recap: true, deferEdit: deferred.promise });
  card.start();
  card.tool("read", "running");
  await setImmediate();
  tick(10000);
  await setImmediate();
  tick(3000);
  card.end("failed");
  tick(30000);
  await setImmediate();
  assert.equal(card.operations.length, 2);
  deferred.resolve();
  await card.close();
  assert.match(card.operations[2].text, /^OpenClaw · Failed/);
  assert.match(card.operations[2].text, /Tool recap · Elapsed since dispatch: 00:13/);
  assert.equal(card.operations.length, 3);
});

test("queue admission, a different run, close, abort, and timer edit errors stop idle edits", async (t) => {
  const tick = mockClock(t);
  for (const stop of ["queue", "different run", "close", "abort", "error"] as const) {
    const card = fixture("plain", { fail: stop === "error" ? "edit" : undefined });
    card.start();
    card.tool("read", "running");
    await setImmediate();
    assert.equal(card.operations.length, 1);
    tick(2000);
    if (stop === "queue") card.options.onQueuedFollowupAdmitted();
    if (stop === "different run") card.options.onPreparedAgentRunStart({ runId: "run-2", transcriptStart: null });
    if (stop === "close") await card.close();
    if (stop === "abort") card.controller.abort();
    if (stop === "error") {
      tick(8000);
      await setImmediate();
      assert.equal(card.errors(), 1);
    }
    const writes = card.operations.length;
    tick(30000);
    await setImmediate();
    assert.equal(card.operations.length, writes, stop);
    await card.close();
    if (["queue", "different run", "close"].includes(stop)) {
      assert.equal(card.operations.length, 2);
      assert.match(card.operations[1].text, /^OpenClaw · Outcome unavailable/);
      assert.match(card.operations[1].text, /00:02 · Visible tool calls: 1/);
    } else {
      assert.equal(card.operations.length, stop === "abort" ? 1 : 2);
    }
  }
});

test("configured live row cap preserves running priority and the total in all enabled modes", async (t) => {
  const tick = mockClock(t);
  for (const mode of ["plain", "icons", "detailed"] as const) {
    const card = fixture(mode, { toolRowLimit: 8 });
    card.start();
    card.tool("active", "running");
    await setImmediate();
    for (let i = 1; i <= 9; i++) card.tool(String(i), "completed");
    tick(1250);
    await setImmediate();
    const live = card.operations[1].text;
    assert.deepEqual([...live.matchAll(/Label (\w+)/g)].map(m => m[1]),
      ["active", "9", "8", "7", "6", "5", "4", "3"]);
    assert.match(live, mode === "plain" ? /Visible tool calls: 10/ : /10 calls/);
    await card.close();
  }
});

test("max tool rows, long escaped SDK plan and recap stay inside one message", async () => {
  const card = fixture("icons", { toolRowLimit: 12, recap: true });
  card.start();
  card.plan({ phase: "update", steps: Array.from({ length: 5 }, () => ({
    step: "_🦞".repeat(200), status: "in_progress",
  })) });
  await setImmediate();
  for (let i = 0; i < 100; i++) card.tool("name" + i + "*🦞".repeat(50), "completed");
  card.end("completed");
  await card.close();
  const final = card.operations.at(-1)!.text;
  assert.ok(final.length <= 1900);
  assert.ok(final.isWellFormed());
  assert.equal(final.match(/In progress:/g)?.length, 5);
  assert.equal(final.split("\n\n")[1].match(/^🛠️ ✅ Label/gm)?.length, 12);
  assert.match(final, /100 calls/);
  assert.match(final, /📋 Tool recap\n🛠️ ✅ Label .* ×1\n/);
  assert.match(final, /\n…$/);
  assert.doesNotMatch(final, /\\…/);
});

test("only detailed mode shows live SDK tool progressText; it never uses other item fields", async (t) => {
  const tick = mockClock(t);
  for (const mode of ["plain", "icons", "detailed"] as const) {
    const card = fixture(mode, { recap: true });
    card.start();
    const privateFields = { title: "private title", meta: "private metadata", summary: "private summary",
      args: { cmd: "private arguments" }, output: "private output", result: "private result", error: "private error" };
    card.tool("read", "running", privateFields);
    await setImmediate();
    card.tool("read", "running", { ...privateFields, phase: "update", progressText: "Checking **source**\npage 2" });
    tick(1250);
    await setImmediate();
    if (mode === "detailed") {
      assert.equal(card.operations.length, 2);
      assert.match(card.operations[1].text, /📖 ⏳ Label read · Checking \\\*\\\*source\\\*\\\* page 2/);
    } else {
      assert.equal(card.operations.length, 1);
    }
    card.tool("read", "completed", { ...privateFields, progressText: "not a live update" });
    card.end("completed");
    await card.close();
    assert.doesNotMatch(card.operations.at(-1)!.text, /Checking |not a live update/);
    for (const { text } of card.operations) assert.doesNotMatch(text, /private /);
  }
});

test("SDK tool hide flags retract an existing detailed row and block later detail updates", async (t) => {
  const tick = mockClock(t);
  const card = fixture("detailed", { recap: true });
  card.start();
  card.tool("read", "running");
  await setImmediate();
  card.tool("read", "running", { phase: "update", progressText: "Published progress" });
  tick(1250);
  await setImmediate();
  assert.match(card.operations[1].text, /Published progress/);
  card.tool("read", "running", { phase: "update", hideFromChannelProgress: true, progressText: "Do not show" });
  card.tool("read", "running", { phase: "update", progressText: "Do not show" });
  card.end("completed");
  await card.close();
  const final = card.operations.at(-1)!.text;
  assert.match(final, /0 calls/);
  assert.doesNotMatch(final, /Label read|Published progress|Do not show/);
});

test("detailed mode budgets all visible rows and elapsed count within one message", async (t) => {
  const tick = mockClock(t);
  const card = fixture("detailed", { toolRowLimit: 12 });
  card.start();
  card.plan({ phase: "update", steps: Array.from({ length: 5 }, () => ({
    step: "_🦞".repeat(200), status: "in_progress",
  })) });
  await setImmediate();
  for (let i = 0; i < 12; i++) card.tool("name" + i + "_🦞".repeat(50), "running", {
    phase: "update", progressText: "Progress *🦞".repeat(100),
  });
  tick(1250);
  await setImmediate();
  const live = card.operations.at(-1)!.text;
  assert.ok(live.length <= 1900);
  assert.ok(live.isWellFormed());
  assert.equal(live.match(/^🛠️ ⏳ Label .* · Progress /gm)?.length, 12);
  assert.match(live, /⏱️ 00:01 · 12 calls$/);
  assert.doesNotMatch(live, /\\…/);
  await card.close();
});

test("non-tool items cannot add detail to a tool row but can retract it", async (t) => {
  const tick = mockClock(t);
  const card = fixture("detailed");
  card.start();
  card.tool("read", "running");
  await setImmediate();
  card.tool("read", "running", { kind: "status", phase: "update", progressText: "Non-tool update" });
  tick(1250);
  await setImmediate();
  assert.equal(card.operations.length, 1);
  card.tool("read", "running", { kind: "status", phase: "update", suppressChannelProgress: true });
  tick(1250);
  await setImmediate();
  assert.match(card.operations.at(-1)!.text, /0 calls/);
  await card.close();
});

test("a retraction before transport avoids an empty create and drops withdrawn edit text", async (t) => {
  const tick = mockClock(t);
  const card = fixture("detailed");
  card.start();
  card.tool("read", "running", { phase: "update", progressText: "Unsent create detail" });
  card.tool("read", "running", { hideFromChannelProgress: true });
  await setImmediate();
  assert.equal(card.operations.length, 0);

  tick(1250);
  card.tool("exec", "running");
  await setImmediate();
  card.tool("exec", "running", { phase: "update", progressText: "Unsent edit detail" });
  tick(1250);
  card.tool("exec", "running", { hideFromChannelProgress: true });
  await setImmediate();
  assert.equal(card.operations.length, 2);
  assert.match(card.operations[1].text, /0 calls/);
  assert.doesNotMatch(card.operations[1].text, /Unsent edit detail/);
  await card.close();
});
