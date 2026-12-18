import test from "node:test";
import assert from "node:assert/strict";
import { execute, suites } from "./run.mjs";
import { numbers } from "./cases.mjs";

const sha = "a".repeat(64);
function setup() {
  const calls = [], report = [];
  const env = {
    ready: () => true,
    start() { calls.push("start"); },
    installed: () => sha,
    restore() { calls.push("restore"); return true; },
    botOption() {}, verify() {}, author() {}, open() { throw new Error("not for logs"); },
  };
  return { env, calls, report, run: (suite = "smoke") => execute(env, suite, "private", sha, r => report.push(r)) };
}

test("unready profile blocks every case without starting or changing anything", async () => {
  const f = setup();
  f.env.ready = () => false;
  assert.equal(await f.run("full"), false);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.report.map(r => r.name), ["preflight", ...suites.full]);
  assert.ok(f.report.every(r => r.status === "BLOCKED"));
});

for (const stage of ["start", "installed", "open", "restore"]) {
  test("fail closed and restore on " + stage + " failure without exposing raw errors", async () => {
    const f = setup();
    if (stage === "installed") f.env.installed = () => "b".repeat(64);
    if (stage === "start") f.env.start = () => { throw new Error("not for logs"); };
    if (stage === "restore") f.env.restore = () => { f.calls.push("restore"); return false; };
    assert.equal(await f.run(), false);
    assert.ok(!JSON.stringify(f.report).includes("not for logs"));
    assert.deepEqual(f.calls.slice(-1), ["restore"]);
    assert.equal(f.report.at(-1).status, stage === "restore" ? "FAIL" : "PASS");
    if (stage === "installed") assert.equal(f.report[1].status, "BLOCKED");
  });
}

test("unknown suite cannot reach a lifecycle hook", async () => {
  const f = setup();
  await assert.rejects(f.run("constructor"));
  assert.deepEqual(f.calls, []);
});

test("numbered choices include navigation but not numbers inside explanations", () => {
  assert.deepEqual(numbers("Choose 1️⃣\n1️⃣ alpha\n2️⃣ off\n🔟 Next page"), ["1️⃣", "2️⃣", "🔟"]);
});
