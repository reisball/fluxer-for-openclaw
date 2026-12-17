import type { ChannelPlugin } from "openclaw/plugin-sdk/channel-core";
import {
  buildComputedAccountStatusSnapshot, collectIssuesForEnabledAccounts, standardNotConfiguredIssue,
} from "openclaw/plugin-sdk/status-helpers";
import { configurationProblems } from "./account-errors.ts";
import { auditAccount, probeAccount, probeIssues, type Audit, type Probe } from "./account-probe.ts";
import { configurationError, type Account } from "./channel.ts";
import { accountId, channel } from "./identity.ts";

const problems = Object.values(configurationProblems);

export function describeAccount(account: Account) {
  const reason = configurationError(account);
  return {
    accountId: account.accountId, enabled: account.enabled, configured: !reason,
    ...(account.enabled && reason && { stateReason: reason }),
  };
}

export const accountStatus = {
  defaultRuntime: { accountId, running: false, connected: false },
  probeAccount,
  auditAccount,
  buildAccountSnapshot({ account, runtime, probe, audit }) {
    const description = describeAccount(account);
    const snapshot = buildComputedAccountStatusSnapshot({
      ...description, probe, runtime: description.enabled && description.configured ? runtime : undefined,
    });
    // The SDK helper supplies a generic state reason. Keep the specific one
    // for callers that inspect the adapter directly, before Core applies config.
    return { ...snapshot, ...description, ...(audit && { audit }) };
  },
  collectStatusIssues(accounts) {
    return collectIssuesForEnabledAccounts({
      accounts,
      readAccount: account => account,
      collectIssues({ account, accountId, issues }) {
        if (account.configured === true) return probeIssues(account, accountId, issues);
        if (account.configured !== false) return;
        const problem = problems.find(item => item.message === account.stateReason);
        if (!problem) return;
        const issue = { channel, accountId, ...problem };
        issues.push(problem === configurationProblems.defaultToken || problem === configurationProblems.namedToken
          ? standardNotConfiguredIssue(issue) : { ...issue, kind: "config" });
      },
    });
  },
} satisfies NonNullable<ChannelPlugin<Account, Probe, Audit | undefined>["status"]>;
