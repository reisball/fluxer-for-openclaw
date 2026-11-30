import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createStatusCard } from "../src/status-card.ts";

function fixture(mode: "plain" | "icons" = "plain", opts: { recap?: boolean; fail?: "send" | "edit" } = {}) {
  const operations: { target: string; id: string; text: string; method: string }[] = [];
  const controller = new AbortController();
  let errors = 0;
  const card = createStatusCard({
    mode, recap: opts.recap ?? false, target: "22", replyTo: "10",
    toolLabel: name => `Label ${name}`, onError: () => { errors++; },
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

test("plain and icons carry the same plan and tool facts; one create and one terminal edit", async () => {
  const terminal = [];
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
    assert.match(text, /Failed: Label exec/);
    assert.match(text, /Unknown: Label read/);
    assert.match(text, /Visible tool calls: 2/);
    assert.match(text, /Tool recap/);
    assert.doesNotMatch(text, /NOT PUBLIC|DO NOT SHOW|skip|hidden/);
    terminal.push(text);
  }
  assert.equal(terminal[0], terminal[1].replace(/(?:🔄|✅|❌|❔|🛠️|📋|⏳|▶️) /gu, ""));
});

test("five tool rows favor active calls, then the latest outcomes; observed total is independent", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const card = fixture();
  card.start();
  card.tool("1", "running");
  await setImmediate();
  for (const id of ["2", "3", "4", "5", "6", "7"]) card.tool(id, "completed");
  card.tool("2", "completed");
  card.tool("1", "running");
  t.mock.timers.tick(1250);
  await setImmediate();
  assert.equal(card.operations.length, 2);
  assert.deepEqual(card.operations[1].text.split("\n").slice(3), [
    "Running: Label 1", "Succeeded: Label 7", "Succeeded: Label 6",
    "Succeeded: Label 5", "Succeeded: Label 4", "Visible tool calls: 7",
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
  assert.match(missing.operations[1].text, /^OpenClaw · Outcome unavailable/);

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
