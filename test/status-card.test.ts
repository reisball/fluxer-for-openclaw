import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createStatusCard } from "../src/status-card.ts";

function fixture(mode: "plain" | "icons" | "detailed" = "plain", opts: {
  commentary?: boolean; summary?: boolean; recap?: boolean; fail?: "create" | "edit" | "delete" | "recap"; toolRowLimit?: number;
  deferCreate?: Promise<void>; deferEdit?: Promise<void>;
} = {}) {
  const operations: { target: string; id: string; text?: string; method: string }[] = [];
  const controller = new AbortController();
  const errors: string[] = [];
  const card = createStatusCard({
    mode, isCompletePreamble: opts.commentary ? () => true : undefined, summary: opts.summary ?? false, recap: opts.recap ?? false,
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

test("Working header displays elapsed time and refreshes in place until terminal outcome", async (t) => {
  const tick = mockClock(t);
  for (const mode of ["plain", "icons", "detailed"] as const) {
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
    const header = (elapsed: string) => (mode === "plain" ? "" : "⏳ ") + "Working · " + elapsed;
    assert.equal(card.operations[0].text, header("00:00") + "\n\n" +
      (mode === "plain" ? "Running: Label read" : "📖 ⏳ Label read"));
    const rows = mode === "plain" ? "Failed: Label read\nRunning: Label read" : "📖 ❌ Label read\n📖 ⏳ Label read";
    assert.equal(card.operations[1].text, header("00:01") + "\n\n" + rows);
    tick(9999);
    await setImmediate();
    assert.equal(card.operations.length, 2);
    tick(1);
    await setImmediate();
    assert.equal(card.operations[2].text, header("00:11") + "\n\n" + rows);
    card.end("completed");
    tick(30000);
    await setImmediate();
    assert.equal(card.operations.length, 3);
    await card.close({ id: "300" });
    await card.close({ id: "300" });
    assert.deepEqual(card.operations.map(e => [e.method, e.target, e.id]), [
      ["POST", "22", "10"], ["PATCH", "22", "99"], ["PATCH", "22", "99"], ["DELETE", "22", "99"], ["RECAP", "22", "300"],
    ]);
    assert.match(card.operations[4].text!, /00:11 · (?:Observed tool calls: 2|2 calls)/);
    assert.match(card.operations[4].text!, /(?:Unknown: |❔ )Label read ×1/);
    assert.match(card.operations[4].text!, /(?:Failed: |❌ )Label read ×1/);
  }
});

test("clock requires a confirmed card and off-screen updates do not accelerate clock writes", async (t) => {
  const tick = mockClock(t);
  const deferred = Promise.withResolvers<void>();
  const card = fixture("plain", { toolRowLimit: 1, deferCreate: deferred.promise });
  card.start();
  card.tool("hidden", "running", { hideFromChannelProgress: true });
  tick(20000);
  await setImmediate();
  assert.deepEqual(card.operations, []);
  card.tool("offscreen", "running");
  card.tool("read", "running");
  await setImmediate();
  tick(2500);
  card.tool("offscreen", "completed");
  await setImmediate();
  assert.deepEqual(card.operations.map(o => o.method), ["POST"]);
  deferred.resolve();
  await setImmediate();
  tick(7499);
  await setImmediate();
  assert.equal(card.operations.length, 1);
  tick(1);
  await setImmediate();
  assert.equal(card.operations[1].text, "Working · 00:30\n\nRunning: Label read");
  // Terminal arrives after the timer callback, before its queued write.
  tick(10000);
  card.end("completed");
  await setImmediate();
  assert.deepEqual(card.operations.map(o => o.method), ["POST", "PATCH"]);
  // A late privacy retraction still clears the row, with a frozen clock.
  tick(20000);
  card.tool("read", "completed", { hideFromChannelProgress: true });
  await setImmediate();
  assert.equal(card.operations[2].text, "Working · 00:40\n\nSucceeded: Label offscreen");
  await card.close();
  tick(20000);
  await setImmediate();
  assert.deepEqual(card.operations.map(o => o.method), ["POST", "PATCH", "PATCH", "DELETE"]);
});

test("overlapping calls stay in start order when they finish out of order", async (t) => {
  const tick = mockClock(t);
  const card = fixture("plain", { toolRowLimit: 2 });
  card.start();
  card.tool("first", "running");
  await setImmediate();
  const expectRows = async (...rows: string[]) => {
    tick(1250);
    await setImmediate();
    assert.deepEqual(card.operations.at(-1)!.text!.split("\n").slice(2), rows);
  };
  card.tool("second", "running");
  await expectRows("Running: Label first", "Running: Label second");
  card.tool("first", "completed");
  await expectRows("Succeeded: Label first", "Running: Label second");
  card.tool("third", "running");
  await expectRows("Running: Label second", "Running: Label third");
  card.tool("third", "failed");
  await expectRows("Running: Label second", "Failed: Label third");
  card.tool("second", "completed");
  await expectRows("Succeeded: Label second", "Failed: Label third");
  await card.close();
});

test("row caps preserve start order for the newest calls; recap counts all distinct observed calls and groups matching outcomes", async (t) => {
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
        ["1", "2", "3", "4", "5", "6", "7", "8", "9", "9"].slice(-capped));
      await card.close({ id: "300" });
      assert.match(card.operations.at(-1)!.text!, /11 calls|Observed tool calls: 11/);
      assert.match(card.operations.at(-1)!.text!, /Label 9 ×2/);
      assert.doesNotMatch(card.operations.at(-1)!.text!, /Label 11/);
    }
  }
});

