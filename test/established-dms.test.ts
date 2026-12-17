import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
let peer = true;
try {
  import.meta.resolve("openclaw/plugin-sdk/json-store");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND" || process.env.OPENCLAW_SDK_ROOT) throw error;
  peer = false;
}
import { channel } from "../src/identity.ts";

test("admission survives restart only for the original instance/account/bot/conversation", { skip: !peer && "Requires an installed OpenClaw peer SDK" }, async t => {
  const { establishedDms } = await import("../src/established-dms.ts");
  const { resolveAccount } = await import("../src/channel.ts");
  const root = await mkdtemp(join(tmpdir(), "fluxer-known-dms-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const prior = process.env.OPENCLAW_STATE_DIR;
  process.env.OPENCLAW_STATE_DIR = root;
  t.after(() => {
    if (prior === undefined) delete process.env.OPENCLAW_STATE_DIR;
    else process.env.OPENCLAW_STATE_DIR = prior;
  });
  const account = { ...resolveAccount({}), origin: "https://a.invalid" };
  const open = (origin: string) => establishedDms({ ...account, origin }, "90");
  const db = establishedDms(account, "90");
  assert.equal(db.participant("22"), undefined);
  db.remember("22", "40");
  assert.equal(establishedDms(account, "90").participant("22"), "40");
  assert.equal(establishedDms(account, "91").participant("22"), undefined);
  assert.equal(establishedDms({ ...account, accountId: "other" }, "90").participant("22"), undefined);
  assert.equal(establishedDms({ ...account, origin: "https://b.invalid" }, "90").participant("22"), undefined);
  for (const origin of ["https://A.invalid", "https://a.invalid/", "https://a.invalid:443"]) {
    assert.equal(open(origin).participant("22"), "40", origin);
  }
  assert.equal(open("http://a.invalid").participant("22"), undefined);
  assert.equal(open("https://a.invalid:8443").participant("22"), undefined);
  assert.equal(db.participant("23"), undefined);
  const dir = join(root, channel, "established-dms-v1");
  const [scope] = await readdir(dir);
  const file = join(dir, scope, "22.json");
  assert.equal(JSON.parse(await readFile(file, "utf8")), "40");
  assert.equal((await stat(file)).mode & 0o077, 0);
  await writeFile(file, "{broken");
  assert.equal(db.participant("22"), undefined);
});

test("an upgrade preserves a known raw v1 spelling across subsequent origin changes", {
  skip: !peer && "Requires an installed OpenClaw peer SDK",
}, async t => {
  const { establishedDms } = await import("../src/established-dms.ts");
  const { resolveAccount } = await import("../src/channel.ts");
  const root = await mkdtemp(join(tmpdir(), "fluxer-old-dms-"));
  const prior = process.env.OPENCLAW_STATE_DIR;
  process.env.OPENCLAW_STATE_DIR = root;
  t.after(async () => {
    if (prior === undefined) delete process.env.OPENCLAW_STATE_DIR;
    else process.env.OPENCLAW_STATE_DIR = prior;
    await rm(root, { recursive: true, force: true });
  });
  const account = { ...resolveAccount({}), origin: "https://ExAmple.invalid:443/" };
  const old = createHash("sha256").update(JSON.stringify([account.origin, account.accountId, "90"])).digest("hex");
  const dir = join(root, channel, "established-dms-v1", old);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "22.json"), '"40"', { mode: 0o600 });
  assert.equal(establishedDms({ ...account, accountId: "other" }, "90").participant("22"), undefined);
  assert.equal(establishedDms(account, "91").participant("22"), undefined);
  const upgraded = establishedDms(account, "90");
  assert.equal(upgraded.participant("22"), "40");
  const canonical = { ...account, origin: "https://example.invalid" };
  assert.equal(establishedDms(canonical, "90").participant("22"), "40");
  upgraded.remember("23", "41");
  assert.equal(establishedDms(canonical, "90").participant("23"), "41");
  const [scope] = await readdir(join(root, channel, "established-dms-v1"));
  const file = join(root, channel, "established-dms-v1", scope, "22.json");
  assert.equal((await stat(file)).mode & 0o077, 0);
  await rm(file);
  assert.equal(establishedDms(account, "90").participant("22"), undefined);

  // Two pre-existing directories: do not overwrite or revive a forgotten record.
  await mkdir(dir);
  await writeFile(join(dir, "22.json"), '"40"');
  await writeFile(join(dir, "23.json"), '"42"');
  let warnings = 0;
  const conflict = establishedDms(account, "90", () => { warnings++; });
  assert.equal(warnings, 1);
  assert.equal(conflict.participant("22"), undefined);
  assert.equal(conflict.participant("23"), "41");
  assert.equal(await readFile(join(dir, "23.json"), "utf8"), '"42"');

  // An empty canonical directory still takes precedence over stale legacy data.
  await rm(join(root, channel, "established-dms-v1", scope, "23.json"));
  const empty = establishedDms(account, "90", () => { warnings++; });
  assert.equal(warnings, 2);
  assert.equal(empty.participant("22"), undefined);
  assert.equal(empty.participant("23"), undefined);
  assert.equal(await readFile(join(dir, "23.json"), "utf8"), '"42"');
});
