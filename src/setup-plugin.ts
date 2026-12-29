import { channel, channelDocsPath, displayName } from "./identity.ts";
import { describeAccount } from "./account-status.ts";
import {
  configurationError, defaultAccountId, listAccountIds, resolveChannelAccount, type Account,
} from "./channel.ts";
import { setupWizard } from "./setup-wizard.ts";

// The setup entry and the live channel must expose the same account semantics.
export const setupPlugin = {
  id: channel,
  meta: {
    id: channel, label: displayName, selectionLabel: displayName, docsPath: channelDocsPath,
    blurb: "Fluxer community messages and opt-in direct messages.",
  },
  capabilities: {
    chatTypes: ["channel", "direct"], media: true, reactions: true, polls: true, blockStreaming: false,
    // Keep provider audio-file output and let Fluxer validate and normalize it to WAV.
    tts: { voice: {
      synthesisTarget: "audio-file",
      audioFileFormats: ["wav", "mp3", "ogg", "opus", "webm", "m4a", "aac"],
      captionedFinalText: false,
    } },
  } as const,
  config: {
    listAccountIds,
    defaultAccountId,
    resolveAccount: resolveChannelAccount,
    isEnabled: (account: Account) => account.enabled,
    isConfigured: (account: Account) => !configurationError(account),
    unconfiguredReason: (account: Account) => describeAccount(account).stateReason ?? "",
    describeAccount,
  },
  setupWizard,
};
