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

// A literal address is a constraint, never permission to send. Don't infer
// intent from prose, quoted history or a previous turn. Quote the full handle
// for communities with spaces. Multiple different handles need clarification.
export function requestedRoom(body: string): string | false | undefined {
  const handles = new Set<string>();
  const address = /(?:^|[\s([<"'“„«\x60])(?:["„“«]([^"/\n“”»]+?)\/#([^"\s“”»]+)["“”»]|([^\s/:#"'<>“„«(\x60]+)\s*\/\s*#([^\s/<>]+))/gu;
  for (const [, quoted, room, community, raw] of body.matchAll(address)) {
    const name = room ?? raw.replace(/[.,!?:;)\]}'"”»“\x60]+$/u, "");
    if (!name) return false;
    handles.add(((quoted ?? community) + "/#" + name).toLowerCase());
    if (handles.size > 1) return false;
  }
  return handles.values().next().value;
}
