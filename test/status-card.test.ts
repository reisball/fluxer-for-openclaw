import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import nodeTest, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import semver from "semver";
import type { FluxerStreaming } from "../src/behavior.ts";
import { createStatusCard } from "../src/status-card.ts";
import { prepareMessageReactions } from "../src/message-reactions.ts";

let hasSdk = true;
try {
  import.meta.resolve("openclaw/plugin-sdk/channel-outbound");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
  hasSdk = false;
}
const sdk = hasSdk ? await import("openclaw/plugin-sdk/channel-outbound") : undefined;
const test = hasSdk ? nodeTest : nodeTest.skip;

function fixture(opts: {
  summary?: boolean; recap?: boolean; fail?: "create" | "edit" | "delete" | "recap";
  behavior?: Parameters<typeof createStatusCard>[0]["behavior"];
  deferCreate?: Promise<void>; deferEdit?: Promise<void>;
  waiting?: Parameters<typeof createStatusCard>[0]["waiting"];
} = {}) {
  let nextId = 99;
  const operations: { target: string; id: string; text?: string; method: string }[] = [];
  const controller = new AbortController();
  const errors: string[] = [];
  const card = createStatusCard({
    sdk: sdk!, signal: controller.signal, behavior: opts.behavior ?? { streaming: { mode: "progress", progress: { toolProgress: true } } },
    summary: opts.summary ?? false, recap: opts.recap ?? false,
    target: "22", replyTo: "10", waiting: opts.waiting,
    toolPresentation: name => ({ label: `Label ${name}`, icon: name === "read" ? "📖" : undefined }),
    onError: event => errors.push(event),
    transport: {
      signal: controller.signal,
      async send(target, text, replyTo, options) {
        assert.equal(options?.silent, true);
        const recap = /⏱️|Tool recap/.test(text);
        operations.push({ target, text, id: replyTo!, method: recap ? "RECAP" : "POST" });
        if (!recap) await opts.deferCreate;
        if (opts.fail === (recap ? "recap" : "create")) throw new Error("unconfirmed message");
        return String(nextId++);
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
  return Object.assign(card, { start, tool, end, operations, controller, errors });
}

function mockClock(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 100000 });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  return (ms: number) => {
    now += ms;
    t.mock.timers.tick(ms);
  };
}

test("no card before prepared tool work; a queued, replaced, or aborted run cannot post a recap", async (t) => {
  const tick = mockClock(t);
  for (const stop of ["queue", "different run", "abort"] as const) {
    const card = fixture({ summary: true, recap: true });
    card.tool("before", "running");
    card.start();
    card.tool("read", "running");
    await setImmediate();
    if (stop === "queue") {
      await card.options.onQueuedFollowupAdmitted();
      await card.options.onQueuedFollowupSettled();
    }
    if (stop === "different run") card.options.onPreparedAgentRunStart({ runId: "run-2", transcriptStart: null });
    if (stop === "abort") card.controller.abort();
    card.tool("after", "running");
    tick(20000);
    await setImmediate();
    await card.close({ id: "300" });
    assert.deepEqual(card.operations.map(e => e.method), stop === "abort" ? ["POST"] : ["POST", "DELETE"]);
    assert.match(card.operations[0].text!, /Read: running/);
  }
});

test("failure edits serialize with progress, keep only confirmed edits and reject late activity", async t => {
  const tick = mockClock(t);
  for (const fail of [undefined, "edit"] as const) {
    const edit = Promise.withResolvers<void>();
    const card = fixture({ deferEdit: edit.promise, fail });
    card.start();
    card.tool("read", "running");
    await setImmediate();
    if (!fail) {
      card.tool("read", "completed");
      tick(1250);
      await setImmediate();
    }
    card.end("failed");
    const closing = card.close(undefined, true);
    await setImmediate();
    assert.deepEqual(card.operations.map(e => e.method), ["POST", "PATCH"]);
    edit.resolve();
    await closing;
    card.tool("late", "running");
    await card.close();
    tick(60_000);
    await setImmediate();
    assert.deepEqual(card.operations.map(e => e.method), fail ? ["POST", "PATCH", "DELETE"] : ["POST", "PATCH", "PATCH"]);
    assert.equal(card.operations[fail ? 1 : 2].text, "❌ Run failed.");
    assert.deepEqual(card.errors, fail ? ["status_card_delivery_failed"] : []);
  }
});

test("hiding the last tool retracts its details and the card retires at completion", async t => {
  const sdkEntry = import.meta.resolve("openclaw/plugin-sdk/channel-outbound");
  const { version } = JSON.parse(await readFile(new URL("../../package.json", sdkEntry), "utf8"));
  const tick = mockClock(t);
  const card = fixture();
  card.start();
  card.tool("read", "running");
  await setImmediate();
  assert.match(card.operations[0].text!, /Read: running/);
  card.tool("read", "running", { hideFromChannelProgress: true });
  await setImmediate();
  tick(1500);
  await setImmediate();

  // openclaw/openclaw#236303 keeps the work status through a silent handoff.
  const keepWorking = semver.gte(version, "2027.1.1-beta.1");
  assert.deepEqual(card.operations.map(o => o.method), ["POST", keepWorking ? "PATCH" : "DELETE"]);
  if (keepWorking) assert.equal(card.operations[1].text, "Working");
  await card.close();
  assert.deepEqual(card.operations.filter(o => o.method === "DELETE").map(o => o.id), ["99"]);
  assert.deepEqual(card.errors, []);
});

test("a confirmed failure notice retries a stale card deletion without deleting the notice", async () => {
  const opts: Parameters<typeof fixture>[0] = { fail: "delete" };
  const card = fixture(opts);
  card.start();
  // Resolving the only approval requests deletion even on SDKs that keep hidden tool cards.
  card.options.onApprovalEvent({ phase: "requested", approvalId: "pending" });
  await setImmediate();
  card.options.onApprovalEvent({ phase: "resolved", approvalId: "pending" });
  await setImmediate();
  assert.deepEqual(card.errors, ["status_card_delete_failed"]);

  delete opts.fail;
  card.tool("write", "running");
  await setImmediate();
  card.end("failed");
  await card.close(undefined, true);
  assert.deepEqual(card.operations.map(o => [o.method, o.id]), [
    ["POST", "10"], ["DELETE", "99"], ["POST", "10"], ["PATCH", "100"], ["DELETE", "99"],
  ]);
  assert.equal(card.operations[3].text, "❌ Run failed.");
  assert.deepEqual(card.errors, ["status_card_delete_failed"]);
});

test("a saved continuation freezes one visible card even when the run never resumes", async t => {
  const tick = mockClock(t);
  const card = fixture({ summary: true, recap: true, behavior: {
    streaming: { mode: "progress", progress: { toolProgress: true } }, fluxer: { clock: true },
  } });
  card.start();
  card.tool("read", "running");
  await setImmediate();
  const notice = new AbortController();
  await Promise.all([card.restartSaved(notice.signal), card.restartSaved(notice.signal)]);
  notice.abort();
  card.tool("read", "completed");
  card.end("aborted");
  await card.options.onQueuedFollowupAdmitted();
  card.tool("later", "running");
  tick(60_000);
  await setImmediate();
  await card.close({ id: "300" });
  assert.deepEqual(card.operations.map(e => e.method), ["POST", "PATCH"]);
  assert.deepEqual(card.operations[1], { method: "PATCH", target: "22", id: "99", text: "💾 Continuation saved for restart." });
  assert.deepEqual(card.errors, []);
});

test("restart skips missing, cancelled, terminal and transferred cards", async () => {
  for (const state of ["missing", "cancelled", "terminal", "queued", "adopted"]) {
    const card = fixture();
    card.start();
    if (state !== "missing") card.tool("read", "running");
    await setImmediate();
    const notice = new AbortController();
    if (state === "cancelled") notice.abort();
    if (state === "terminal") card.end("completed");
    if (state === "queued") {
      await card.options.onQueuedFollowupAdmitted();
      card.tool("write", "running");
      await setImmediate();
    }
    if (state === "adopted") assert.equal(await card.adopt(() => true), true);
    await card.restartSaved(notice.signal);
    if (state === "missing") card.tool("late", "running");
    await setImmediate();
    await card.close();
    assert.deepEqual(card.operations.map(e => e.method), state === "missing" ? [] :
      state === "adopted" ? ["POST"] : state === "queued" ? ["POST", "DELETE", "POST", "DELETE"] : ["POST", "DELETE"], state);
  }
});

test("restart respects the shutdown deadline while waiting for an earlier edit", async t => {
  const tick = mockClock(t);
  const edit = Promise.withResolvers<void>();
  const card = fixture({ deferEdit: edit.promise });
  card.start();
  card.tool("read", "running");
  await setImmediate();
  card.tool("read", "completed");
  tick(1250);
  await setImmediate();
  const notice = new AbortController();
  const saved = card.restartSaved(notice.signal);
  await setImmediate();
  notice.abort();
  edit.resolve();
  await saved;
  await card.close();
  assert.deepEqual(card.operations.map(e => e.method), ["POST", "PATCH", "DELETE"]);
  assert.doesNotMatch(card.operations[1].text!, /Continuation/);
  assert.deepEqual(card.errors, []);
});

test("cleanup racing a restart edit preserves only a confirmed notice", async () => {
  for (const fail of [undefined, "edit"] as const) {
    const edit = Promise.withResolvers<void>();
    const card = fixture({ deferEdit: edit.promise, fail });
    card.start();
    card.tool("read", "running");
    await setImmediate();
    const saved = card.restartSaved(new AbortController().signal);
    await setImmediate();
    const closing = card.close();
    edit.resolve();
    await Promise.all([saved, closing]);
    assert.deepEqual(card.operations.map(e => e.method), fail ? ["POST", "PATCH", "DELETE"] : ["POST", "PATCH"]);
    assert.deepEqual(card.errors, fail ? ["status_card_delivery_failed"] : []);
  }
});

test("settlement cannot create a card that had not entered transport", async () => {
  const card = fixture({ summary: true });
  card.start();
  card.tool("read", "running");
  await card.close();
  assert.deepEqual(card.operations, []);
});

test("late create receipt and in-flight edit each serialize before exact deletion", async (t) => {
  const tick = mockClock(t);
  for (const mode of ["create", "edit"] as const) {
    const deferred = Promise.withResolvers<void>();
    const card = fixture({ summary: true,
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
    const card = fixture({ fail, summary: true });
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

function native(progress: FluxerStreaming["progress"] = {}) {
  return fixture({ behavior: { streaming: { mode: "progress", progress } }, summary: true, recap: true });
}

for (const mode of ["headline", "list"] as const) {
  test(`plan: false hides steps and explanations but keeps ${mode} activity`, async t => {
    const tick = mockClock(t);
    const card = fixture({ behavior: {
      streaming: { mode: "progress", progress: { toolProgress: true, commentary: true } },
      fluxer: { plan: false, status: { mode } },
    } });
    card.start();
    const { onPlanUpdate, onItemEvent } = card.options;
    assert.equal(onPlanUpdate({ steps: [], explanation: "Explanation only" }), false);
    await setImmediate();
    assert.deepEqual(card.operations, []);
    onItemEvent({ kind: "preamble", itemId: "note", phase: "end", progressText: "Checking" });
    card.tool("read", "running");
    await setImmediate();
    tick(1300);
    await setImmediate();
    const visible = card.operations.at(-1)?.text ?? "";
    assert.match(visible, /Checking/);
    assert.match(visible, /Read/);
    const count = card.operations.length;
    assert.equal(onPlanUpdate({ phase: "update", steps: [{ step: "Build", status: "in_progress" }],
      explanation: "Planning" }), false);
    tick(1300);
    await setImmediate();
    assert.equal(card.operations.length, count);
    card.tool("read", "completed");
    tick(1300);
    await setImmediate();
    for (const op of card.operations) assert.doesNotMatch(op.text ?? "", /Build|Planning|Explanation only/);
    await card.close();
  });
}

const threeSteps = [
  { step: "Inspect", status: "completed" },
  { step: "Verify", status: "in_progress" },
  { step: "Report", status: "pending" },
] as const;

function fiveGroups(card: ReturnType<typeof fixture>) {
  for (const name of ["read", "write", "edit", "web_search"]) card.tool(name, "completed");
  for (const id of ["a", "b", "c"]) card.tool(id, "completed", { name: "exec" });
}

for (const mode of ["headline", "list"] as const) {
  test("default activity rows survive changing checklists in " + mode + " mode", async t => {
    const tick = mockClock(t);
    const card = fixture({
      summary: true, behavior: {
        streaming: { mode: "progress", progress: { toolProgress: true, label: "Checking" } },
        fluxer: { status: { mode }, clock: true, toolStatusIcons: mode === "list" },
      },
    });
    const text = () => card.operations.at(-1)!.text!;
    const update = async (steps: Parameters<typeof card.options.onPlanUpdate>[0]["steps"]) => {
      tick(1300);
      card.options.onPlanUpdate({ steps, explanation: "Progress note" });
      await setImmediate();
    };
    card.start();
    fiveGroups(card);
    await setImmediate();
    // When all five rows are full without a plan, the native headline
    // drops the label and the clock precedes the first tool directly.
    const before = mode === "list" ? "00:00 · Checking\n\n" : "00:00 · ";
    assert.ok(text().startsWith(before), text());
    const tools = text().slice(before.length).split("\n");
    assert.equal(tools.length, 5);
    assert.match(tools[0], mode === "list" ? /Exec ×3/ : /Read/);
    assert.match(tools[4], mode === "list" ? /Read/ : /Exec ×3/);
    await update([...threeSteps]);
    assert.match(text(), /^00:01 · Checking\n\n(?:💬 )?Progress note\n\n/);
    assert.ok(text().endsWith(tools.join("\n") + "\n\n✅ Inspect\n🔄 Verify\n⬜ Report"), text());

    const long = [...threeSteps, ...["A", "B", "C", "D"].map(step => ({ step, status: "pending" as const }))];
    await update(long);
    assert.ok(text().includes(tools.join("\n") + "\n\n✅ 1/7 done\n🔄 Verify\n⬜ B\n⬜ C\n⬜ D"), text());
    // Changing only the row outside the old combined window must trigger an edit.
    await update(long.map(step => step.step === "B" ? { ...step, step: "Revised" } : step));
    assert.match(text(), /⬜ Revised/);
    await update([{ step: "Finished", status: "completed" }]);
    assert.ok(text().endsWith(tools.join("\n") + "\n\n✅ Finished"));
    await update([]);
    assert.ok(text().endsWith(tools.join("\n")), text());
    assert.equal(card.operations.filter(o => o.method === "POST").length, 1);
    assert.ok(card.operations.filter(o => o.method === "PATCH").every(o => o.id === "99"));
    card.end("completed");
    await card.close({ id: "300" });
    assert.match(card.operations.at(-1)!.text!, /7 calls/);
  });
}

for (const mode of ["headline", "list"] as const) {
  test("channel plan counts move to the checklist and track changing totals in " + mode, async t => {
    const tick = mockClock(t);
    const c = fixture({ behavior: {
      streaming: { mode: "progress", progress: { toolProgress: true, label: "Checking" } },
      fluxer: { clock: true, status: { mode, maxLines: 1 } },
    } });
    const text = () => c.operations.at(-1)!.text!;
    c.start();
    fiveGroups(c);
    c.options.onPlanUpdate({ source: "openclaw", phase: "update", steps: [...threeSteps], explanation: "1/3 complete" });
    await setImmediate();
    assert.match(text(), mode === "list" ? /^00:00 · Checking\n\n🛠️ Exec ×3/ : /^00:00 · Checking\n\n📖 Read/);
    const lastTool = mode === "list" ? "📖 Read" : "Exec ×3";
    assert.ok(text().endsWith(lastTool + "\n\n📋 Plan · 1/3\n✅ Inspect\n🔄 Verify\n⬜ Report"), text());
    assert.doesNotMatch(text(), /1\/3 complete/);
    tick(1300);
    c.options.onItemEvent({ kind: "preamble", itemId: "note", phase: "end", progressText: "2/4 files checked" });
    c.options.onPlanUpdate({ source: "openclaw", phase: "update", steps: [...threeSteps.slice(1)], explanation: "0/2 complete" });
    await setImmediate();
    assert.match(text(), /2\/4 files checked/);
    assert.ok(text().includes(lastTool + "\n\n📋 Plan · 0/2\n🔄 Verify"), text());
    assert.doesNotMatch(text(), /1\/3|0\/2 complete/);
    tick(1300);
    c.options.onPlanUpdate({ source: "openclaw", phase: "update", steps: [{ step: "Report", status: "completed" }], explanation: "1/1 complete" });
    await setImmediate();
    assert.match(text(), /📋 Plan · 1\/1\n✅ Report$/);
    tick(1300);
    c.options.onPlanUpdate({ source: "openclaw", phase: "update", steps: [] });
    await setImmediate();
    assert.match(text(), /2\/4 files checked/);
    assert.doesNotMatch(text(), /Plan|complete|Report/);
    assert.equal(c.operations.filter(o => o.method === "POST").length, 1);
    await c.close();
  });

  test("no matching structured counter leaves " + mode + " explanations alone", async t => {
    const tick = mockClock(t);
    const c = fixture({ behavior: {
      streaming: { mode: "progress", progress: { toolProgress: true } }, fluxer: { status: { mode } },
    } });
    c.start();
    c.tool("read", "running");
    for (const [explanation, steps, explanationFormat, source] of [
      ["1/3 complete", [], undefined, "openclaw"],
      ["1/3 complete — continuing", [...threeSteps], undefined, "openclaw"],
      ["2/3 complete", [...threeSteps], undefined, "openclaw"],
      ["1/3 complete", [...threeSteps], "plain", "openclaw"],
      ["1/3 complete", [...threeSteps], undefined, "codex-app-server"],
      ["1/3 complete", [...threeSteps], undefined, undefined],
    ] as const) {
      tick(1300);
      c.options.onPlanUpdate({ source, phase: "update", steps: [...steps], explanation, explanationFormat });
      await setImmediate();
      const text = c.operations.at(-1)!.text!;
      const expected = explanationFormat === "plain" ? "1\\/3 complete" : explanation;
      assert.ok(text.includes(expected), text);
      assert.doesNotMatch(text, /📋 Plan/);
    }
    await c.close();
  });
}

test("only plan markers change when the active step advances", async t => {
  const tick = mockClock(t);
  for (const maxLines of [undefined, 5]) {
    const c = native({ label: false, toolProgress: true, maxLines });
    c.start();
    c.tool("read", "completed");
    const steps = [
      { step: "▢ Keep this", status: "in_progress" },
      { step: "▸ Also keep this", status: "pending" },
    ] as const;
    c.options.onPlanUpdate({ steps: [...steps], explanation: "▸ A note" });
    await setImmediate();
    assert.match(c.operations.at(-1)!.text!, /▸ A note[\s\S]+🔄 ▢ Keep this\n⬜ ▸ Also keep this$/);
    tick(1300);
    c.options.onPlanUpdate({ steps: [
      { ...steps[0], status: "completed" }, { ...steps[1], status: "in_progress" },
    ] });
    await setImmediate();
    assert.match(c.operations.at(-1)!.text!, /✅ ▢ Keep this\n🔄 ▸ Also keep this$/);
    await c.close();
  }
});

test("short shared rows keep their plan markers when only the ellipsis fits after them", async () => {
  const c = native({ label: false, toolProgress: true, maxLines: 5, maxLineChars: 2 });
  c.start();
  c.tool("read", "completed");
  c.options.onPlanUpdate({ source: "openclaw", phase: "update", steps: [...threeSteps.slice(1)], explanation: "0/2 complete" });
  await setImmediate();
  assert.match(c.operations.at(-1)!.text!, /\n\n📋 Plan · 0\/2\n🔄…\n⬜…$/);
  await c.close();
});

test("a compacted checklist shows the count once, retaining the current step and approval", async () => {
  for (const maxLines of [undefined, 4, 10]) {
    const c = native({ label: false, toolProgress: true, ...(maxLines && { maxLines }) });
    c.start();
    c.tool("read", "completed");
    c.options.onApprovalEvent({ phase: "requested", approvalId: "a" });
    const steps = [...threeSteps, ...["A", "B", "C", "D"].map(step => ({ step, status: "pending" as const }))];
    c.options.onPlanUpdate({ source: "openclaw", phase: "update", steps, explanation: "1/7 complete" });
    await setImmediate();
    const text = c.operations.at(-1)!.text!;
    assert.equal(text.split("1/7").length, 2, text);
    assert.match(text, /Approval[\s\S]+📋 Plan · 1\/7\n[\s\S]*🔄 Verify/);
    assert.doesNotMatch(text, /1\/7 complete|1\/7 done/);
    await c.close();
  }
});

test("native progress_card projection replaces only its own note, even with unchanged steps", async t => {
  const { projectProgressCardChannelUpdate: project } = await import("openclaw/plugin-sdk/agent-harness-runtime");
  const tick = mockClock(t);
  const c = fixture({ behavior: {
    streaming: { mode: "progress", progress: { toolProgress: true } },
    fluxer: { status: { mode: "list" } },
  } });
  const update = async (input: object) => {
    const payload = project(input);
    assert.ok(payload);
    tick(1300);
    c.options.onPlanUpdate({ source: "openclaw", phase: "update", ...payload });
    await setImmediate();
    return c.operations.at(-1)!.text!;
  };
  c.start();
  c.tool("read", "completed");
  const note = await update({ markdown: "Checking files" });
  assert.match(note, /💬 Checking files/);
  const plan = await update({ markdown: "Not projected", plan: threeSteps });
  assert.match(plan, /Read\n\n📋 Plan · 1\/3\n✅ Inspect/);
  assert.doesNotMatch(plan, /Not projected|Checking files|complete|💬/);
  tick(1300);
  c.options.onPlanUpdate({ source: "codex-app-server", phase: "update", steps: [...threeSteps], explanation: "Reviewing" });
  await setImmediate();
  assert.match(c.operations.at(-1)!.text!, /💬 Reviewing/);
  assert.doesNotMatch(c.operations.at(-1)!.text!, /📋 Plan/);
  const again = await update({ plan: threeSteps });
  assert.equal(again, plan);
  await c.close();
});

test("the plan title never displaces a priority row or follows a queued turn", async t => {
  const tick = mockClock(t);
  const c = native({ label: false, maxLines: 1, toolProgress: true });
  c.start();
  c.options.onApprovalEvent({ phase: "requested", approvalId: "pending" });
  c.options.onPlanUpdate({ source: "openclaw", phase: "update", steps: [...threeSteps], explanation: "1/3 complete" });
  await setImmediate();
  assert.match(c.operations.at(-1)!.text!, /Approval[^\n]*\n\n📋 Plan · 1\/3$/);
  tick(1300);
  c.options.onApprovalEvent({ phase: "resolved", approvalId: "pending" });
  await setImmediate();
  assert.equal(c.operations.at(-1)!.text!, "📋 Plan · 1/3");
  await c.options.onQueuedFollowupAdmitted();
  c.tool("write", "running");
  await setImmediate();
  assert.match(c.operations.at(-1)!.text!, /Write/);
  assert.doesNotMatch(c.operations.at(-1)!.text!, /Plan|1\/3/);
  await c.close();
});

test("long steps preserve the count without rewriting unrelated commentary", async () => {
  const c = fixture({ behavior: {
    streaming: { mode: "progress", progress: { maxLineChars: 2000, toolProgress: true } },
    fluxer: { status: { mode: "list" } },
  } });
  c.start();
  c.tool("read", "completed");
  const steps = threeSteps.map(s => ({ ...s, step: s.step + "📚".repeat(900) }));
  c.options.onPlanUpdate({ source: "openclaw", phase: "update", steps, explanation: "1/3 complete" });
  await setImmediate();
  const text = c.operations.at(-1)!.text!;
  assert.ok(text.length <= 3900 && text.isWellFormed());
  assert.match(text, /📋 Plan · 1\/3\n✅ Inspect[\s\S]+🔄 Verify[\s\S]+⬜ Report/);
  assert.doesNotMatch(text, /complete|💬/);
  await c.close();
});

test("explicit maxLines still bounds the combined activity and checklist, including five", async () => {
  for (const [maxLines, groups] of [[5, 2], [8, 5]]) {
    const card = native({ maxLines, toolProgress: true });
    card.start();
    fiveGroups(card);
    card.options.onPlanUpdate({ steps: [...threeSteps] });
    await setImmediate();
    const rows = card.operations.at(-1)!.text!.split("\n");
    assert.equal(rows.filter(row => /Read|Write|Edit|Web Search|Exec/.test(row)).length, groups);
    assert.deepEqual(rows.slice(-3), ["✅ Inspect", "🔄 Verify", "⬜ Report"]);
    await card.close();
  }
});

test("plan growth preserves pending approvals, updated groups and retractions", async t => {
  const tick = mockClock(t);
  const c = native({ toolProgress: true, label: false });
  c.start();
  fiveGroups(c);
  c.options.onApprovalEvent({ phase: "requested", approvalId: "pending" });
  c.options.onPlanUpdate({ steps: [...threeSteps] });
  await setImmediate();
  const text = () => c.operations.at(-1)!.text!;
  assert.match(text(), /Write[\s\S]+Edit[\s\S]+Web Search[\s\S]+Exec ×3[\s\S]+Approval[\s\S]+🔄 Verify/);
  assert.doesNotMatch(text(), /Read/);
  tick(1300);
  c.options.onItemEvent({ kind: "tool", itemId: "tool:b", toolCallId: "b", hideFromChannelProgress: true });
  await setImmediate();
  assert.match(text(), /Exec ×2[\s\S]+Approval/);
  tick(1300);
  c.options.onApprovalEvent({ phase: "resolved", approvalId: "pending" });
  c.options.onPlanUpdate({ steps: [] });
  await setImmediate();
  assert.doesNotMatch(text(), /Approval|Verify|Exec ×3|Read/);
  assert.match(text(), /Exec ×2/);
  await c.close();
});

test("headlines and plans preserve streaming order for failed items and priority approvals", async t => {
  const tick = mockClock(t);
  const c = native({ toolProgress: true, label: false });
  c.start();
  c.tool("read", "failed");
  c.options.onApprovalEvent({ phase: "requested", approvalId: "pending" });
  c.tool("write", "completed");
  await setImmediate();
  const activity = c.operations.at(-1)!.text!;
  assert.match(activity, /Read: failed[\s\S]+Write[\s\S]+Approval/);
  for (const steps of [[], [...threeSteps], []]) {
    tick(1300);
    c.options.onPlanUpdate({ steps, explanation: "Check *this*", explanationFormat: "plain" });
    await setImmediate();
    const [heading, rows, plan] = c.operations.at(-1)!.text!.split("\n\n");
    assert.equal(heading, "Check \\*this\\*");
    assert.equal(rows, activity);
    assert.equal(plan, steps.length ? "✅ Inspect\n🔄 Verify\n⬜ Report" : undefined);
  }
  await c.close();
});

test("oversized independent sections keep the current step and approval within one Fluxer post", async () => {
  const c = fixture({ behavior: {
    streaming: { mode: "progress", progress: { toolProgress: true, maxLineChars: 2000, label: "Checking" } },
    fluxer: { clock: true, status: { mode: "list" } },
  } });
  c.start();
  c.setModel("fixture");
  for (let i = 0; i < 5; i++) c.tool("test" + i, "running", { phase: "update", progressText: "📚".repeat(900) });
  c.options.onApprovalEvent({ phase: "requested", approvalId: "pending" });
  c.options.onPlanUpdate({ explanation: "Old note", steps: threeSteps.map(s => ({ ...s, step: s.step + "📚".repeat(900) })) });
  await setImmediate();
  const text = c.operations[0].text!;
  assert.ok(text.length <= 3900 && text.isWellFormed());
  assert.match(text, /^Model: fixture\n00:00 · Checking/);
  assert.match(text, /Approval[\s\S]+🔄 Verify[\s\S]+⬜ Report/);
  assert.doesNotMatch(text, /Old note/);
  assert.equal(c.operations.length, 1);
  await c.close();
});

test("SDK checklists replace in place, keep the current step, and withdraw without consuming tool counts", async t => {
  const tick = mockClock(t);
  const card = native({ toolProgress: true, maxLines: 4, label: "Checking" });
  const plan = card.options.onPlanUpdate;
  const steps = Array.from({ length: 10 }, (_, i) => ({
    step: "Step " + i, status: i < 6 ? "completed" as const : i === 6 ? "in_progress" as const : "pending" as const,
  }));
  plan({ phase: "update", steps });
  card.start();
  await setImmediate();
  assert.equal(card.operations.length, 0);
  card.tool("read", "running");
  assert.equal(plan({ phase: "update", steps }), false);
  await setImmediate();
  assert.match(card.operations[0].text!, /Read[\s\S]+6\/10 done[\s\S]+🔄 Step 6/);
  tick(1250);
  plan({ phase: "update", steps: [{ step: "Revised", status: "completed" }] });
  await setImmediate();
  assert.match(card.operations[1].text!, /✅ Revised/);
  assert.doesNotMatch(card.operations[1].text!, /Step 6/);
  tick(1250);
  plan({ phase: "update", steps: [] });
  await setImmediate();
  assert.doesNotMatch(card.operations[2].text!, /Revised/);
  assert.match(card.operations[2].text!, /Read/);
  card.end("completed");
  plan({ steps });
  await card.close({ id: "300" });
  assert.deepEqual(card.operations.map(o => o.method), ["POST", "PATCH", "PATCH", "DELETE", "RECAP"]);
  assert.match(card.operations[4].text!, /1 call\b/);
  assert.doesNotMatch(card.operations[4].text!, /Revised|Step/);
});

test("only a native draft's confirmed receipt may transfer to a waiting parent", async t => {
  const tick = mockClock(t);
  const card = native({ toolProgress: true });
  card.start();
  assert.equal(await card.adopt(() => assert.fail("no receipt")), false);
  card.tool("read", "running");
  await setImmediate();
  card.end("completed");
  let owner!: Parameters<Parameters<typeof card.adopt>[0]>[0];
  assert.equal(await card.adopt(draft => { owner = draft; return true; }), true);
  await card.close({ id: "300" });
  assert.deepEqual(card.operations.map(o => o.method), ["POST"]);
  tick(1250);
  owner.push({ kind: "subagent", itemId: "worker", title: "Research", phase: "start", status: "running" });
  await setImmediate();
  assert.match(card.operations[1].text!, /Research/);
  assert.equal(card.operations[1].id, "99");
  owner.retire();
  owner.retire();
  owner.push({ kind: "tool", name: "late", phase: "start" });
  tick(5000);
  await setImmediate();
  assert.deepEqual(card.operations.map(o => o.method), ["POST", "PATCH", "DELETE"]);
});

test("a declined handoff preserves normal cleanup and summary", async () => {
  const card = native({ toolProgress: true });
  card.start();
  card.tool("read", "running");
  await setImmediate();
  assert.equal(await card.adopt(() => false), false);
  await card.close({ id: "300" });
  assert.deepEqual(card.operations.map(o => o.method), ["POST", "DELETE", "RECAP"]);
});

test("the SDK respects command settings and resolves individual approvals", async t => {
  const tick = mockClock(t);
  for (const commandText of ["status", "raw"] as const) {
    const card = native({ toolProgress: true, commandText });
    card.start();
    card.tool("exec", "running", { commandBearing: true, meta: "echo hello", title: "exec echo hello" });
    const approval = card.options.onApprovalEvent;
    for (const id of ["one", "two"]) approval({ phase: "requested", approvalId: id, command: "allow-" + id });
    await setImmediate();
    const text = card.operations[0].text!;
    assert.equal(text.includes("echo hello"), commandText === "raw");
    assert.equal(text.includes("allow-one"), commandText === "raw");
    assert.equal(text.match(/Approval:/g)?.length, 2);
    tick(1250);
    approval({ phase: "resolved", status: "approved", approvalId: "one" });
    await setImmediate();
    assert.equal(card.operations[1].text!.match(/Approval:/g)?.length, 1);
    tick(1250);
    approval({ phase: "resolved", status: "denied", approvalId: "two" });
    await setImmediate();
    assert.doesNotMatch(card.operations[2].text!, /Approval:/);
    await card.close();
  }
});

test("compact progress keeps only the current tool and resets the model between turns", async t => {
  const tick = mockClock(t);
  const card = native();
  card.setModel("host/selected");
  card.start();
  card.tool("read", "running");
  card.tool("web_search", "running");
  await setImmediate();
  tick(2500);
  await setImmediate();
  assert.match(card.operations[0].text!, /Model: selected/);
  assert.match(card.operations[0].text!, /Web Search/i);
  assert.doesNotMatch(card.operations[0].text!, /Read/);
  await card.options.onQueuedFollowupAdmitted();
  card.tool("read", "running");
  await setImmediate();
  tick(2500);
  await setImmediate();
  assert.equal(card.operations.at(-1)?.method, "POST");
  assert.match(card.operations.at(-1)!.text!, /Read/);
  assert.doesNotMatch(card.operations.at(-1)!.text!, /Model:|Web Search/);
  await card.options.onQueuedFollowupSettled();
  await card.close();
});

test("status reactions forward tool starts and compaction to the native draft", async t => {
  const tick = mockClock(t);
  const card = native({ toolProgress: true });
  const start = await prepareMessageReactions({
    agentId: "test", cfg: {}, behavior: { statusReactions: { enabled: true } }, mentioned: true,
    message: { scope: "community", channelId: "22", id: "10" } as Parameters<typeof prepareMessageReactions>[0]["message"],
    transport: { async setOwnReaction() {} } as Parameters<typeof prepareMessageReactions>[0]["transport"],
    onError: () => assert.fail("unexpected reaction error"),
  });
  const reactions = start!(card.options)!;
  const o = reactions.options;
  o.onPreparedAgentRunStart({ runId: "one", transcriptStart: null });
  o.onToolStart({ phase: "start", toolCallId: "one", name: "write", args: { path: "demo", content: "line" } });
  o.onItemEvent({ kind: "tool", name: "write", phase: "end", toolCallId: "one", status: "completed" });
  o.onCompactionStart();
  await setImmediate();
  assert.match(card.operations[0].text!, /1 files? \+1/);
  assert.match(card.operations[0].text!, /Compacting context/);
  tick(1250);
  o.onCompactionEnd();
  await setImmediate();
  assert.doesNotMatch(card.operations.at(-1)!.text!, /Compacting context/);
  o.onAgentRunTerminalOutcome("completed");
  reactions.finish("delivered");
  await card.close();
});

test("native stats include only successful file mutations and compaction clears on end", async t => {
  const tick = mockClock(t);
  const card = native({ toolProgress: true });
  const o = card.options;
  card.start();
  for (const status of ["completed", "failed"]) {
    o.onToolStart({ phase: "start", toolCallId: status, name: "write", args: { path: status, content: "line" } });
    card.tool(status, status, { name: "write" });
  }
  o.onCompactionStart();
  o.onCompactionStart();
  await setImmediate();
  assert.match(card.operations[0].text!, /1 files? \+1/);
  assert.equal(card.operations[0].text!.match(/Compacting context/g)?.length, 1);
  tick(1250);
  o.onCompactionEnd();
  o.onCompactionEnd();
  await setImmediate();
  assert.doesNotMatch(card.operations.at(-1)!.text!, /Compacting context/);
  await card.close();
});

test("narration is opt-in, respects fresh preambles, withdrawal and turn boundaries", async t => {
  const tick = mockClock(t);
  const off = native();
  assert.equal(off.options.onNarrationUpdate, undefined);
  await off.close();
  const card = native({ commentary: false, narration: true, toolProgress: true });
  const o = card.options;
  assert.equal(o.narrationHideCommandText, true);
  const life: string[] = [];
  o.onProgressNarratorLifecycle!({ beginTurn: () => life.push("start"), stopTurn: () => life.push("stop") });
  card.start();
  o.onItemEvent({ kind: "preamble", itemId: "intro", phase: "end", progressText: "Assistant" });
  card.tool("read", "running");
  o.onNarrationUpdate!({ text: "Narrator" });
  await setImmediate();
  assert.match(card.operations[0].text!, /Assistant/);
  assert.doesNotMatch(card.operations[0].text!, /Narrator/);
  tick(21000);
  await setImmediate();
  assert.match(card.operations.at(-1)!.text!, /Narrator/);
  tick(1250);
  o.onNarrationUpdate!({ text: "" });
  await setImmediate();
  assert.match(card.operations.at(-1)!.text!, /Assistant/);
  await o.onQueuedFollowupAdmitted();
  card.tool("search", "running");
  await setImmediate();
  assert.doesNotMatch(card.operations.at(-1)!.text!, /Assistant|Narrator|Read/);
  assert.equal(card.operations.at(-1)!.id, undefined);
  await o.onQueuedFollowupSettled();
  assert.deepEqual(life, ["stop", "start", "stop"]);
  await card.close({ id: "300" });
  assert.deepEqual(card.operations.map(o => o.method), ["POST", "PATCH", "PATCH", "DELETE", "POST", "DELETE"]);
});

test("partial uses its own command policy, defaulting to status even with raw progress", async () => {
  for (const commandText of [undefined, "status", "raw"] as const) {
    const card = fixture({ behavior: { streaming: {
      mode: "partial", preview: { commandText }, progress: { commandText: commandText === "raw" ? "status" : "raw" },
    } } });
    card.start();
    card.tool("exec", "running", { commandBearing: true, meta: "echo hello", title: "exec echo hello" });
    await setImmediate();
    assert.equal(card.operations[0].text!.includes("echo hello"), commandText === "raw");
    await card.close();
  }
});

test("hidden and duplicate items never inflate summaries or restore retired rows", async t => {
  const tick = mockClock(t);
  const card = native({ toolProgress: true });
  card.start();
  card.tool("read", "running");
  card.tool("read", "running", { suppressChannelProgress: true });
  card.tool("write", "running");
  card.tool("write", "running");
  await setImmediate();
  assert.match(card.operations[0].text!, /Read/);
  tick(1250);
  card.tool("read", "running", { hideFromChannelProgress: true });
  card.tool("read", "running");
  await setImmediate();
  assert.doesNotMatch(card.operations.at(-1)!.text!, /Read/);
  await card.close({ id: "300" });
  assert.match(card.operations.at(-1)!.text!, /1 call\b/);
  assert.doesNotMatch(card.operations.at(-1)!.text!, /read/);
});

test("oversized SDK drafts fit Fluxer while the recap counts off-screen tools", async () => {
  const card = native({ toolProgress: true, maxLines: 12, maxLineChars: 500 });
  card.start();
  for (let i = 0; i < 100; i++) card.tool("t" + i, "running", {
    phase: "update", title: "Tool " + i, progressText: "Extra 📚".repeat(90),
  });
  await setImmediate();
  assert.ok(card.operations[0].text!.length <= 3900);
  assert.ok(card.operations[0].text!.isWellFormed());
  await card.close({ id: "300" });
  assert.match(card.operations.at(-1)!.text!, /100 calls/);
  assert.ok(card.operations.at(-1)!.text!.length <= 1900);
});

test("the native clock decorates the SDK heading and edits only a live receipt", async t => {
  const tick = mockClock(t);
  const card = fixture({ behavior: { fluxer: { clock: true },
    streaming: { mode: "progress", progress: { label: "🌌 Nova arbeitet", toolProgress: true } } } });
  card.start();
  card.setModel("host/example");
  tick(12000);
  await setImmediate();
  assert.deepEqual(card.operations, []);
  card.tool("read", "running");
  await setImmediate();
  assert.match(card.operations[0].text!, /^Model: example\n00:12 · 🌌 Nova arbeitet\n\n📖 Read/);
  tick(9999);
  await setImmediate();
  assert.equal(card.operations.length, 1);
  tick(1);
  await setImmediate();
  assert.equal(card.operations[1].id, "99");
  assert.equal(card.operations[1].text, card.operations[0].text!.replace("00:12", "00:22"));
  tick(10000);
  card.end("completed");
  await setImmediate();
  tick(20000);
  await card.close();
  assert.deepEqual(card.operations.map(o => o.method), ["POST", "PATCH", "DELETE"]);
});

test("elapsed time precedes the assistant headline without changing the tool rows", async t => {
  const tick = mockClock(t);
  const card = fixture({ behavior: { fluxer: { clock: true }, streaming: {
    mode: "progress", progress: { toolProgress: true, commentary: false },
  } } });
  card.start();
  tick(4000);
  card.options.onItemEvent({ kind: "preamble", itemId: "intro", phase: "end", progressText: "Ich prüfe die Konfiguration." });
  card.tool("read", "running");
  await setImmediate();
  assert.match(card.operations[0].text!, /^⏳ 00:04 · Ich prüfe die Konfiguration\.\n\n📖 Read/);
  await card.close();
});

test("native clocks default off; labels and icons stay independent", async t => {
  const tick = mockClock(t);
  for (const [create, expected, enabled] of [
    [() => fixture({ behavior: { fluxer: { clock: true }, streaming: { mode: "progress", progress: { toolProgress: true } } } }), /^⏳ 00:00 · Working\n\n📖 Read/, true],
    [() => fixture({ behavior: { fluxer: { clock: false }, streaming: { mode: "progress", progress: { toolProgress: true } } } }), /^Working\n\n📖 Read/, false],
    [() => native({ label: "Prüfe", toolProgress: true }), /^Prüfe\n\n📖 Read/, false],
    [() => fixture({ behavior: { fluxer: { clock: true }, streaming: {
      mode: "progress", progress: { label: false, toolProgress: true } } } }), /^⏳ 00:00\n\n📖 Read/, true],
  ] as const) {
    const card = create();
    card.start();
    card.tool("read", "running");
    await setImmediate();
    assert.match(card.operations[0].text!, expected);
    tick(10000);
    await setImmediate();
    assert.equal(card.operations.length, enabled ? 2 : 1);
    card.controller.abort();
    tick(10000);
    await setImmediate();
    assert.equal(card.operations.length, enabled ? 2 : 1);
    await card.close();
  }
});

test("a retained clock continues from dispatch; a queued turn starts over", async t => {
  const tick = mockClock(t);
  for (const transfer of [true, false]) {
    const card = fixture({ behavior: { fluxer: { clock: true }, streaming: { mode: "progress", progress: { toolProgress: true } } } });
    card.start();
    card.tool("read", "running");
    await setImmediate();
    tick(7000);
    card.end("completed");
    if (transfer) {
      let owner!: Parameters<Parameters<typeof card.adopt>[0]>[0];
      assert.equal(await card.adopt(d => { owner = d; return true; }), true);
      await card.close();
      tick(10000);
      await setImmediate();
      assert.match(card.operations[1].text!, /00:17/);
      owner.retire();
    } else {
      await card.options.onQueuedFollowupAdmitted();
      card.tool("exec", "running");
      await setImmediate();
      assert.match(card.operations.at(-1)!.text!, /00:00/);
      await card.options.onQueuedFollowupSettled();
      await card.close();
    }
    tick(20000);
    await setImmediate();
    assert.deepEqual(card.operations.map(o => o.method), transfer ? ["POST", "PATCH", "DELETE"]
      : ["POST", "DELETE", "POST", "DELETE"]);
  }
});

test("partial streams answer snapshots into the activity receipt, never reverting to the clock or tools", async t => {
  const tick = mockClock(t);
  const card = fixture({ behavior: { streaming: { mode: "partial" }, fluxer: { clock: true } } });
  card.start();
  card.tool("read", "running");
  await setImmediate();
  assert.match(card.operations[0].text!, /Read/);
  tick(1500);
  await card.options.onPartialReply!({ text: "First" });
  await setImmediate();
  assert.equal(card.operations[1].text, "First");
  await card.options.onPartialReply!({ text: "First draft" });
  tick(1500);
  await setImmediate();
  card.tool("read", "completed");
  tick(15000);
  await setImmediate();
  assert.equal(card.operations[2].text, "First draft");
  card.end("completed");
  assert.equal(await card.finalize("Final", "10"), "99");
  await card.close();
  assert.deepEqual(card.operations.map(o => o.method), ["POST", "PATCH", "PATCH", "PATCH"]);
  assert.ok(card.operations.slice(1).every(o => o.id === "99"));
  assert.equal(card.operations.at(-1)?.text, "Final");
});

test("partial text-only previews ignore progress and silent or reasoning payloads; abort removes the draft", async () => {
  const card = fixture({ behavior: { streaming: { mode: "partial", preview: { toolProgress: false } } } });
  card.start();
  card.tool("read", "running");
  card.options.onCompactionStart();
  for (const text of ["NO_", "NO_REPLY", "Reasoning:\nsecret"]) await card.options.onPartialReply!({ text });
  await setImmediate();
  assert.deepEqual(card.operations, []);
  await card.options.onPartialReply!({ text: "Visible" });
  await setImmediate();
  assert.equal(card.operations[0].text, "Visible");
  card.end("aborted");
  await card.close();
  assert.deepEqual(card.operations.map(o => o.method), ["POST", "DELETE"]);
});

test("partial finalization waits for the in-flight preview and discards pending snapshots", async () => {
  const receipt = Promise.withResolvers<void>();
  const card = fixture({ behavior: { streaming: { mode: "partial" } }, deferCreate: receipt.promise });
  card.start();
  await card.options.onPartialReply!({ text: "Draft" });
  await setImmediate();
  await card.options.onPartialReply!({ text: "Pending" });
  card.end("completed");
  const final = card.finalize("Final", "10");
  await setImmediate();
  assert.deepEqual(card.operations.map(o => o.text), ["Draft"]);
  receipt.resolve();
  assert.equal(await final, "99");
  await card.close();
  assert.deepEqual(card.operations.map(o => o.text), ["Draft", "Final"]);
});

test("partial previews never acknowledge a durable reply even when the first chunk stops changing", async () => {
  const card = fixture({ behavior: { streaming: { mode: "partial" } } });
  card.start();
  const text = "x".repeat(4000);
  await card.options.onPartialReply!({ text });
  await setImmediate();
  const delivered = await card.options.onPartialReply!({ text: text + "tail" });
  card.end("failed");
  await card.close();
  assert.deepEqual(card.operations.map(o => o.method), ["POST", "DELETE"]);
  assert.equal(delivered, false);
});

test("block previews keep the first receipt and original paragraphs; incomplete text waits for final", async t => {
  const tick = mockClock(t);
  const card = fixture({ behavior: { streaming: { mode: "block", preview: {
    toolProgress: false, chunk: { minChars: 4, maxChars: 18, breakPreference: "paragraph" },
  } } } });
  card.start();
  card.tool("read", "running");
  const reply = (text: string) => card.options.onPartialReply!({ text });
  await reply("abc");
  await setImmediate();
  assert.deepEqual(card.operations, []);
  await reply("First paragraph\n\nunfinished");
  await setImmediate();
  assert.equal(card.operations[0].text, "First paragraph");
  tick(1250);
  await reply("First paragraph\n\nNext paragraph\n\nunfinished");
  await setImmediate();
  assert.equal(card.operations.at(-1)?.text, "First paragraph\n\nNext paragraph");
  const final = "Corrected answer";
  assert.equal(await card.finalize(final, "10"), "99");
  await card.close();
  assert.equal(card.operations.at(-1)?.text, final);
  assert.deepEqual(card.operations.map(o => o.method), ["POST", "PATCH", "PATCH"]);
});

test("visible work counts creation without URL once, excludes metadata and resets for follow-ups", async t => {
  const tick = mockClock(t);
  const card = fixture({ behavior: { streaming: { mode: "progress", progress: { toolProgress: true } }, fluxer: { delegated: true } } });
  const report = card.options.onVisibleWorkSessions!;
  const child = { sessionKey: "private-key", label: "private-label", url: "https://private.example" };
  await report([child]);
  card.start();
  card.tool("read", "running");
  await report([], { createdSessionKey: child.sessionKey });
  await report([child]);
  await setImmediate();
  assert.match(card.operations[0].text!, /Read: running/);
  assert.match(card.operations[0].text!, /👥 1 subtask started/);
  tick(1250);
  await report([child], { createdSessionKey: "second" });
  await setImmediate();
  assert.match(card.operations.at(-1)!.text!, /👥 2 subtasks started/);
  await card.options.onQueuedFollowupAdmitted();
  await report([], { createdSessionKey: "third" });
  await setImmediate();
  assert.equal(card.operations.at(-1)!.text, "👥 1 subtask started");
  await card.options.onQueuedFollowupSettled();
  await card.close();
  assert.equal(card.operations.at(-1)?.method, "DELETE");
  assert.doesNotMatch(JSON.stringify(card.operations), /private|second|third/);
  for (const behavior of [{ streaming: { mode: "progress" } }, {
    streaming: { mode: "partial", preview: { toolProgress: false } }, fluxer: { delegated: true },
  }] as const) {
    const off = fixture({ behavior });
    assert.equal(off.options.onVisibleWorkSessions, undefined);
    await off.close();
  }
});

test("minimal uses only the latest public preamble, without model, clock, plan or tool details", async t => {
  const tick = mockClock(t);
  const card = fixture({ behavior: { streaming: { mode: "progress", progress: {
    label: "Custom", toolProgress: true, narration: true,
  } }, fluxer: { minimal: true, plan: true, clock: true, model: true, delegated: true } } });
  card.start();
  card.setModel("test");
  const o = card.options;
  assert.equal(o.onVisibleWorkSessions, undefined);
  assert.equal(o.onNarrationUpdate, undefined);
  card.tool("read", "running");
  o.onCompactionStart();
  o.onPlanUpdate({ steps: [{ step: "Plan", status: "pending" }] });
  o.onItemEvent({ kind: "preamble", itemId: "hidden", phase: "end", progressText: "secret", hideFromChannelProgress: true });
  await setImmediate();
  assert.deepEqual(card.operations, []);
  for (const text of ["Checking", "Done"]) {
    o.onItemEvent({ kind: "preamble", itemId: text, phase: "end", progressText: text });
    await setImmediate();
    assert.equal(card.operations.at(-1)?.text, "💬 " + text);
    tick(1250);
  }
  await card.close();
  assert.deepEqual(card.operations.map(o => o.method), ["POST", "PATCH", "DELETE"]);
});

test("list pins one note and merges earlier notes with grouped activity in reverse event order", async t => {
  const tick = mockClock(t);
  const c = fixture({ behavior: {
    streaming: { mode: "progress", progress: { toolProgress: true } },
    fluxer: { status: { mode: "list" }, toolStatusIcons: true },
  } });
  c.start();
  const note = (itemId: string, progressText: string, hideFromChannelProgress = false) =>
    c.options.onItemEvent({ kind: "preamble", itemId, progressText, phase: "end", hideFromChannelProgress });
  note("first", "Inspect");
  c.tool("read", "running");
  note("second", "Testing");
  c.tool("a", "completed", { name: "exec" });
  c.tool("b", "completed", { name: "exec" });
  note("third", "Report");
  await setImmediate();
  assert.equal(c.operations.at(-1)?.text,
    "Working\n\n💬 Report\n\n🛠️ ✅ Exec ×2\n💬 ✅ Testing\n📖 ⏳ Read\n💬 ✅ Inspect");
  tick(1500);
  c.tool("read", "failed");
  note("third", "", true);
  await setImmediate();
  assert.equal(c.operations.at(-1)?.text, "Working\n\n💬 Testing\n\n📖 ❌ Read\n🛠️ ✅ Exec ×2\n💬 ✅ Inspect");
  await c.close();
});

for (const maxLines of [undefined, 1, 7]) {
  test("list shares history slots below the current note: " + (maxLines ?? "default"), async t => {
    const tick = mockClock(t);
    const card = fixture({ behavior: {
      streaming: { mode: "progress", progress: { toolProgress: true, ...(maxLines && { maxLines }) } },
      fluxer: { status: { mode: "list" }, toolStatusIcons: true },
    } });
    card.start();
    const note = (itemId: string) => card.options.onItemEvent({
      kind: "preamble", itemId, progressText: itemId, phase: "end",
    });
    const text = () => card.operations.at(-1)!.text!;
    note("First");
    card.tool("read", "completed");
    card.tool("write", "completed");
    note("Second");
    card.tool("edit", "failed");
    card.tool("web_search", "completed");
    for (const id of ["a", "b", "c"]) card.tool(id, "completed", { name: "exec" });
    note("Current");
    await setImmediate();
    const history = ["🛠️ ✅ Exec ×3", "🔎 ✅ Web Search", "📝 ❌ Edit", "💬 ✅ Second", "✍️ ✅ Write", "📖 ✅ Read", "💬 ✅ First"];
    assert.equal(text(), "Working\n\n💬 Current\n\n" + history.slice(0, maxLines ?? 5).join("\n"));
    tick(1500);
    note("Next");
    await setImmediate();
    assert.equal(text(), "Working\n\n💬 Next\n\n" + ["💬 ✅ Current", ...history].slice(0, maxLines ?? 5).join("\n"));
    await card.close();
  });
}

test("list uses all five default history slots without a current note", async t => {
  mockClock(t);
  const card = fixture({ behavior: {
    streaming: { mode: "progress", progress: { toolProgress: true } },
    fluxer: { status: { mode: "list" } },
  } });
  card.start();
  fiveGroups(card);
  await setImmediate();
  assert.match(card.operations.at(-1)!.text!, /^Working\n\n.*Exec ×3\n.*Web Search\n.*Edit\n.*Write\n.*Read$/);
  await card.close();
});

test("list can fill history with notes; explicit note limits only narrow the selection", async t => {
  mockClock(t);
  for (const maxLines of [undefined, 1, 3, 10]) {
    const card = fixture({ behavior: {
      streaming: { mode: "progress" }, fluxer: { status: { mode: "list", maxLines } },
    } });
    card.start();
    for (let i = 1; i <= 8; i++) {
      card.options.onItemEvent({ kind: "preamble", itemId: String(i), phase: "end", progressText: "Note " + i });
    }
    await setImmediate();
    const earlier = [7, 6, 5, 4, 3].slice(0, (maxLines ?? 6) - 1).map(n => "💬 ✅ Note " + n);
    assert.equal(card.operations.at(-1)?.text, ["Working", "💬 Note 8", earlier.join("\n")].filter(Boolean).join("\n\n"));
    await card.close();
  }
});

test("list preserves SDK approval priority and a shared checklist under history pressure", async t => {
  mockClock(t);
  const card = fixture({ behavior: {
    streaming: { mode: "progress", progress: { toolProgress: true, maxLines: 5 } },
    fluxer: { status: { mode: "list" } },
  } });
  card.start();
  card.options.onApprovalEvent({ phase: "requested", approvalId: "pending" });
  card.tool("read", "running");
  card.options.onPlanUpdate({ steps: [...threeSteps] });
  for (const itemId of ["First", "Second", "Current"]) {
    card.options.onItemEvent({ kind: "preamble", itemId, progressText: itemId, phase: "end" });
  }
  await setImmediate();
  assert.match(card.operations.at(-1)!.text!,
    /^Working\n\n💬 Current\n\n💬 ✅ Second\n.*Approval.*\n\n✅ Inspect\n🔄 Verify\n⬜ Report$/);
  await card.close();
});

for (const layout of ["native", "shared plan", "independent plan"]) {
  test("list keeps model waits separate from mixed history: " + layout, async t => {
    const tick = mockClock(t);
    const c = fixture({ behavior: {
      streaming: { mode: "progress", progress: { toolProgress: true, maxLines: layout === "shared plan" ? 5 : undefined } },
      fluxer: { status: { mode: "list" }, toolStatusIcons: true },
    } });
    c.start();
    if (layout !== "native") c.options.onPlanUpdate({ steps: [{ step: "Build", status: "in_progress" }] });
    c.tool("read", "running");
    c.options.onItemEvent({ kind: "preamble", itemId: "a", progressText: "Earlier", phase: "end" });
    c.tool("exec", "completed");
    c.options.onItemEvent({ kind: "preamble", itemId: "b", progressText: "Now", phase: "end" });
    c.options.onItemEvent({ kind: "model-wait", phase: "start", progressText: "Waiting" });
    await setImmediate();
    const history = "🛠️ ✅ Exec\n💬 ✅ Earlier\n📖 ⏳ Read" + (layout === "native" ? "" : "\n\n🔄 Build");
    assert.equal(c.operations.at(-1)?.text, "Working\n\n💬 Now\n\nWaiting\n\n" + history);
    tick(1500);
    c.options.onItemEvent({ kind: "model-wait", phase: "end" });
    await setImmediate();
    assert.equal(c.operations.at(-1)?.text, "Working\n\n💬 Now\n\n" + history);
    await c.close();
  });
}

test("list keeps separate positions for repeated commands without row IDs", async t => {
  mockClock(t);
  const c = fixture({ behavior: {
    streaming: { mode: "progress", progress: { toolProgress: true, maxLines: 5 } },
    fluxer: { status: { mode: "list" } },
  } });
  c.start();
  const command = (toolCallId: string) => c.options.onItemEvent({
    kind: "command", toolCallId, phase: "end", status: "completed",
  });
  command("c1");
  c.options.onItemEvent({ kind: "preamble", itemId: "a", progressText: "First", phase: "end" });
  c.tool("read", "running");
  c.options.onItemEvent({ kind: "preamble", itemId: "b", progressText: "Now", phase: "end" });
  command("c2");
  await setImmediate();
  assert.equal(c.operations.at(-1)?.text, "Working\n\n💬 Now\n\n🛠️ Exec\n📖 Read: running\n💬 ✅ First\n🛠️ Exec");
  await c.close();
});

for (const maxLines of [undefined, 5]) {
  test("list ignores whitespace-only model waits with maxLines " + maxLines, async t => {
    mockClock(t);
    const c = fixture({ behavior: {
      streaming: { mode: "progress", progress: { toolProgress: true, maxLines } },
      fluxer: { status: { mode: "list" }, toolStatusIcons: true },
    } });
    c.start();
    c.tool("read", "running");
    c.options.onItemEvent({ kind: "preamble", itemId: "a", progressText: "First", phase: "end" });
    c.tool("exec", "completed");
    c.options.onItemEvent({ kind: "model-wait", phase: "start", progressText: "   " });
    c.options.onItemEvent({ kind: "preamble", itemId: "b", progressText: "Now", phase: "end" });
    await setImmediate();
    assert.equal(c.operations.at(-1)?.text, "Working\n\n💬 Now\n\n🛠️ ✅ Exec\n💬 ✅ First\n📖 ⏳ Read");
    await c.close();
  });
}

test("list advances a detailed tool when only its status changes", async t => {
  const tick = mockClock(t);
  const c = fixture({ behavior: {
    streaming: { mode: "progress", progress: { toolProgress: true, commandText: "raw" } },
    fluxer: { status: { mode: "list" }, toolStatusIcons: true },
  } });
  c.start();
  c.tool("exec", "running", { meta: "echo hello" });
  c.options.onItemEvent({ kind: "preamble", itemId: "a", progressText: "Earlier", phase: "end" });
  c.options.onItemEvent({ kind: "preamble", itemId: "b", progressText: "Now", phase: "end" });
  await setImmediate();
  assert.match(c.operations.at(-1)!.text!, /💬 ✅ Earlier\n🛠️ ⏳ .*echo hello/);
  tick(1500);
  c.tool("exec", "completed", { meta: "echo hello" });
  await setImmediate();
  assert.match(c.operations.at(-1)!.text!, /🛠️ ✅ .*echo hello\n💬 ✅ Earlier$/);
  await c.close();
});

test("list orders buffered work at arrival without bypassing the SDK gate", async t => {
  const tick = mockClock(t);
  const c = fixture({ behavior: {
    streaming: { mode: "progress" }, fluxer: { status: { mode: "list" }, toolStatusIcons: true },
  } });
  c.start();
  const note = (itemId: string) => c.options.onItemEvent({ kind: "preamble", phase: "end", itemId, progressText: itemId });
  note("First");
  c.tool("read", "running");
  note("Second");
  note("Third");
  await setImmediate();
  assert.equal(c.operations.at(-1)?.text, "Working\n\n💬 Third\n\n💬 ✅ Second\n💬 ✅ First");
  tick(1600);
  await setImmediate();
  assert.equal(c.operations.at(-1)?.text, "Working\n\n💬 Third\n\n💬 ✅ Second\n📖 ⏳ Read\n💬 ✅ First");
  await c.close();
});

test("list clips the original note separately for current and past display, independently of tools", async t => {
  const tick = mockClock(t);
  for (const [currentMaxChars, historyMaxChars, maxLineChars] of [
    [undefined, undefined, undefined], [undefined, undefined, 60], [45, 80, 50], [360, 12, 81],
  ]) {
    const c = fixture({ behavior: {
      streaming: { mode: "progress", progress: { toolProgress: true, maxLineChars } },
      fluxer: { status: { mode: "list", currentMaxChars, historyMaxChars } },
    } });
    c.start();
    const send = (itemId: string) => c.options.onItemEvent({
      kind: "preamble", phase: "end", itemId, progressText: itemId.repeat(500),
    });
    send("A");
    c.tool("web_fetch", "running", { phase: "update", progressText: "z".repeat(500) });
    send("B");
    tick(1500);
    await setImmediate();
    const [title, current, history] = c.operations.at(-1)!.text!.split("\n\n");
    assert.equal(title, "Working");
    assert.equal(current, "💬 " + "B".repeat((currentMaxChars ?? maxLineChars ?? 300) - 1) + "…");
    const [tool, past] = history.split("\n");
    assert.equal(Array.from(tool).length, maxLineChars ?? 120);
    assert.equal(past, "💬 ✅ " + "A".repeat((historyMaxChars ?? maxLineChars ?? 120) - 1) + "…");
    await c.close();
  }
});

test("list uses the current note budget for plan and narration instead of the native headline cap", async t => {
  const tick = mockClock(t);
  const c = fixture({ behavior: {
    streaming: { mode: "progress", progress: { narration: true } },
    fluxer: { status: { mode: "list" } },
  } });
  c.start();
  const long = "x".repeat(290);
  c.options.onPlanUpdate({ steps: [], explanation: "*ok* " + long, explanationFormat: "plain" });
  await setImmediate();
  assert.equal(c.operations.at(-1)?.text, "Working\n\n💬 \\*ok\\* " + long);
  tick(1500);
  c.options.onNarrationUpdate!({ text: long });
  await setImmediate();
  assert.ok(c.operations.at(-1)?.text?.startsWith("Working\n\n💬 " + long + "\n\n💬 ✅ \\*ok\\* "));
  await c.close();
});

test("list uses the native title independently of the clock and shared history limit", async t => {
  const tick = mockClock(t);
  for (const [label, heading] of [
    [undefined, "⏳ 00:04 · Working"], ["🌌 Testing", "00:04 · 🌌 Testing"],
    [false, "⏳ 00:04"], ["auto", "00:04 · Pool"],
  ] as const) {
    const card = fixture({ behavior: {
      streaming: { mode: "progress", progress: { label, labels: label === "auto" ? ["Pool"] : undefined,
        toolProgress: true, commentary: true, maxLines: 2 } },
      fluxer: { status: { mode: "list", timestamp: "elapsed" }, clock: true },
    } });
    card.start();
    for (let i = 1; i <= 4; i++) {
      tick(1000);
      card.options.onItemEvent({ kind: "preamble", itemId: String(i), phase: "end", progressText: "Note " + i });
      await setImmediate();
    }
    tick(1250);
    await setImmediate();
    const before = card.operations.at(-1)!.text!;
    assert.ok(before.startsWith(heading + "\n\n💬 00:04 · Note 4\n\n"), before);
    assert.match(before, /💬 ✅ 00:03 · Note 3\n💬 ✅ 00:02 · Note 2$/);
    card.tool("read", "running");
    card.tool("exec", "running");
    await setImmediate();
    tick(1250);
    await setImmediate();
    const text = card.operations.at(-1)!.text!;
    assert.ok(text.startsWith(heading.replace("00:04", "00:05") + "\n\n💬 00:04 · Note 4\n\n"), text);
    assert.match(text, /Note 4\n\n.*Exec.*\n.*Read[^\n]*$/);
    assert.equal(card.operations.filter(o => o.method === "POST").length, 1);
    await card.close();
  }
});

test("list applies SDK visibility, edits and withdrawals even with no title or clock", async t => {
  const tick = mockClock(t);
  const card = fixture({ behavior: { streaming: { mode: "progress", progress: { label: false } },
    fluxer: { status: { mode: "list", icon: false } } } });
  card.start();
  const note = (itemId: string, progressText: string, extra = {}) => card.options.onItemEvent({
    kind: "preamble", phase: "end", itemId, progressText, ...extra,
  });
  note("a", "secret", { phase: "update" });
  note("b", "secret", { suppressChannelProgress: true });
  note("c", "secret", { hideFromChannelProgress: true });
  note("c", "secret");
  await setImmediate();
  assert.equal(card.operations.length, 0);
  note("d", "One");
  note("d", "Revised\ntext");
  note("e", "Two");
  await setImmediate();
  assert.equal(card.operations[0].text, "Two\n\n✅ Revised text");
  tick(1300);
  note("d", "secret", { hideFromChannelProgress: true });
  await setImmediate();
  assert.equal(card.operations.at(-1)?.text, "Two");
  note("e", "", { hideFromChannelProgress: true });
  await setImmediate();
  assert.equal(card.operations.at(-1)?.method, "DELETE");
  await card.close();
});

test("list preserves native plans and approvals; narration and history are scoped to a draft", async t => {
  const tick = mockClock(t);
  const card = fixture({ behavior: { streaming: { mode: "progress", progress: { toolProgress: true, narration: true } },
    fluxer: { plan: true, status: { mode: "list", icon: "💡", timestamp: "time", maxLines: 2 } } } });
  card.start();
  const o = card.options;
  const stamp = new Date().toTimeString().slice(0, 5);
  o.onPlanUpdate({ steps: [{ step: "Build", status: "in_progress" }], explanation: "Planning" });
  o.onNarrationUpdate!({ text: "Narration" });
  o.onApprovalEvent({ phase: "requested", approvalId: "a" });
  await setImmediate();
  const text = card.operations.at(-1)!.text!;
  assert.ok(text.startsWith("Working\n\n💡 " + stamp + " · Narration\n\n"), text);
  assert.ok(text.includes("💡 ✅ " + stamp + " · Planning\n\n🔄 Build"), text);
  assert.match(text, /Approval[^\n]*\n💡 ✅/);
  tick(1300);
  o.onNarrationUpdate!({ text: "" });
  await setImmediate();
  assert.doesNotMatch(card.operations.at(-1)!.text!, /Narration/);
  await o.onQueuedFollowupAdmitted();
  card.tool("read", "running");
  await setImmediate();
  assert.match(card.operations.at(-1)!.text!, /Read/);
  assert.doesNotMatch(card.operations.at(-1)!.text!, /Planning|Build|Approval/);
  await card.close();
});

test("list stays inside the Fluxer limit and gives way to the partial answer", async t => {
  const tick = mockClock(t);
  const card = fixture({ behavior: { streaming: { mode: "partial", preview: { toolProgress: true },
    progress: { maxLineChars: 800, toolProgress: true } }, fluxer: { status: { mode: "list", maxLines: 10 } } } });
  card.start();
  for (let i = 0; i < 10; i++) card.options.onItemEvent({ kind: "preamble", phase: "end",
    itemId: String(i), progressText: "Note" + i + "📚".repeat(500) });
  card.tool("read", "running");
  await setImmediate();
  const text = card.operations[0].text!;
  assert.ok(text.length <= 3900 && text.isWellFormed());
  assert.match(text, /Note9[\s\S]*Read/);
  assert.doesNotMatch(text, /Note0/);
  tick(1300);
  await card.options.onPartialReply!({ text: "Answer" });
  await setImmediate();
  assert.equal(card.operations.at(-1)?.text, "Answer");
  assert.equal(card.operations.at(-1)?.id, "99");
  await card.close();
});

test("list retracts an in-flight note and does not restore it during handoff", async t => {
  const tick = mockClock(t);
  const post = Promise.withResolvers<void>();
  const card = fixture({ deferCreate: post.promise, behavior: {
    streaming: { mode: "progress", progress: { toolProgress: true } }, fluxer: { status: { mode: "list" } },
  } });
  card.start();
  const note = { kind: "preamble", itemId: "first", phase: "end", progressText: "Remove" } as const;
  card.options.onItemEvent(note);
  await setImmediate();
  card.options.onItemEvent({ ...note, hideFromChannelProgress: true });
  await setImmediate();
  post.resolve();
  await setImmediate();
  assert.deepEqual(card.operations.map(o => o.method), ["POST", "DELETE"]);
  tick(1500);
  card.options.onItemEvent({ ...note, itemId: "second", progressText: "Keep" });
  card.tool("read", "running");
  await setImmediate();
  card.end("completed");
  let owner!: Parameters<Parameters<typeof card.adopt>[0]>[0];
  assert.ok(await card.adopt(d => { owner = d; return true; }));
  await card.close();
  tick(1500);
  owner.push({ kind: "subagent", itemId: "worker", title: "Research", phase: "start", status: "running" });
  await setImmediate();
  assert.match(card.operations.at(-1)!.text!, /💬 Keep[\s\S]*Research/);
  assert.doesNotMatch(card.operations.at(-1)!.text!, /Remove/);
  owner.retire();
});

test("changed narration moves to the newest position before list eviction", async t => {
  const tick = mockClock(t);
  const card = fixture({ behavior: {
    streaming: { mode: "progress", progress: { narration: true, toolProgress: true } },
    fluxer: { status: { mode: "list", maxLines: 2, timestamp: "elapsed" } },
  } });
  card.start();
  const o = card.options;
  o.onNarrationUpdate!({ text: "Starting" });
  await setImmediate();
  tick(2000);
  o.onItemEvent({ kind: "preamble", itemId: "p1", phase: "end", progressText: "Checking config" });
  await setImmediate();
  tick(2000);
  o.onNarrationUpdate!({ text: "Running tests" });
  await setImmediate();
  const updated = card.operations.at(-1)?.text;
  tick(2000);
  o.onItemEvent({ kind: "preamble", itemId: "p2", phase: "end", progressText: "Next note" });
  await setImmediate();
  const next = card.operations.at(-1)?.text;
  await card.close();
  assert.deepEqual([updated, next], [
    "Working\n\n💬 00:04 · Running tests\n\n💬 ✅ 00:02 · Checking config",
    "Working\n\n💬 00:06 · Next note\n\n💬 ✅ 00:04 · Running tests",
  ]);
});

test("explicit headline matches default; minimal and disabled previews override list mode", async t => {
  mockClock(t);
  let baseline: ReturnType<typeof fixture>["operations"] | undefined;
  for (const mode of ["default", "headline", "minimal", "off"] as const) {
    const card = fixture({ behavior: {
      streaming: { mode: mode === "off" ? "partial" : "progress", preview: { toolProgress: false },
        progress: { toolProgress: true, commentary: false } },
      fluxer: { status: mode === "default" ? undefined : { mode: mode === "headline" ? "headline" : "list", icon: "💡", timestamp: "time" },
        minimal: mode === "minimal", clock: true },
    } });
    card.start();
    card.options.onItemEvent({ kind: "preamble", itemId: "first", phase: "end", progressText: "Hello" });
    card.tool("read", "running");
    await setImmediate();
    if (mode === "off") assert.equal(card.operations.length, 0);
    else if (mode === "minimal") assert.equal(card.operations[0].text, "💬 Hello");
    else assert.match(card.operations[0].text!, /^⏳ 00:00 · Hello\n\n📖 Read/);
    await card.close();
    if (mode === "default") baseline = card.operations;
    if (mode === "headline") assert.deepEqual(card.operations, baseline);
  }
});

test("edited preambles survive SDK rollover and can still be withdrawn", async t => {
  const tick = mockClock(t);
  const card = fixture({ behavior: {
    streaming: { mode: "progress" },
    fluxer: { status: { mode: "list", maxLines: 2, timestamp: "elapsed" } },
  } });
  card.start();
  async function note(itemId: string, progressText: string, hideFromChannelProgress = false) {
    card.options.onItemEvent({ kind: "preamble", itemId, phase: "end", progressText, hideFromChannelProgress });
    await setImmediate();
    tick(2000);
    await setImmediate();
  }
  await note("p1", "One");
  await note("p2", "Two");
  await note("p1", "One revised");
  await note("p3", "Three");
  assert.equal(card.operations.at(-1)?.text, "Working\n\n💬 00:06 · Three\n\n💬 ✅ 00:04 · One revised");
  await note("p1", "", true);
  assert.equal(card.operations.at(-1)?.text, "Working\n\n💬 00:06 · Three");
  await card.close();
});

for (const mode of ["headline", "list"] as const) {
  for (const clock of [false, true]) {
    test(`model changes refresh a delegation-only ${mode} card before any clock tick (clock=${clock})`, async t => {
      const tick = mockClock(t);
      const card = fixture({ behavior: {
        streaming: { mode: "progress", progress: { toolProgress: true } },
        fluxer: { delegated: true, model: true, clock, status: { mode } },
      } });
      card.start();
      card.setModel("host/first");
      await setImmediate();
      assert.equal(card.operations.length, 0);
      await card.options.onVisibleWorkSessions!([], { createdSessionKey: "child" });
      await setImmediate();
      const original = card.operations[0].text!;
      assert.match(original, /^Model: first\n[\s\S]*👥 1 subtask started$/);
      tick(1300);
      card.setModel("host/fallback");
      await setImmediate();
      const updated = original.replace("Model: first", "Model: fallback").replace("00:00", "00:01");
      assert.equal(card.operations.at(-1)?.text, updated);
      tick(1300);
      card.setModel(undefined);
      await setImmediate();
      assert.equal(card.operations.at(-1)?.text, updated.replace("Model: fallback\n", "").replace("00:01", "00:02"));
      assert.deepEqual(card.operations.map(o => [o.method, o.id]), [["POST", "10"], ["PATCH", "99"], ["PATCH", "99"]]);
      await card.close();
    });
  }
}

for (const mode of ["headline", "list"] as const) {
  test(`interleaved commentary coexists with narration and survives its withdrawal in ${mode}`, async t => {
    const tick = mockClock(t);
    const card = fixture({ behavior: {
      streaming: { mode: "progress", progress: { commentary: true, narration: true, toolProgress: true } },
      fluxer: { status: { mode } },
    } });
    card.start();
    card.tool("read", "running");
    card.options.onItemEvent({ kind: "preamble", itemId: "intro", phase: "end", progressText: "Assistant" });
    card.options.onNarrationUpdate!({ text: "Narrator" });
    await setImmediate();
    const first = card.operations[0].text!;
    assert.match(first, mode === "headline"
      ? /^Narrator\n\n📖 Read: running\n💬 Assistant$/
      : /^Working\n\n💬 Narrator\n\n💬 ✅ Assistant\n📖 Read: running$/);
    tick(1300);
    card.options.onNarrationUpdate!({ text: "" });
    await setImmediate();
    const last = card.operations.at(-1)!;
    assert.equal(last.id, "99");
    assert.doesNotMatch(last.text!, /Narrator/);
    assert.match(last.text!, /💬 Assistant/);
    assert.match(last.text!, /📖 Read: running/);
    await card.close();
  });
}

function patchCard(progress = {}) {
  const card = fixture({ behavior: {
    streaming: { mode: "progress", progress: { toolProgress: true, maxLines: 8, ...progress } },
    fluxer: { patchSummary: true },
  } });
  card.start();
  const patch = (toolCallId: string, counts: object) => card.options.onPatchSummary!({
    toolCallId, itemId: "patch:" + toolCallId, name: "apply_patch", phase: "end",
    title: "private title", summary: "private summary", ...counts,
  });
  const complete = (id: string, status = "completed", extra = {}) => card.tool(id, status, { name: "apply_patch", ...extra });
  return { ...card, patch, complete, text: () => card.operations.at(-1)?.text ?? "" };
}

test("patch counts stay on each native Apply Patch row, in either callback order", async t => {
  const tick = mockClock(t);
  const c = patchCard();
  c.tool("read", "running");
  c.patch("first", { modified: ["privateA", "privateA", "privateB"], added: ["privateC"] });
  await setImmediate();
  assert.doesNotMatch(c.text(), /Last patch|Apply Patch:/);
  tick(1250);
  c.complete("first");
  await setImmediate();
  assert.match(c.text(), /Apply Patch: 2 modified, 1 added/);
  assert.match(c.text(), /Read/);
  tick(1250);
  c.complete("delayed");
  c.complete("second");
  c.patch("second", { deleted: ["privateA"], modified: [] });
  c.patch("second", { deleted: ["privateA"] });
  c.patch("delayed", { added: ["privateB"] });
  c.complete("first");
  c.patch("first", { modified: ["privateA"] });
  await setImmediate();
  assert.match(c.text(), /Apply Patch: 1 deleted/);
  assert.match(c.text(), /Apply Patch: 2 modified, 1 added/);
  assert.match(c.text(), /Apply Patch: 1 added/);
  assert.equal(c.text().match(/Apply Patch:/g)?.length, 3);
  assert.doesNotMatch(c.text(), /Last patch/);
  assert.ok(c.operations.every(op => !op.text?.includes("private")));
  c.end("completed");
  c.patch("late", { modified: ["private"] });
  c.complete("late");
  await c.close();
  assert.equal(c.operations.at(-1)?.method, "DELETE");
});

test("inline patch counts exclude failures, hidden tools and missing identities or categories", async t => {
  const tick = mockClock(t);
  const c = patchCard();
  for (const status of ["failed", "blocked", "cancelled", "skipped", "unknown"]) {
    c.patch(status, { added: ["private"] });
    c.complete(status, status);
  }
  c.complete("hidden", "completed", { hideFromChannelProgress: true });
  c.complete("quiet", "completed", { suppressChannelProgress: true });
  for (const id of ["hidden", "quiet", "", "unmatched"]) c.patch(id, { modified: ["private"] });
  c.complete("empty");
  c.patch("empty", { deleted: [] });
  await setImmediate();
  assert.doesNotMatch(c.text(), /Last patch|private|1 added|1 modified/);
  tick(1250);
  c.complete("ok");
  c.patch("ok", { added: ["private"] });
  await setImmediate();
  assert.match(c.text(), /Apply Patch: 1 added/);
  tick(1250);
  c.complete("ok", "completed", { hideFromChannelProgress: true });
  await setImmediate();
  assert.doesNotMatch(c.text(), /Last patch|Apply Patch: [0-9]/);
  assert.match(c.text(), /Apply Patch: failed/);
  await c.close();
});

test("patch summaries respect quiet modes and don't cross follow-up boundaries", async t => {
  const tick = mockClock(t);
  for (const [patchSummary, minimal, toolProgress] of [[undefined, false, true], [false, false, true],
    [true, true, true], [true, false, false]] as const) {
    const c = fixture({ behavior: { streaming: { mode: "progress", progress: { toolProgress } },
      fluxer: { minimal, patchSummary } } });
    assert.equal(c.options.onPatchSummary, undefined);
    await c.close();
  }
  const c = patchCard();
  c.complete("reused");
  await c.options.onQueuedFollowupAdmitted();
  c.patch("reused", { modified: ["private"] });
  c.tool("read", "running");
  await setImmediate();
  assert.doesNotMatch(c.text(), /Last patch|Apply Patch:/);
  tick(1250);
  c.complete("reused");
  await setImmediate();
  assert.match(c.text(), /Apply Patch: 1 modified/);
  await c.options.onQueuedFollowupSettled();
  await c.close();
});

test("inline patch counts share the card length budget with long tool rows", async () => {
  const c = patchCard({ maxLines: 12, maxLineChars: 500 });
  for (let i = 0; i < 20; i++) c.tool("long" + i, "running", {
    phase: "update", title: "Tool " + i, progressText: "Extra 📚".repeat(90),
  });
  c.complete("ok");
  c.patch("ok", { added: ["private"] });
  await setImmediate();
  assert.ok(c.text().length > 0 && c.text().length <= 3900);
  assert.ok(c.text().isWellFormed());
  assert.doesNotMatch(c.text(), /private/);
  await c.close();
});

test("late counts update only the matching patch and keep native statistics intact", async t => {
  const tick = mockClock(t);
  const c = patchCard();
  c.options.onToolStart({ phase: "start", name: "apply_patch", toolCallId: "a",
    args: { input: "*** Begin Patch\n*** Add File: private.txt\n+hello\n*** End Patch" } });
  c.complete("a");
  await setImmediate();
  const before = c.text();
  tick(1250);
  c.patch("a", { added: ["private.txt"] });
  await setImmediate();
  assert.match(c.text(), /🩹 Apply Patch: 1 added/);
  assert.equal(c.text().replace(": 1 added", ""), before);
  tick(1250);
  c.tool("other", "completed", { name: "read" });
  c.patch("other", { deleted: ["private"] });
  c.patch("b", { modified: ["private"] });
  c.complete("b");
  await setImmediate();
  assert.match(c.text(), /Apply Patch: 1 added[\s\S]*Read[\s\S]*Apply Patch: 1 modified/);
  assert.doesNotMatch(c.text(), /Last patch|deleted|private/);
  await c.close();
});

test("tool status icons update in place, keep native groups and never assume success", async t => {
  const tick = mockClock(t);
  const c = fixture({ behavior: { streaming: { mode: "progress", progress: { toolProgress: true } },
    fluxer: { toolStatusIcons: true, clock: true } } });
  c.start();
  c.tool("read", "running");
  await setImmediate();
  assert.match(c.operations[0].text!, /⏳ 00:00 · Working\n\n📖 ⏳ Read$/);
  tick(1250);
  c.tool("read", "completed");
  c.tool("second", "completed", { name: "read" });
  c.tool("third", "", { name: "read", status: undefined });
  c.tool("fourth", "", { name: "read", status: undefined });
  await setImmediate();
  assert.match(c.operations.at(-1)!.text!, /📖 ✅ Read ×2\n📖 ❔ Read\n📖 ❔ Read/);
  assert.equal(c.operations.at(-1)?.id, "99");
  assert.equal(c.operations.filter(o => o.method === "POST").length, 1);
  await c.close();
});

test("tool status icons preserve repeated MCP prefixes and decorate only visible SDK rows", async t => {
  mockClock(t);
  const c = fixture({ behavior: { streaming: { mode: "progress", progress: { toolProgress: true, maxLines: 10 } },
    fluxer: { toolStatusIcons: true } } });
  c.start();
  c.tool("exec", "running", { meta: "private command" });
  c.tool("secret", "completed", { hideFromChannelProgress: true });
  c.tool("hidden", "completed", { suppressChannelProgress: true });
  c.tool("m", "running", { name: "mcp__catalog__catalog_get_object_context" });
  c.tool("x", "failed", { name: "catalog__catalog_lookup" });
  c.tool("y", "blocked", { name: "catalog_team__catalog_lookup" });
  c.tool("z", "skipped", { name: "read" });
  c.tool("w", "cancelled", { name: "read" });
  await setImmediate();
  const text = c.operations.at(-1)?.text ?? "";
  assert.match(text, /🛠️ ⏳ Exec\n/);
  assert.match(text, /🧩 ⏳ Mcp Catalog Catalog Get Object Context/);
  assert.match(text, /❌ Catalog Catalog Lookup/);
  assert.match(text, /⏸️ Catalog Team Catalog Lookup/);
  assert.match(text, /⏭️ Read/);
  assert.match(text, /⏹️ Read/);
  assert.doesNotMatch(text, /private|[Ss]ecret|[Hh]idden|running|failed|blocked/);
  await c.close();
});

test("tool status icons preserve plan, patch counts, raw opt-in and answer text", async t => {
  const tick = mockClock(t);
  const c = fixture({ behavior: { streaming: { mode: "partial", preview: { toolProgress: true, commandText: "raw" },
    progress: { label: "Checking", maxLines: 8 } }, fluxer: { toolStatusIcons: true, patchSummary: true } } });
  c.start();
  c.tool("exec", "running", { meta: "echo hello" });
  c.options.onPatchSummary!({ phase: "end", toolCallId: "p", itemId: "patch:p", name: "apply_patch", added: ["private"] });
  c.tool("p", "completed", { name: "apply_patch" });
  c.options.onPlanUpdate({ steps: [{ step: "Build", status: "in_progress" }] });
  await setImmediate();
  const text = c.operations.at(-1)?.text ?? "";
  assert.match(text, /Checking/);
  assert.match(text, /⏳ .*echo hello/);
  assert.match(text, /✅ Apply Patch: 1 added/);
  assert.match(text, /🔄 Build/);
  assert.doesNotMatch(text, /private/);
  tick(1500);
  await c.options.onPartialReply!({ text: "📖 Read: running" });
  await setImmediate();
  assert.equal(c.operations.at(-1)?.text, "📖 Read: running");
  await c.close();
});

test("tool status icons only decorate operations visible in the SDK's quiet view", async t => {
  const tick = mockClock(t);
  async function render(toolStatusIcons: boolean, toolProgress?: boolean) {
    const c = fixture({ behavior: {
      streaming: { mode: "progress", progress: toolProgress === undefined ? {} : { toolProgress } },
      fluxer: { toolStatusIcons },
    } });
    c.start();
    c.tool("read", "running");
    await setImmediate();
    tick(10_000);
    await setImmediate();
    const texts = c.operations.map(op => op.text);
    await c.close();
    return texts;
  }

  assert.match((await render(true))[0]!, /📖 ⏳ Read/);
  // openclaw/openclaw#216048 hides operations on explicit false, not omission.
  const native = await render(false, false);
  const decorated = await render(true, false);
  if (native[0] === "Working") {
    assert.deepEqual(decorated, native);
  } else {
    assert.match(native[0]!, /📖 Read/);
    assert.match(decorated[0]!, /📖 ⏳ Read/);
  }
});

test("tool status icons respect explicit opt-out, minimal mode and disabled previews", async t => {
  const tick = mockClock(t);
  for (const mode of ["off", "minimal", "no preview"]) {
    const c = fixture({ behavior: { streaming: { mode: mode === "no preview" ? "partial" : "progress",
      preview: { toolProgress: false }, progress: { toolProgress: true } },
      fluxer: { toolStatusIcons: mode !== "off", minimal: mode === "minimal" } } });
    c.start();
    c.tool("read", "running");
    await setImmediate();
    tick(10_000);
    await setImmediate();
    if (mode === "off") assert.match(c.operations[0].text!, /📖 Read: running/);
    else assert.equal(c.operations.length, 0);
    await c.close();
  }
});

test("long rows with status icons fit SDK and message limits without changing the recap", async () => {
  const c = fixture({ recap: true, summary: true, behavior: {
    streaming: { mode: "progress", progress: { toolProgress: true, maxLines: 12, maxLineChars: 400 } },
    fluxer: { toolStatusIcons: true },
  } });
  c.start();
  for (let i = 0; i < 12; i++) c.tool("t" + i, "completed", { title: "Long " + i + " 📚".repeat(240) });
  await setImmediate();
  const text = c.operations[0].text!;
  assert.ok(text.includes("✅") && text.length <= 3900 && text.isWellFormed());
  assert.ok(text.split("\n").every(row => Array.from(row).length <= 400));
  await c.close({ id: "300" });
  assert.match(c.operations.at(-1)!.text!, /12 calls[\s\S]*✅ Label t0 ×1/);
});

test("settling an admitted queue card removes only its own active draft", async () => {
  const a = fixture();
  const b = fixture();
  a.start();
  await a.options.onQueuedFollowupAdmitted();
  a.options.onPreparedAgentRunStart({ runId: "queued-A", transcriptStart: null });
  a.tool("read", "running");
  b.start();
  b.tool("write", "running");
  await setImmediate();
  assert.deepEqual(a.operations.map(op => op.method), ["POST"]);
  assert.deepEqual(b.operations.map(op => op.method), ["POST"]);
  await a.options.onQueuedFollowupSettled();
  assert.deepEqual(a.operations.map(op => op.method), ["POST", "DELETE"]);
  assert.deepEqual(b.operations.map(op => op.method), ["POST"]);
  await a.close();
  await b.close();
  assert.deepEqual(b.operations.map(op => op.method), ["POST", "DELETE"]);
});

for (const toolStatusIcons of [false, true]) {
  test(`one blank line separates activity from the plan (tool icons: ${toolStatusIcons})`, async t => {
    const tick = mockClock(t);
    const card = fixture({ behavior: {
      streaming: { mode: "progress", progress: { toolProgress: true, maxLines: 8 } },
      fluxer: { toolStatusIcons, status: { mode: "list" } },
    } });
    card.start();
    card.tool("exec", "completed");
    await setImmediate();
    const before = card.operations.at(-1)!.text!;
    assert.match(before, /Exec[^\n]*$/);
    tick(1300);
    card.options.onPlanUpdate({ steps: [
      { step: "Check", status: "in_progress" }, { step: "Compare", status: "pending" },
    ] });
    await setImmediate();
    const withPlan = card.operations.at(-1)!.text!;
    assert.equal(withPlan, before + "\n\n🔄 Check\n⬜ Compare");
    tick(1300);
    card.options.onPlanUpdate({ steps: [] });
    await setImmediate();
    assert.equal(card.operations.at(-1)!.text, before);
    await card.close();
  });
}

test("compaction replaces its own row and the summary counts completed pairs only", async t => {
  const tick = mockClock(t);
  const c = fixture({ summary: true, behavior: {
    streaming: { mode: "progress" }, fluxer: { status: { mode: "list" }, toolStatusIcons: true },
  } });
  c.start();
  const o = c.options;
  o.onCompactionStart();
  await setImmediate();
  assert.match(c.operations[0]?.text ?? "", /🧹 ⏳ Compacting context/);
  tick(2000);
  o.onCompactionStart();
  tick(16000);
  o.onCompactionEnd({ completed: true });
  o.onCompactionEnd({ completed: true });
  await setImmediate();
  const updated = c.operations.at(-1)!;
  assert.equal(updated.method, "PATCH");
  assert.equal(updated.id, "99");
  assert.doesNotMatch(updated.text!, /Compacting context/);
  assert.match(updated.text!, /🧹 ✅ Compaction complete \(00:18\)/);
  tick(2000);
  o.onCompactionStart();
  tick(3000);
  o.onCompactionEnd({ completed: true });
  await setImmediate();
  assert.equal(c.operations.at(-1)!.text!.match(/Compaction complete/g)?.length, 2);
  o.onCompactionStart();
  tick(2000);
  o.onCompactionEnd({ completed: false });
  await setImmediate();
  assert.doesNotMatch(c.operations.at(-1)!.text!, /Compacting context/);
  c.end("completed");
  await c.close({ id: "77" });
  assert.equal(c.operations.at(-1)?.text, "⏱️ 00:25 · 0 calls · 🧹 2 compactions (00:21)");
});

test("elapsed time, calls and compaction summary switches are independent of card updates", async t => {
  const tick = mockClock(t);
  for (const enabled of [false, true]) for (const showTools of [false, true]) for (const showCompaction of [false, true]) {
    const c = fixture({ summary: enabled, behavior: { streaming: { mode: "progress", progress: { toolProgress: true } },
      fluxer: { summary: { enabled, showTools, showCompaction } } } });
    c.start();
    c.tool("read", "completed");
    c.options.onCompactionStart();
    await setImmediate();
    tick(2000);
    c.options.onCompactionEnd({ completed: true });
    await setImmediate();
    assert.match(c.operations.at(-1)!.text!, /Compaction complete/);
    c.end("completed");
    await c.close({ id: "77" });
    const text = "⏱️ 00:02" + (showTools ? " · 1 call" : "") + (showCompaction ? " · 🧹 1 compaction (00:02)" : "");
    assert.deepEqual(c.operations.filter(o => o.method === "RECAP").map(o => o.text), enabled ? [text] : []);
  }
});

test("working cards default to five activity rows and respect explicit limits", async () => {
  for (const maxLines of [undefined, 2, 7]) {
    const c = native({ toolProgress: true, ...(maxLines && { maxLines }) });
    c.start();
    for (let i = 0; i < 9; i++) c.tool("activity" + i, "running");
    await setImmediate();
    assert.equal(c.operations[0].text!.split("\n").filter(line => /activity/i.test(line)).length, maxLines ?? 5);
    await c.close();
  }
});

test("queued work does not inherit an open compaction or attach a summary to the old answer", async t => {
  const tick = mockClock(t);
  const c = fixture({ summary: true });
  const o = c.options;
  c.start();
  o.onCompactionStart();
  await setImmediate();
  tick(4000);
  await o.onQueuedFollowupAdmitted();
  const before = c.operations.length;
  o.onCompactionEnd({ completed: true });
  await setImmediate();
  assert.equal(c.operations.length, before);
  o.onCompactionStart();
  await setImmediate();
  tick(2000);
  o.onCompactionEnd({ completed: true });
  await setImmediate();
  assert.match(c.operations.at(-1)!.text!, /Compaction complete \(00:02\)/);
  await o.onQueuedFollowupSettled();
  await c.close({ id: "77" });
  assert.equal(c.operations.filter(op => op.method === "RECAP").length, 0);
});
test("tracked approvals show countdown then a single result without extra calls", async t => {
  const tick = mockClock(t);
  for (const [outcome, label] of [["approved", "✅ Approved"], ["denied", "❌ Denied"], ["expired", "⌛ Expired"]] as const) {
    const card = native({ toolProgress: true });
    card.start();
    card.options.onApprovalEvent({ phase: "requested", approvalId: "id", command: "secret" });
    card.approval("id", 102000);
    await setImmediate();
    const text = card.operations.at(-1)!.text!;
    assert.match(text, /🔐 ⏳ Waiting for approval · 01:42/);
    assert.doesNotMatch(text, /secret|Approval:/);
    tick(5000);
    card.approval("id", 97000);
    await setImmediate();
    assert.match(card.operations.at(-1)!.text!, /01:37/);
    tick(7000);
    card.approval("id", 0, outcome, 12000);
    card.options.onApprovalEvent({ phase: "resolved", approvalId: "id" });
    await setImmediate();
    const result = card.operations.at(-1)!.text!;
    assert.ok(result.includes("🔐 " + label + " (00:12)"), result);
    assert.doesNotMatch(result, /Waiting|Approval:/);
    card.end("completed");
    await card.close({ id: "77" });
    assert.match(card.operations.at(-1)!.text!, /0 calls/);
  }
});
function watchFixture(opts: Parameters<typeof fixture>[0] = {}) {
  const handlers = new Set<(event: any) => void>();
  const card = fixture({ ...opts, waiting: {
    agentId: "nova", sessionKey: "agent:nova:channel:22",
    subscribe(handler) { handlers.add(handler); return () => { handlers.delete(handler); }; },
    isWaiting: data => data.phase === "end" && data.yielded === true && !data.aborted,
  } });
  function emit(runId: string, data: object, fields: object = {}) {
    for (const handle of handlers) handle({
      stream: "lifecycle", sessionKey: "agent:nova:channel:22", agentId: "nova", runId, data, ...fields,
    });
  }
  return { ...card, emit, handlers };
}
const waiting = { phase: "end", executionSettled: true, yielded: true, stopReason: "end_turn", livenessState: "paused" };
const finished = { phase: "end", executionSettled: true };
const started = { phase: "start" };

for (const mode of ["headline", "list"] as const) {
  for (const clock of [true, false]) {
    test(`yield: replace only the ${mode} heading across waits (clock=${clock})`, async t => {
      const tick = mockClock(t);
      for (const label of [undefined, "🌌 Checking", "auto", false] as const) {
        const c = watchFixture({ behavior: {
          streaming: { mode: "progress", progress: { label, labels: label === "auto" ? ["Alpha", "Beta"] : undefined,
            toolProgress: true, commentary: true } },
          fluxer: { clock, plan: true, model: true, status: { mode } },
        } });
        c.start();
        c.setModel("host/example");
        c.options.onItemEvent({ kind: "preamble", itemId: "note", phase: "end", progressText: "Checking files" });
        c.tool("read", "running");
        c.options.onPlanUpdate({ steps: [{ step: "Build", status: "in_progress" }] });
        await setImmediate();
        tick(2000);
        await setImmediate();
        const original = c.operations.at(-1)!.text!;
        const prefix = "Model: example\n";
        assert.ok(original.startsWith(prefix), original);
        const body = original.slice(prefix.length).split("\n\n").slice(clock || label !== false ? 1 : 0).join("\n\n");
        for (const value of ["Checking files", "Read", "Build"]) assert.ok(body.includes(value), original);
        const check = (icon: string, state: string, time: string) => {
          const edit = c.operations.at(-1)!;
          assert.equal(edit.method, "PATCH");
          assert.equal(edit.id, "99");
          assert.equal(edit.text, prefix + icon + (clock ? " " + time + " · " : " ") + state + " background work…\n\n" + body);
        };
        c.emit("run-1", waiting);
        c.end("completed");
        await c.close();
        check("⏳", "Waiting for", "00:02");
        tick(3000);
        c.emit("next", started, { execSourceRunId: "run-1" });
        await setImmediate();
        check("▶️", "Continuing", "00:05");
        c.emit("next", waiting);
        await setImmediate();
        check("⏳", "Waiting for", "00:05");
        c.emit("last", started, { execSourceRunId: "next" });
        await setImmediate();
        check("▶️", "Continuing", "00:05");
        c.emit("last", finished);
        await setImmediate();
        assert.equal(c.operations.at(-1)!.method, "DELETE");
      }
    });
  }
}

test("yield: retain only the original card, resume by trusted exec ID and clean up once", async () => {
  const c = watchFixture({ summary: true });
  c.start();
  c.tool("read", "running");
  await setImmediate();
  c.emit("run-1", waiting);
  c.end("completed");
  await c.close();
  assert.deepEqual(c.operations.map(x => x.method), ["POST", "PATCH"]);
  assert.match(c.operations.at(-1)!.text!, /Waiting for background work/);
  assert.match(c.operations.at(-1)!.text!, /read/i);
  for (const patch of [{}, { execSourceRunId: "other" }, { execSourceRunId: "run-1", sessionKey: "other" },
    { execSourceRunId: "run-1", agentId: "other" }, { execSourceRunId: "run-1", stream: "tool" }]) {
    c.emit("wrong", started, patch);
    c.emit("wrong", finished);
  }
  c.emit("other", { ...started, execSourceRunId: "run-1" });
  c.emit("other", finished);
  await setImmediate();
  assert.equal(c.operations.length, 2);
  c.emit("next", started, { execSourceRunId: "run-1" });
  c.emit("next", started, { execSourceRunId: "run-1" });
  c.emit("next", { phase: "error", executionSettled: false });
  await setImmediate();
  assert.match(c.operations.at(-1)!.text!, /Continuing background work/);
  c.emit("next", waiting);
  await setImmediate();
  assert.match(c.operations.at(-1)!.text!, /Waiting for background work/);
  c.emit("last", started, { execSourceRunId: "next" });
  await setImmediate();
  c.emit("last", finished);
  c.emit("last", finished);
  await setImmediate();
  assert.deepEqual(c.operations.slice(1).map(x => [x.method,x.id]),
    ["PATCH","PATCH","PATCH","PATCH","DELETE"].map(m => [m,"99"]));
  assert.equal(c.handlers.size, 0);
});

test("yield: no wait on silent completion, failure, cancellation, confirmation or wrong source", async () => {
  for (const which of ["normal", "failed", "aborted", "confirmed", "session", "run", "unsettled", "disabled"]) {
    const c = watchFixture();
    c.start();
    c.tool("read", "running");
    await setImmediate();
    c.emit(which === "run" ? "wrong" : "run-1", which === "normal" ? finished :
      { ...waiting, executionSettled: which !== "unsettled" }, which === "session" ? { sessionKey: "other" } : {});
    c.end(which === "aborted" ? "aborted" : which === "failed" ? "failed" : "completed");
    await c.close(which === "confirmed" ? { id: "300" } : undefined, which === "failed", which !== "disabled");
    assert.equal(c.handlers.size, 0, which);
    assert.deepEqual(c.operations.map(e => e.method), ["POST", which === "failed" ? "PATCH" : "DELETE"], which);
  }
});

test("yield: repeat starts are ignored and a sibling can resume the same origin after a second wait", async () => {
  const c = watchFixture();
  c.start();
  c.tool("read", "running");
  await setImmediate();
  c.emit("run-1", waiting);
  await c.close();
  c.emit("one", started, { execSourceRunId: "run-1" });
  c.emit("one", waiting);
  await setImmediate();
  c.emit("one", started, { execSourceRunId: "run-1" });
  c.emit("one", waiting);
  await setImmediate();
  assert.equal(c.operations.length, 4);
  c.emit("two", started, { execSourceRunId: "run-1" });
  c.emit("two", finished);
  await setImmediate();
  assert.equal(c.handlers.size, 0);
  assert.equal(c.operations.at(-1)?.method, "DELETE");
});

test("yield: explicit cancellation ends a paused wait; a duplicate ordinary end does not", async () => {
  const c = watchFixture();
  c.start();
  c.tool("read", "running");
  await setImmediate();
  c.emit("run-1", waiting);
  await c.close();
  c.emit("run-1", finished);
  assert.equal(c.handlers.size, 1);
  c.emit("run-1", { ...finished, aborted: true, status: "cancelled" });
  await setImmediate();
  assert.equal(c.handlers.size, 0);
  assert.equal(c.operations.at(-1)?.method, "DELETE");
});

test("yield: timeout, transport shutdown and edit errors release the subscription", async t => {
  const tick = mockClock(t);
  for (const which of ["lost", "abort", "edit", "early"]) {
    const c = watchFixture(which === "edit" ? { fail: "edit" } : {});
    c.start();
    c.tool("read", "running");
    await setImmediate();
    c.emit("run-1", waiting);
    if (which === "early") {
      c.emit("next", started, { execSourceRunId: "run-1" });
      c.emit("next", finished);
    }
    await c.close();
    if (which === "abort") c.controller.abort();
    if (which === "lost") tick(15 * 60_000);
    await setImmediate();
    assert.equal(c.handlers.size, 0, which);
    if (which !== "abort") assert.equal(c.operations.at(-1)?.method, "DELETE", which);
  }
});

test("only an open queued follow-up can transfer its own confirmed draft", async () => {
  const c = watchFixture();
  const take = c.options.adoptQueuedFollowupProgressDraft;
  const never = () => assert.fail("not transferable");
  c.start();
  assert.equal(await take({ text: "waiting" }, never), false);
  await c.options.onQueuedFollowupAdmitted();
  c.tool("read", "running");
  await setImmediate();
  assert.equal(await take({ isError: true, text: "error" }, never), false);
  assert.equal(await take({ mediaUrl: "https://example.invalid/a" }, never), false);
  let retire!: () => void;
  assert.equal(await take({ text: "waiting" }, draft => { retire = draft.retire; return true; }), true);
  await c.options.onQueuedFollowupSettled();
  await c.close();
  assert.equal(await take({ text: "late" }, never), false);
  assert.deepEqual(c.operations.map(x => x.method), ["POST"]);
  retire();
  await setImmediate();
  assert.deepEqual(c.operations.map(x => x.method), ["POST","DELETE"]);
  assert.equal(c.handlers.size, 0);
});

test("observed delivery stops foreground progress before cleanup but never substitutes for the run outcome", async () => {
  for (const outcome of ["completed", "failed", "aborted"] as const) {
    const create = Promise.withResolvers<void>();
    const card = fixture({ summary: true, recap: true, deferCreate: create.promise });
    await card.retireProgress(); // no prepared run yet
    card.start();
    card.tool("read", "running");
    await setImmediate();
    const clearing = card.retireProgress();
    card.tool("late", "running");
    card.options.onPlanUpdate({ steps: [{ step: "Late", status: "in_progress" }] });
    card.end(outcome);
    assert.equal(card.terminalOutcome, outcome);
    const repeated = card.retireProgress();
    const close = card.close(outcome === "aborted" ? { id: "300" } : undefined);
    await setImmediate();
    assert.deepEqual(card.operations.map(o => o.method), ["POST"]);
    create.resolve();
    await Promise.all([clearing, repeated, close]);
    await card.retireProgress();
    assert.deepEqual(card.operations.map(o => o.method), ["POST", "DELETE"]);
    assert.equal(card.operations[1].id, "99");
  }
});

test("a source observation cannot clear a queued, adopted or answer preview draft", async () => {
  for (const scope of ["queued", "adopted", "partial", "block"]) {
    const preview = scope === "partial" || scope === "block";
    const card = fixture(preview ? { behavior: { streaming: { mode: scope, preview: { toolProgress: true } } } } : {});
    card.start();
    if (scope === "queued") await card.options.onQueuedFollowupAdmitted();
    card.tool("read", "running");
    await setImmediate();
    let owner: Parameters<Parameters<typeof card.adopt>[0]>[0] | undefined;
    if (scope === "adopted") assert.ok(await card.adopt(d => { owner = d; return true; }));
    await card.retireProgress();
    assert.deepEqual(card.operations.map(o => o.method), ["POST"], scope);
    await card.close();
    if (owner) {
      assert.equal(card.operations.length, 1);
      owner.retire();
      await setImmediate();
    }
    assert.deepEqual(card.operations.map(o => o.method), ["POST", "DELETE"], scope);
  }
});

test("question feedback stays on its own working card until new work starts", async t => {
  const tick = mockClock(t);
  const card = fixture();
  const flush = async () => { await setImmediate(); tick(2000); await setImmediate(); };
  card.start();
  card.tool("read", "running");
  await flush();
  const finish = card.waitForAnswer()!;
  await flush();
  const last = () => card.operations.at(-1)?.text ?? "";
  assert.match(last(), /Waiting for an answer/);
  assert.doesNotMatch(last(), /Working/);
  card.tool("read", "completed");
  await flush();
  assert.match(last(), /Waiting for an answer/);
  assert.equal(await finish("✅ Answer received"), true);
  await flush();
  assert.match(last(), /Answer received/);
  assert.doesNotMatch(last(), /Working/);
  card.tool("edit", "running");
  await flush();
  assert.match(last(), /Working/);
  assert.doesNotMatch(last(), /Waiting for an answer|Answer received/);
  const old = card.waitForAnswer()!;
  const next = card.waitForAnswer()!;
  assert.equal(old("Question closed"), false);
  await flush();
  assert.match(last(), /Waiting for an answer/);
  assert.equal(card.operations.filter(o => o.method === "POST").length, 1);
  await card.close();
  assert.equal(next("Question closed"), false);
  assert.equal(card.operations.at(-1)?.method, "DELETE");
});

test("questions never create an extra card or edit a queued replacement", async t => {
  const tick = mockClock(t);
  const card = fixture();
  card.start();
  const finish = card.waitForAnswer()!;
  tick(2000);
  await setImmediate();
  assert.deepEqual(card.operations, []);
  await card.options.onQueuedFollowupAdmitted();
  assert.equal(finish("Question expired"), false);
  await card.close();
});

test("an unconfirmed edit cannot stand in for the answer receipt", async t => {
  mockClock(t);
  const card = fixture({ fail: "edit" });
  card.start();
  card.tool("read", "running");
  await setImmediate();
  const finish = card.waitForAnswer()!;
  assert.equal(await finish("✅ Answer received"), false);
  await card.close();
});
