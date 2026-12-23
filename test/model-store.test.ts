import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const sdk = { skip: !process.env.OPENCLAW_SDK_ROOT && "Requires a pinned OpenClaw SDK" };

function runFixture(scenario: string, phases: string[]) {
  assert.equal(realpathSync(new URL("../node_modules/openclaw", import.meta.url)), realpathSync(process.env.OPENCLAW_SDK_ROOT!));
  const home = mkdtempSync(join(tmpdir(), "fluxer-model-"));
  try {
    for (const phase of phases) {
      execFileSync(process.execPath, [fileURLToPath(new URL("./fixtures/model-store.ts", import.meta.url)), phase, scenario], {
        cwd: home, env: { HOME: home, TMPDIR: home, OPENCLAW_STATE_DIR: join(home, "state"), PATH: process.env.PATH },
        stdio: "inherit", timeout: 90000,
      });
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
}

for (const scope of ["channel", "direct"]) {
  test(`a /model reaction persists the selected model across SDK processes (${scope})`, sdk,
    () => runFixture(scope, ["select", "reopen"]));
}

for (const name of ["model", "think", "reasoning", "verbose"]) {
  test(`/${name} as the first command in a new community text channel`, sdk, () => runFixture(name, ["fresh"]));
}
