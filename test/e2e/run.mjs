import { open, readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { cases, MissingToolEvidence } from "./cases.mjs";
import { Blocked, requireReady } from "./client.mjs";
import { browserAdapter, validate } from "./adapter.mjs";
import { InvalidSample } from "./preview.mjs";
import { plan } from "./impact.mjs";

export const suites = {
  off: ["off"], question: ["question"], media: ["media"],
  smoke: ["echo"],
  chat: ["echo", "cards", "off", "disabled", "dm", "dmCards", "directMenu", "think", "reasoning", "model", "verbose"],
  preview: ["partial", "block"],
};

export async function run(env, suite, record, checks = cases) {
  requireReady(Object.hasOwn(suites, suite) && await env.ready(suite) === true);
  let result = "PASS";
  try {
    await env.inspect();
    for (const name of suites[suite]) {
      const start = Date.now();
      let status = "PASS", data, missing = false, step, invalidSample = false, paragraph;
      try {
        data = await checks[name](env);
      } catch (error) {
        step = error.qaStep;
        invalidSample = error instanceof InvalidSample;
        if (invalidSample) paragraph = error.paragraph;
        missing = error instanceof MissingToolEvidence;
        if (missing) data = error;
        status = error instanceof Blocked ? "BLOCKED" : "FAIL";
        result = status;
      }
      const safe = missing ? { step: "tool-evidence" } : {};
      if (suite === "preview" && ["gated", "growing"].includes(env.previewExpectation))
        safe.expectation = env.previewExpectation;
      if (missing && name === "off" && /^QA[0-9a-f]{12}$/.test(data.nonce)) safe.nonce = data.nonce;
      for (const key of ["input", "reply", "confirmation", "prefixes"]) {
        if (/^\d{1,20}$/.test(String(data?.[key]))) safe[key] = String(data[key]);
      }
      if (["send-reload", "reply-target", "author-and-id", "preview-evidence", "fixture-count",
        "fixture-marker", "fixture-text", "preview-prefix", "preview-tool", "preview-final",
        "preview-growth", "preview-early-text", "partial-boundary", "block-boundary"].includes(step)) safe.step = step;
      if (Number.isInteger(paragraph) && paragraph >= 1 && paragraph <= 8) safe.paragraph = paragraph;
      await record({ name, status, ms: Date.now() - start, ...safe });
      if (status !== "PASS" && !missing && !invalidSample) break;
    }
  } finally { await env.close(); }
  await record({ name: "result", status: result });
  return result === "PASS" ? 0 : result === "BLOCKED" ? 2 : 1;
}

function proxyOptions() {
  if (!process.env.QA_PROXY) return;
  const u = new URL(process.env.QA_PROXY);
  requireReady(["http:", "https:"].includes(u.protocol));
  return { server: u.origin, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) };
}

export async function main(args) {
  if (args.length === 1 && args[0] === "plan") {
    console.log(JSON.stringify(plan(), null, 2));
    return 0;
  }
  const [flag, suite, path, state, report] = args;
  if (args.length !== 5 || flag !== "--live" || process.env.CI ||
      !(suite === "extended" || suite === "changed" || Object.hasOwn(suites, suite)) || ![path, state, report].every(isAbsolute)) {
    console.error("Usage: plan | --live smoke|chat|preview|question|media|off|extended|changed /config.json /state.json /new-report.jsonl");
    return 2;
  }
  const selection = suite === "changed" ? plan() : { run: suite === "extended" ? ["chat", "preview", "question", "media"] : [suite], pending: [] };
  if (suite === "changed") console.log(JSON.stringify(selection, null, 2));
  const config = JSON.parse(await readFile(path, "utf8"));
  for (const group of selection.run) validate(config, group);
  const { chromium } = await import("playwright-core");
  const out = await open(report, "wx", 0o600);
  try {
    const record = async row => {
      await out.writeFile(JSON.stringify({ utc: new Date().toISOString(), suite, buildVerified: false, ...row }) + "\n");
      await out.sync();
      console.log([row.name, row.status, row.step, row.paragraph].filter(Boolean).join(" "));
    };
    let code = selection.pending.length ? 2 : 0;
    if (suite === "changed") {
      const { release, base, tip, run, pending } = selection;
      await record({ name: "plan", status: pending.length ? "BLOCKED" : "PASS", release, base, tip, run, pending });
    }
    for (const group of selection.run) {
      const env = browserAdapter(chromium, config, state, proxyOptions());
      const status = await run(env, group, row => row.name === "result" ? undefined : record({ group, ...row }));
      if (status !== 0) {
        code = status;
        if (suite !== "extended" || status !== 2) break;
      }
    }
    await record({ name: "result", status: ["PASS", "FAIL", "BLOCKED"][code] });
    return code;
  } finally { await out.close(); }
}

if (import.meta.main) {
  try { process.exitCode = await main(process.argv.slice(2)); }
  catch {
    console.error("QA interrupted. Check release refs, configuration, browser setup, drafts and report before retrying.");
    process.exitCode = 2;
  }
}
