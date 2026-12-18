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

test("the CLI binds reports to archive bytes and never overwrites a previous run", async t => {
  const { mkdtemp, writeFile, readFile, rm, stat } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { createHash } = await import("node:crypto");
  const { execFileSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const dir = await mkdtemp(join(tmpdir(), "web-fixture-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const report = join(dir, "run.jsonl");
  const archive = join(dir, "synthetic");
  const fixture = join(dir, "fake.mjs");
  await writeFile(archive, "fixture");
  await writeFile(fixture, `export default {
    ready:()=>true, start(){}, installed:()=>"0".repeat(64), restore:()=>true,
    verify(){}, author(){}, botOption(){}, open(){ throw Error("not for logs"); }
  };`);
  const cli = fileURLToPath(new URL("./run.mjs", import.meta.url));
  const invoke = () => execFileSync(process.execPath, [cli, "--live", "smoke", fixture, archive, report],
    { stdio: "pipe", env: {} });
  assert.throws(invoke, { status: 1 });
  const first = await readFile(report, "utf8");
  const rows = first.trim().split("\n").map(line => JSON.parse(line));
  const digest = createHash("sha256").update("fixture").digest("hex");
  assert.ok(rows.every(row => row.sha === digest));
  assert.deepEqual(rows.map(row => row.status), ["PASS", "BLOCKED", "BLOCKED", "PASS", "FAIL"]);
  if (process.platform !== "win32") assert.equal((await stat(report)).mode & 0o077, 0);
  assert.throws(invoke, { status: 2 });
  assert.equal(await readFile(report, "utf8"), first);
});

test("chat requires tool evidence support before startup", async () => {
  const f = setup();
  Object.assign(f.env, { numbers() {}, reaction() {} });
  assert.equal(await f.run("chat"), false);
  assert.equal(f.report[0].status, "BLOCKED");
  assert.deepEqual(f.calls, []);
});

test("voice failure and cleanup failure are reported independently before restore", async () => {
  const f = setup();
  f.env.voice = new Proxy({ ready() { throw Error("synthetic"); }, cleanup: () => false },
    { get: (target, key) => target[key] ?? (() => {}) });
  assert.equal(await f.run("share"), false);
  assert.equal(f.report.find(r => r.name === "commands").status, "FAIL");
  assert.equal(f.report.find(r => r.name === "commands.cleanup").status, "FAIL");
  assert.equal(f.report.at(-1).name, "restore");
});