test("no card before prepared tool work; a queued, replaced, or aborted run cannot post a recap", async (t) => {
  const tick = mockClock(t);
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
    tick(20000);
    await setImmediate();
    await card.close({ id: "300" });
    assert.deepEqual(card.operations.map(e => e.method), stop === "abort" ? ["POST"] : ["POST", "DELETE"]);
    assert.equal(card.operations[0].text, "Working · 00:00\n\nRunning: Label read");
  }
});

test("settlement cannot create a card that had not entered transport", async () => {
  const card = fixture("plain", { summary: true });
  card.start();
  card.tool("read", "running");
  await card.close();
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
    const close = card.close({ id: "300" });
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
    if (fail === "create" || fail === "edit") {
      tick(20000);
      await setImmediate();
    }
    await card.close({ id: "300" });
    await card.close({ id: "300" });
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
    if (mode === "detailed") assert.equal(card.operations[1].text, "⏳ Working · 00:01\n\n📖 ⏳ Label read · Checking \\*\\*source\\*\\* page 2");
    else assert.equal(card.operations.length, 1);
    card.tool("read", "completed", { ...privateFields, progressText: "not a live update" });
    tick(1250);
    await setImmediate();
    assert.doesNotMatch(card.operations.at(-1)!.text!, /Checking /);
    await card.close({ id: "300" });
    assert.doesNotMatch(card.operations.at(-1)!.text!, /Checking |Elapsed |calls/);
    for (const { text } of card.operations) assert.doesNotMatch(text ?? "", /private |not a live update/);
  }
});

