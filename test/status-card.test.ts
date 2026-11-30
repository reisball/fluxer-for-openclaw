import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createStatusCard } from "../src/status-card.ts";

function fixture(mode: "plain" | "icons" | "detailed" = "plain", opts: {
  summary?: boolean; recap?: boolean; fail?: "create" | "edit" | "delete" | "recap"; toolRowLimit?: number;
  deferCreate?: Promise<void>; deferEdit?: Promise<void>;
} = {}) {
  const operations: { target: string; id: string; text?: string; method: string }[] = [];
  const controller = new AbortController();
  const errors: string[] = [];
  const card = createStatusCard({
    mode, summary: opts.summary ?? false, recap: opts.recap ?? false,
    toolRowLimit: opts.toolRowLimit, target: "22", replyTo: "10",
    toolPresentation: name => ({ label: `Label ${name}`, icon: name === "read" ? "📖" : undefined }),
    onError: event => errors.push(event),
    transport: {
      signal: controller.signal,
      async send(target, text, replyTo, options) {
        assert.equal(options?.silent, true);
        const recap = /Elapsed|calls|Tool recap/.test(text);
        operations.push({ target, text, id: replyTo!, method: recap ? "RECAP" : "POST" });
        if (!recap) await opts.deferCreate;
        if (opts.fail === (recap ? "recap" : "create")) throw new Error("unconfirmed message");
        return recap ? "100" : "99";
      },
      async editText(target, id, text) {
        operations.push({ target, id, text, method: "PATCH" });
        await opts.deferEdit;
        if (opts.fail === "edit") throw new Error("unconfirmed edit");
      },
      async deleteMessage(target, id) {
        operations.push({ target, id, method: "DELETE" });
        if (opts.fail === "delete") throw new Error("unconfirmed deletion");
      },
    },
  });
  const { onItemEvent: item, onAgentRunTerminalOutcome: end } = card.options;
  const start = () => card.options.onPreparedAgentRunStart({ runId: "run-1", transcriptStart: null });
  const tool = (id: string, status: string, extra: object = {}) => item({
    kind: "tool", name: id, itemId: "tool:" + id, toolCallId: id,
    phase: status === "running" ? "start" : "end", status, ...extra,
  });
  return { ...card, start, tool, end, operations, controller, errors };
}

function mockClock(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  return (ms: number) => {
    now += ms;
    t.mock.timers.tick(ms);
  };
}

test("live card is only tools; advances in place; no timer, terminal edit or deletion before close", async (t) => {
  const tick = mockClock(t);
  for (const mode of ["plain", "icons"] as const) {
    const card = fixture(mode, { summary: true, recap: true });
    assert.ok(!Object.hasOwn(card.options, "onPlanUpdate"));
    card.start();
    card.tool("read", "running");
    await setImmediate();
    card.tool("read", "failed");
    card.tool("read", "running"); // late start must not overwrite a terminal outcome
    card.tool("unfinished", "running", { name: "read" });
    tick(1250);
    await setImmediate();
    const text = card.operations[1].text;
    assert.equal(text, mode === "plain" ? "Running: Label read\nFailed: Label read"
      : "📖 ⏳ Label read\n📖 ❌ Label read");
    tick(12000);
    card.end("completed");
    tick(30000);
    await setImmediate();
    assert.equal(card.operations.length, 2);
    await card.close(true);
    await card.close(true);
    assert.deepEqual(card.operations.map(e => [e.method, e.target, e.id]), [
      ["POST", "22", "10"], ["PATCH", "22", "99"], ["DELETE", "22", "99"], ["RECAP", "22", "10"],
    ]);
    assert.match(card.operations[3].text!, /00:13 · (?:Observed tool calls: 2|2 calls)/);
    assert.match(card.operations[3].text!, /(?:Unknown: |❔ )Label read ×1/);
    assert.match(card.operations[3].text!, /(?:Failed: |❌ )Label read ×1/);
  }
});

test("row caps preserve running priority; recap counts all distinct observed calls and groups matching outcomes", async (t) => {
  const tick = mockClock(t);
  for (const mode of ["plain", "icons", "detailed"] as const) {
    for (const [cap, capped] of [[undefined, 5], [8, 8]] as const) {
      const card = fixture(mode, { toolRowLimit: cap, summary: true, recap: true });
      card.start();
      card.tool("active", "running");
      await setImmediate();
      for (let i = 1; i <= 9; i++) card.tool(String(i), "completed");
      card.tool("10", "completed", { name: "9" });
      card.tool("11", "running", { suppressChannelProgress: true });
      tick(1250);
      await setImmediate();
      const live = card.operations[1].text!;
      assert.deepEqual([...live.matchAll(/Label (\w+)/g)].map(m => m[1]),
        ["active", "9", "9", "8", "7", "6", "5", "4"].slice(0, capped));
      await card.close(true);
      assert.match(card.operations.at(-1)!.text!, /11 calls|Observed tool calls: 11/);
      assert.match(card.operations.at(-1)!.text!, /Label 9 ×2/);
      assert.doesNotMatch(card.operations.at(-1)!.text!, /Label 11/);
    }
  }
});

test("no card before prepared tool work; a queued, replaced, or aborted run cannot post a recap", async () => {
  for (const stop of ["queue", "different run", "abort"] as const) {
    const card = fixture("plain", { summary: true, recap: true });
    card.tool("before", "running");
    card.start();
    card.tool("read", "running");
    await setImmediate();
    if (stop === "queue") card.options.onQueuedFollowupAdmitted();
    if (stop === "different run") card.options.onPreparedAgentRunStart({ runId: "run-2", transcriptStart: null });
    if (stop === "abort") card.controller.abort();
    card.tool("after", "running");
    await card.close(true);
    assert.deepEqual(card.operations.map(e => e.method), stop === "abort" ? ["POST"] : ["POST", "DELETE"]);
    assert.equal(card.operations[0].text, "Running: Label read");
  }
});

