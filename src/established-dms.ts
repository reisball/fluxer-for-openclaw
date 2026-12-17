import { createHash } from "node:crypto";
import { lstatSync, renameSync } from "node:fs";
import { join } from "node:path";
import { loadJsonFile, saveJsonFile } from "openclaw/plugin-sdk/json-store";
import { resolveStateDir } from "openclaw/plugin-sdk/state-paths";
import { channel } from "./identity.ts";
import { isId, type Account } from "./channel.ts";

// One private SDK state file per native conversation: no transcript, token,
// mutable session/agent routing, or shared read-modify-write index.
export function establishedDms(account: Account, botId: string, onMigrationWarning: () => void = () => {}) {
  const root = join(resolveStateDir(), channel, "established-dms-v1");
  function directory(origin: string) {
    const scope = createHash("sha256").update(JSON.stringify([origin, account.accountId, botId])).digest("hex");
    return join(root, scope);
  }
  const dir = directory(new URL(account.origin).origin);
  const legacy = directory(account.origin);
  // Only the configured spelling identifies an old v1 directory. Move it once,
  // never fall back on reads: forgetting a conversation must be permanent.
  if (legacy !== dir && isId(botId)) {
    try {
      if (lstatSync(legacy, { throwIfNoEntry: false })?.isDirectory()) {
        if (lstatSync(dir, { throwIfNoEntry: false })) onMigrationWarning();
        else renameSync(legacy, dir);
      }
    } catch { onMigrationWarning(); }
  }
  function participant(target: string) {
    if (!isId(botId) || !isId(target)) return;
    const id = loadJsonFile(join(dir, target + ".json"));
    return isId(id) && id !== botId ? id : undefined;
  }
  return {
    participant,
    remember(target: string, senderId: string) {
      if (isId(botId) && isId(target) && isId(senderId) && senderId !== botId && participant(target) !== senderId) {
        saveJsonFile(join(dir, target + ".json"), senderId);
      }
    },
  };
}
