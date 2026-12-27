import { defineSetupPluginEntry } from "openclaw/plugin-sdk/channel-core";
import { hasConfiguredSecretInput, type OpenClawConfig } from "openclaw/plugin-sdk/setup";
import { channel } from "./identity.ts";
import { setupPlugin } from "./setup-plugin.ts";

// Offline channel inspection may see the source config rather than a runtime
// snapshot. Never resolve a reference here or relax live startup validation.
const config = setupPlugin.config;
function resolveAccount(cfg: OpenClawConfig, id?: string | null) {
  const account = config.resolveAccount(cfg, id);
  const section = cfg.channels?.[channel] as { accounts?: Record<string, { token?: unknown }> } | undefined;
  const token = section?.accounts?.[account.accountId]?.token;
  return { ...account, referenced: !account.token && hasConfiguredSecretInput(token) };
}

function describeAccount(account: ReturnType<typeof resolveAccount>) {
  if (!account.referenced) {
    return { ...config.describeAccount(account), tokenStatus: account.token ? "available" as const : "missing" as const };
  }
  return {
    ...config.describeAccount({ ...account, token: "configured" }),
    tokenStatus: "configured_unavailable" as const,
  };
}

export default defineSetupPluginEntry({
  ...setupPlugin,
  config: {
    ...config, resolveAccount, describeAccount,
    inspectAccount: (cfg: OpenClawConfig, id?: string | null) => describeAccount(resolveAccount(cfg, id)),
    isConfigured: (account: ReturnType<typeof resolveAccount>) => describeAccount(account).configured,
    unconfiguredReason: (account: ReturnType<typeof resolveAccount>) => describeAccount(account).stateReason ?? "",
  },
});
