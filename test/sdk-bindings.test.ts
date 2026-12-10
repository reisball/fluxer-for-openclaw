import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { nativeFixture } from "./fixtures/sdk-bindings.mjs";

test("host fixture resolves the export, not the hash or the short alias", async t => {
  const root = await mkdtemp(join(tmpdir(), "fluxer-bindings-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "package.json"), JSON.stringify({ version: "fixture-sdk" }));
  const dist = join(root, "dist");
  await mkdir(dist);
  await writeFile(join(dist, "runtime-aaaaaaaa.mjs"), "const requested=17;export{requested as z};");
  await writeFile(join(dist, "runtime-bbbbbbbb.mjs"), "throw Error('wrong chunk');const other=2;export{other as z};");
  const bind = await nativeFixture(root);
  assert.equal(await bind("runtime", "requested"), 17);
  await assert.rejects(bind("runtime", "missing"), /fixture-sdk: expected one runtime export for missing/);
  await writeFile(join(dist, "runtime-cccccccc.mjs"), "const requested=18;export{requested as a};");
  await assert.rejects((await nativeFixture(root))("runtime", "requested"), /fixture-sdk: expected one runtime export for requested/);
});
