import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const temp = mkdtempSync(join(tmpdir(), "openclaw-fluxer-pack-"));
try {
  const [result] = JSON.parse(execFileSync("npm", ["pack", "--json", "--pack-destination", temp], { encoding: "utf8" }));
  const members = result.files.map(({ path }) => path).sort();
  assert.deepEqual(members, ["README.md", "dist/index.js", "docs/setup.md", "openclaw.plugin.json", "package.json"]);
  const archive = join(temp, result.filename);
  const read = (path) => execFileSync("tar", ["-xOf", archive, "package/" + path], { encoding: "utf8" });
  const manifest = JSON.parse(read("openclaw.plugin.json"));
  const pkg = JSON.parse(read("package.json"));
  assert.deepEqual(manifest.channels, ["fluxer"]);
  assert.equal(manifest.id, pkg.openclaw.channel.id);
  assert.deepEqual(pkg.openclaw.extensions, ["./dist/index.js"]);
  const cfg = manifest.channelConfigs.fluxer;
  assert.equal(cfg.schema.additionalProperties, false);
  assert.deepEqual(cfg.schema.allOf[0].then.required, ["origin", "guildId", "agentId"]);
  assert.ok(Object.hasOwn(cfg.uiHints, "botAllowFrom"));
  assert.ok(Object.hasOwn(cfg.schema.properties, "requireMention"));
  assert.ok(!Object.hasOwn(cfg.schema.properties, "token"));
  assert.deepEqual(cfg.schema.properties.statusCard, {
    type: "string", enum: ["off", "plain", "icons", "detailed"], default: "off",
  });
  assert.deepEqual(cfg.schema.properties.statusCardSummary, { type: "boolean", default: true });
  assert.deepEqual(cfg.schema.properties.statusCardSummaryPlacement, {
    type: "string", enum: ["reply", "append"], default: "append",
  });
  assert.ok(cfg.uiHints.statusCardSummaryPlacement.help);
  assert.deepEqual(cfg.schema.properties.statusCardRecap, { type: "boolean", default: false });
  assert.deepEqual(cfg.schema.properties.statusCardMaxToolRows, { type: "integer", minimum: 1, maximum: 12, default: 5 });
  assert.ok(cfg.uiHints.statusCard.help && cfg.uiHints.statusCardSummary.help && cfg.uiHints.statusCardRecap.help && cfg.uiHints.statusCardMaxToolRows.help);
  assert.match(read("dist/index.js"), /openclaw\/plugin-sdk\/channel-core/);
  assert.match(read("dist/index.js"), /openclaw\/plugin-sdk\/media-understanding-runtime/);
  assert.match(read("dist/index.js"), /openclaw\/plugin-sdk\/outbound-media/);
  assert.match(read("dist/index.js"), /openclaw\/plugin-sdk\/channel-outbound/);
  if (process.env.OPENCLAW_SDK_ROOT) {
    execFileSync("tar", ["-xf", archive, "-C", temp]);
    const staged = join(temp, "package");
    const deps = join(staged, "node_modules");
    mkdirSync(deps);
    symlinkSync(resolve("node_modules/@fluxerjs"), join(deps, "@fluxerjs"), "dir");
    symlinkSync(resolve(process.env.OPENCLAW_SDK_ROOT), join(deps, "openclaw"), "dir");
    execFileSync(process.execPath, ["scripts/smoke-outbound-voice.mjs", staged, join(temp, "state")], { stdio: "inherit" });
  }
  console.log(`Package verified: ${result.filename} (${result.integrity})`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
