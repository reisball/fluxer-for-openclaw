export const channel = "fluxer-for-openclaw";
export const displayName = "Fluxer for OpenClaw";
export const channelDocsPath = "/channels/"+channel;
export const targetPrefix = channel + ":";

// Only strip the channel marker. Callers decide whether to fold case or allow bare names.
export function channelNameFromHandle(input: string) {
  return input.startsWith("#") ? input.slice(1) : undefined;
}

export const accountId = "default";
// Keep the manifest pattern aligned with the SDK’s reserved object keys.
export const isNamedAccountId = (id: string) =>
  typeof id === "string" && /^(?!(?:default|constructor|prototype)$)[a-z0-9][a-z0-9_-]{0,63}$/.test(id);
