import { createHash } from "node:crypto";
import { join } from "node:path";
import { loadJsonFile, saveJsonFile } from "openclaw/plugin-sdk/json-store";
import { resolveStateDir } from "openclaw/plugin-sdk/state-paths";
import { channel } from "./identity.ts";
import { isId, type Account } from "./channel.ts";

// One private SDK state file per native conversation: no transcript, token,
// mutable session/agent routing, or shared read-modify-write index.
export function establishedDms(account: Account, botId: string) {
  const scope = createHash("sha256").update(JSON.stringify([account.origin, account.accountId, botId])).digest("hex");
  const dir = join(resolveStateDir(), channel, "established-dms-v1", scope);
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
