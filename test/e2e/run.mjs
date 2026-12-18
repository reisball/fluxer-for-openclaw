import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { cases } from "./cases.mjs";
import { Blocked, requireReady } from "./client.mjs";
import { share } from "./share.mjs";

const voice = ["commands", "natural", "autoJoin", "tabLoss", "empty"];
const chat = ["echo", "cards", "off", "disabled", "dm", "directMenu", "think", "reasoning", "model", "verbose"];
export const suites = {
  smoke: ["echo"], chat, preview: ["partial", "block"], share: voice, approvals: ["approvals"],
  full: [...chat, "partial", "block", ...voice, "approvals"],
};

async function checked(env, sha) {
  requireReady(await env.installed() === sha);
}

export async function execute(env, suite, archive, sha, record) {
  requireReady(Object.hasOwn(suites, suite) && /^[a-f0-9]{64}$/.test(sha));
  const order = suites[suite];
  let failed = false;
  async function step(name, work) {
    const start = Date.now();
    let status = "PASS", evidence = {};
    try {
      evidence = await work() ?? {};
    } catch (error) {
      status = error instanceof Blocked ? "BLOCKED" : "FAIL";
      failed = true;
    }
    const safe = {};
    for (const k of ["input", "reply", "confirmation", "frames", "prefixes", "decisions"]) {
      if (/^\d{1,20}$/.test(String(evidence[k]))) safe[k] = String(evidence[k]);
    }
    await record({ name, status, ms: Date.now() - start, ...safe });
  }
  await step("preflight", async () => {
    requireReady(["start", "restore", "installed", "open", "verify", "author", "ready"]
      .every(key => typeof env[key] === "function"));
    if (order.includes("cards") || order.includes("off")) requireReady(typeof env.sessionStatusCalls === "function");
    if (order.includes("approvals")) {
      requireReady(env.inert?.isolated === true &&
        ["create", "bound", "decisions"].every(k => typeof env.inert[k] === "function"));
    }
    if (order.includes("commands")) {
      requireReady(["cleanup", "ready", "trace", "state", "tabs", "source", "closeSource", "presence",
        "watch", "waitColor", "denied", "defaultPolicy", "emptyStopMs"].every(k => typeof env.voice?.[k] === "function"));
    }
    if (order.includes("verbose")) requireReady(typeof env.numbers === "function");
    if (order.includes("verbose") || order.includes("approvals")) requireReady(typeof env.reaction === "function");
    if (order.includes("partial")) requireReady(typeof env.replyTarget === "function");
    if (suite !== "approvals") requireReady(typeof env.botOption === "function");
    requireReady(await env.ready(suite) === true);
  });
  const prepared = !failed;
  try {
    if (prepared) await step("start", async () => {
      await env.start(archive, sha);
      await checked(env, sha);
    });
    for (const name of order) {
      if (failed) {
        await record({ name, status: "BLOCKED" });
        continue;
      }
      let cleanup = false;
      try {
        await step(name, async () => {
          await checked(env, sha);
          cleanup = voice.includes(name);
          const evidence = cleanup ? await share(env, name) : await cases[name](env);
          await checked(env, sha);
          return evidence;
        });
      } finally {
        if (cleanup) await step(name + ".cleanup", async () => {
          if (await env.voice.cleanup() !== true) throw new Error("Unconfirmed voice cleanup");
        });
      }
    }
  } finally {
    if (prepared) await step("restore", async () => {
      if (await env.restore() !== true) throw new Error("Unconfirmed restore");
    });
  }
  return !failed;
}

export async function main(args) {
  const [flag, suite, adapter, archive, report] = args;
  if (args.length !== 5 || flag !== "--live" || !Object.hasOwn(suites, suite) ||
      ![adapter, archive, report].every(isAbsolute) || process.env.CI) {
    console.error("Usage outside CI: --live smoke|chat|preview|share|approvals|full /adapter.mjs /candidate.tgz /new-report.jsonl");
    return 2;
  }
  const output = await open(report, "wx", 0o600);
  try {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(archive)) hash.update(chunk);
    const sha = hash.digest("hex");
    const record = async row => {
      await output.writeFile(JSON.stringify({ utc: new Date().toISOString(), suite, sha, ...row }) + "\n");
      await output.sync();
      console.log(row.name, row.status);
    };
    const env = (await import(pathToFileURL(adapter).href)).default;
    const ok = await execute(env, suite, archive, sha, record);
    await record({ name: "result", status: ok ? "PASS" : "FAIL" });
    return ok ? 0 : 1;
  } finally {
    await output.close();
  }
}

if (import.meta.main) {
  try { process.exitCode = await main(process.argv.slice(2)); }
  catch {
    console.error("Acceptance interrupted: inspect private setup, report and cleanup before retry.");
    process.exitCode = 2;
  }
}