test("suppressed duplicates do not hide visible tool progress in either order", async () => {
  for (const suppressedFirst of [true, false]) {
    const card = fixture("icons", { summary: true });
    card.start();
    const duplicate = () => card.tool("read", "running", { itemId: "native-read", suppressChannelProgress: true });
    if (suppressedFirst) duplicate();
    card.tool("read", "running");
    if (!suppressedFirst) duplicate();
    await setImmediate();
    assert.match(card.operations[0]?.text ?? "", /📖 ⏳ Label read/);
    card.tool("read", "completed");
    await card.close({ id: "300" });
    assert.match(card.operations.at(-1)?.text ?? "", /1 call$/);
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
  card.tool("read", "running", { kind: "status", hideFromChannelProgress: true, suppressChannelProgress: true });
  card.tool("read", "running", { phase: "update", progressText: "Cannot resurrect" });
  await setImmediate();
  assert.equal(card.operations[1].text, "⏳ Working · 00:01");
  await card.close({ id: "300" });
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
  await card.close({ id: "300" });
  const live = card.operations[0].text!;
  const recap = card.operations.at(-1)!.text!;
  assert.equal(live.split("\n").length, 14);
  assert.match(recap, /100 calls/);
  assert.match(recap, /\n…$/);
  for (const text of [live, recap]) {
    assert.ok(text.length <= 1900);
    assert.ok(text.isWellFormed());
    assert.doesNotMatch(text, /\\…/);
  }
});

test("commentary is opt-in and uses only prepared public preamble text", async () => {
  for (const commentary of [undefined, false, true]) {
    const card = fixture("icons", { commentary });
    const item = card.options.onItemEvent;
    const note = { kind: "preamble" as const, itemId: "note", progressText: "Hello" };
    item(note);
    card.start();
    item({ kind: "reasoning", progressText: "private" });
    item({ ...note, progressText: undefined, title: "not a fallback" });
    item({ ...note, suppressChannelProgress: true });
    await setImmediate();
    assert.deepEqual(card.operations, []);
    assert.equal(item(note), false);
    await setImmediate();
    assert.equal(card.operations.length, commentary ? 1 : 0);
    if (commentary) {
      assert.match(card.operations[0].text!, /\n💬 Hello$/);
      assert.equal(card.options.shouldDeliverCommentaryPayloads?.(), false);
    } else assert.equal(card.options.commentaryProgressEnabled, undefined);
    await card.close();
  }
});

test("latest preamble replaces its predecessor without affecting rows, count, detail or recap", async t => {
  const tick = mockClock(t);
  for (const mode of ["plain", "icons", "detailed"] as const) {
    const card = fixture(mode, { commentary: true, toolRowLimit: 1, recap: true, summary: true });
    card.start();
    const item = card.options.onItemEvent;
    item({ kind: "preamble", itemId: "a", progressText: "Earlier" });
    await setImmediate();
    card.tool("read", "completed");
    card.tool("search", "running", { phase: "update", progressText: "Public detail" });
    item({ kind: "preamble", itemId: "b", progressText: "Next\n**step**" });
    item({ kind: "preamble", itemId: "a", hideFromChannelProgress: true });
    tick(1250);
    await setImmediate();
    const content = card.operations.at(-1)!.text!;
    assert.ok(content.includes((mode === "plain" ? "Progress: " : "💬 ") + "Next \\*\\*step\\*\\*\n\n"));
    assert.doesNotMatch(content, /Earlier|Label read/);
    assert.ok(content.endsWith("Label search" + (mode === "detailed" ? " · Public detail" : "")));
    card.end("completed");
    item({ kind: "preamble", progressText: "Late" });
    tick(1250);
    await setImmediate();
    assert.equal(card.operations.length, 2);
    await card.close({ id: "200" });
    const recap = card.operations.at(-1)!.text!;
    assert.match(recap, /2 calls|Observed tool calls: 2/);
    assert.doesNotMatch(recap, /Earlier|Next|Late|Public detail/);
  }
});

test("retracted preambles stay hidden and do not update a queued turn", async t => {
  const tick = mockClock(t);
  const card = fixture("icons", { commentary: true });
  card.start();
  const note = { kind: "preamble" as const, itemId: "n", progressText: "Temporary" };
  card.options.onItemEvent(note);
  await setImmediate();
  card.options.onItemEvent({ ...note, hideFromChannelProgress: true });
  card.options.onItemEvent(note);
  tick(1250);
  await setImmediate();
  assert.equal(card.operations[1].text, "⏳ Working · 00:01");
  card.options.onQueuedFollowupAdmitted();
  card.options.onItemEvent({ ...note, itemId: "other" });
  tick(1250);
  await setImmediate();
  assert.equal(card.operations.length, 2);
  await card.close();
});

test("long commentary fits with twelve detailed tool rows", async () => {
  const card = fixture("detailed", { commentary: true, toolRowLimit: 12 });
  card.start();
  card.options.onItemEvent({ kind: "preamble", progressText: "📍*".repeat(300) });
  for (let i = 0; i < 12; i++) {
    card.tool(i + "x".repeat(80), "running", { phase: "update", progressText: "z".repeat(100) });
  }
  await setImmediate();
  const content = card.operations[0].text!;
  assert.ok(content.length <= 1900);
  assert.match(content, /…\n\n/);
  assert.equal(content.split("\n").length, 15);
  await card.close();
});
