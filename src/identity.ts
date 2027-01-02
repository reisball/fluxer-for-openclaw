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

// A literal address constrains the turn, never grants access. For bare
// names use the longest known community suffix, before filtering rooms:
// a hidden Old Workshop/#project must not become Workshop/#project.
export function requestedRoom(body: string, communities: readonly string[] = []): string | false | undefined {
  const handles = new Set<string>();
  const address = /(?:^|[\s([<"'“„«\x60])(?:["„“«']([^"/\n“”»]+?)\/#([^"\s“”»]+)["“”»']|(?:["„“«']([^"/\n“”»]+?)["“”»']|([^\s/:#"'<>“„«(\x60]+))\s*\/\s*#([^\s/<>]+))/gu;
  for (const match of body.matchAll(address)) {
    const [, quoted, room, guild, bare, raw] = match;
    const name = room ?? raw.replace(/[.,!?:;)\]}'"”»“\x60]+$/u, "");
    if (!name) return false;
    let community = (quoted ?? guild ?? bare).toLowerCase();
    if (bare && communities.length) {
      const prefix = body.slice(0, match.index + match[0].indexOf("/")).trimEnd().toLowerCase();
      for (const label of communities) {
        const candidate = label.toLowerCase();
        if (candidate.length <= community.length || !prefix.endsWith(candidate)) continue;
        const before = prefix.at(-candidate.length - 1);
        if (!before || /[\s([<"'“„«\x60]/u.test(before)) community = candidate;
      }
    }
    handles.add(community + "/#" + name.toLowerCase());
    if (handles.size > 1) return false;
  }
  return handles.values().next().value;
}