test("settlement cannot create a card that had not entered transport", async () => {
  const card = fixture("plain", { summary: true });
  card.start();
  card.tool("read", "running");
  await card.close(false);
  assert.deepEqual(card.operations, []);
});

test("late create receipt and in-flight edit each serialize before exact deletion", async (t) => {
  const tick = mockClock(t);
  for (const mode of ["create", "edit"] as const) {
    const deferred = Promise.withResolvers<void>();
    const card = fixture("plain", { summary: true,
      deferCreate: mode === "create" ? deferred.promise : undefined,
      deferEdit: mode === "edit" ? deferred.promise : undefined });
    card.start();
    card.tool("read", "running");
    await setImmediate();
    card.tool("read", "completed");
    if (mode === "edit") {
      tick(1250);
      await setImmediate();
    }
    card.end("completed");
    const close = card.close(true);
    card.tool("late", "completed");
    await setImmediate();
    const before = mode === "edit" ? ["POST", "PATCH"] : ["POST"];
    assert.deepEqual(card.operations.map(e => e.method), before);
    deferred.resolve();
    await close;
    assert.deepEqual(card.operations.map(e => e.method), [...before, "DELETE", "RECAP"]);
    assert.equal(card.operations.at(-2)!.id, "99");
  }
});

test("ambiguous create, failed edit, failed deletion and failed recap each fail once without retries", async (t) => {
  const tick = mockClock(t);
  for (const fail of ["create", "edit", "delete", "recap"] as const) {
    const card = fixture("plain", { fail, summary: true });
    card.start();
    card.tool("read", "running");
    await setImmediate();
    card.tool("read", "completed");
    tick(1250);
    await setImmediate();
    await card.close(true);
    await card.close(true);
    const event = fail === "delete" ? "status_card_delete_failed" :
      fail === "recap" ? "status_card_recap_failed" : "status_card_delivery_failed";
    assert.deepEqual(card.errors, [event]);
    assert.deepEqual(card.operations.map(e => e.method), fail === "create" ? ["POST", "RECAP"]
      : ["POST", "PATCH", "DELETE", "RECAP"]);
  }
});

test("only detailed mode shows channel-safe progressText and only while the tool is running", async (t) => {
  const tick = mockClock(t);
  for (const mode of ["plain", "icons", "detailed"] as const) {
    const card = fixture(mode, { recap: true });
    card.start();
    const privateFields = { title: "private title", meta: "private metadata", summary: "private summary",
      args: { cmd: "private arguments" }, output: "private output", result: "private result", error: "private error" };
    card.tool("read", "running", { ...privateFields, progressText: "not a live update" });
    await setImmediate();
    card.tool("read", "running", { ...privateFields, phase: "update", progressText: "Checking **source**\npage 2" });
    tick(1250);
    await setImmediate();
    if (mode === "detailed") assert.equal(card.operations[1].text, "📖 ⏳ Label read · Checking \\*\\*source\\*\\* page 2");
    else assert.equal(card.operations.length, 1);
    card.tool("read", "completed", { ...privateFields, progressText: "not a live update" });
    tick(1250);
    await setImmediate();
    assert.doesNotMatch(card.operations.at(-1)!.text!, /Checking /);
    await card.close(true);
    assert.doesNotMatch(card.operations.at(-1)!.text!, /Checking |Elapsed |calls/);
    for (const { text } of card.operations) assert.doesNotMatch(text ?? "", /private |not a live update/);
  }
});

test("retractions before create and after public detail neither leak nor leave a stale row", async (t) => {
  const tick = mockClock(t);
  const card = fixture("detailed", { summary: true, recap: true });
  card.start();
  card.tool("hidden", "running", { phase: "update", progressText: "Never published" });
  card.tool("hidden", "running", { hideFromChannelProgress: true });
  await setImmediate();
  assert.equal(card.operations.length, 0);

  card.tool("read", "running", { phase: "update", progressText: "Published progress" });
  await setImmediate();
  assert.match(card.operations[0].text!, /Published progress/);
  card.tool("read", "running", { kind: "status", phase: "update", progressText: "Non-tool update" });
  tick(1250);
  await setImmediate();
  assert.equal(card.operations.length, 1);
  card.tool("read", "running", { kind: "status", suppressChannelProgress: true });
  card.tool("read", "running", { phase: "update", progressText: "Cannot resurrect" });
  await setImmediate();
  assert.equal(card.operations[1].text, "—");
  await card.close(true);
  assert.deepEqual(card.operations.map(o => o.method), ["POST", "PATCH", "DELETE", "RECAP"]);
  assert.match(card.operations.at(-1)!.text!, /0 calls$/);
});

test("long escaped details and grouped recap stay within the text limit", async (t) => {
  const tick = mockClock(t);
  const card = fixture("detailed", { toolRowLimit: 12, summary: true, recap: true });
  card.start();
  for (let i = 0; i < 100; i++) card.tool("name" + i + "_🦞".repeat(50), "running", {
    phase: "update", progressText: "Progress *🦞".repeat(100),
  });
  await setImmediate();
  tick(1250);
  await card.close(true);
  const live = card.operations[0].text!;
  const recap = card.operations.at(-1)!.text!;
  assert.equal(live.split("\n").length, 12);
  assert.match(recap, /100 calls/);
  assert.match(recap, /\n…$/);
  for (const text of [live, recap]) {
    assert.ok(text.length <= 1900);
    assert.ok(text.isWellFormed());
    assert.doesNotMatch(text, /\\…/);
  }
});
