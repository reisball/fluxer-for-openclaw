import {
  collectSecretInputAssignment,
  createChannelSecretContract,
  isRecord,
} from "openclaw/plugin-sdk/channel-secret-basic-runtime";
import { channel as channelKey, isNamedAccountId } from "./identity.ts";

export const channelSecrets = createChannelSecretContract({
  channelKey,
  account: [{ path: "token", accountIdPathSegmentIndex: 3 }],
  collect({ channel, defaults, context }) {
    if (!isRecord(channel.accounts)) return;
    for (const [accountId, account] of Object.entries(channel.accounts)) {
      if (!isNamedAccountId(accountId) ||
          !isRecord(account) || !Object.hasOwn(account, "token")) continue;
      // The SDK's shared account surface treats root enabled as a master switch.
      // Fluxer named accounts are independent of the legacy root.
      collectSecretInputAssignment({
        value: account.token,
        path: `channels.${channelKey}.accounts.${accountId}.token`,
        expected: "string",
        defaults,
        context,
        active: account.enabled === true,
        inactiveReason: "Fluxer named account is not enabled.",
        owner: {
          ownerKind: "account",
          ownerId: `${channelKey}:${accountId}`,
          requiredForGateway: false,
          disposition: "isolate",
          contract: account,
        },
        apply: (resolved) => { account.token = resolved; },
      });
    }
  },
});

export const { secretTargetRegistryEntries, collectRuntimeConfigAssignments } = channelSecrets;
