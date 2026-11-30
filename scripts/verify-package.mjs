import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
  assert.match(read("dist/index.js"), /openclaw\/plugin-sdk\/channel-core/);
  assert.match(read("dist/index.js"), /openclaw\/plugin-sdk\/media-understanding-runtime/);
  console.log(`Package verified: ${result.filename} (${result.integrity})`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
