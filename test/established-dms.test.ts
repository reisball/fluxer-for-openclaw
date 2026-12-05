import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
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
  const db = establishedDms(account, "90");
  assert.equal(db.participant("22"), undefined);
  db.remember("22", "40");
  assert.equal(establishedDms(account, "90").participant("22"), "40");
  assert.equal(establishedDms(account, "91").participant("22"), undefined);
  assert.equal(establishedDms({ ...account, accountId: "other" }, "90").participant("22"), undefined);
  assert.equal(establishedDms({ ...account, origin: "https://b.invalid" }, "90").participant("22"), undefined);
  assert.equal(db.participant("23"), undefined);
  const dir = join(root, channel, "established-dms-v1");
  const [scope] = await readdir(dir);
  const file = join(dir, scope, "22.json");
  assert.equal(JSON.parse(await readFile(file, "utf8")), "40");
  assert.equal((await stat(file)).mode & 0o077, 0);
  await writeFile(file, "{broken");
  assert.equal(db.participant("22"), undefined);
});
