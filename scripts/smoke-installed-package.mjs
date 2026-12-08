// Exercise the native installer and loader, not a manually linked checkout.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

assert.ok(process.env.OPENCLAW_SDK_ROOT, "Set OPENCLAW_SDK_ROOT to the installed SDK package");
const sdk = realpathSync(process.env.OPENCLAW_SDK_ROOT);
const repo = fileURLToPath(new URL("../", import.meta.url));
const id = "fluxer-for-openclaw";
const profile = mkdtempSync(join(tmpdir(), "fluxer-installed-package-"));
try {
  const state = join(profile, "state");
  // No ambient credentials, production profile, workspace, or Gateway connection.
  const env = {
    PATH: process.env.PATH, HOME: profile, TMPDIR: profile,
    OPENCLAW_STATE_DIR: state, OPENCLAW_CONFIG_PATH: join(state, "openclaw.json"),
    OPENCLAW_GATEWAY_PORT: "1",
  };
  const options = { cwd: profile, env, encoding: "utf8", timeout: 240_000 };
  const [artifact] = JSON.parse(execFileSync("npm", [
    "pack", "--ignore-scripts", "--json", "--pack-destination", profile,
  ], { ...options, cwd: repo }));
  const cli = (...args) => execFileSync(process.execPath, [
    join(sdk, "openclaw.mjs"), "plugins", ...args,
  ], options);
  // --force confirms this locally built archive in a fresh, disposable profile.
  cli("install", join(profile, artifact.filename), "--force", "--accept-capabilities");
  const { plugin } = JSON.parse(cli("inspect", id, "--runtime", "--json"));
  const installed = resolve(state, "extensions", id);
  assert.equal(plugin.id, id);
  assert.equal(plugin.version, artifact.version);
  assert.equal(realpathSync(plugin.source), join(installed, "dist/index.js"));
  assert.equal(plugin.status, "loaded", plugin.error);
  assert.equal(plugin.imported, true);
  assert.deepEqual(plugin.channelIds, [id]);
  const { version } = JSON.parse(readFileSync(join(sdk, "package.json"), "utf8"));
  console.log(`Native install and runtime registration passed: ${artifact.filename}, OpenClaw ${version}, Node ${process.version}`);
} finally {
  rmSync(profile, { recursive: true, force: true });
}
