import type { ChannelPlugin } from "openclaw/plugin-sdk/channel-core";
import { behaviorCommunity, type ChannelMetadata } from "./behavior.ts";
import {
  acceptsChannel, acceptsCommunity, acceptsCommunitySender, configurationError, inboundBehavior,
  listAccountIds, resolveAccount, type Account,
} from "./channel.ts";
import { channel } from "./identity.ts";

const root = "channels." + channel;
const pathFor = (account: Account) => account.named ? root + ".accounts." + account.accountId : root;
const active = (account: Account) => account.enabled && !configurationError(account);

function communityScope(account: Account) {
  const guilds = account.guildId !== undefined ? [account.guildId].filter(id => acceptsCommunity(account, id))
    : account.guildIds;
  const rooms = account.channelId !== undefined ? [account.channelId]
    : account.channels && Object.keys(account.channels);
  // An absent entry adds no sender restriction. An empty entry blocks everyone.
  const admitted = rooms?.filter(id => account.channelAllowFrom?.[id]?.length !== 0);
  if (guilds?.length === 0 || admitted?.length === 0) return;
  const uncovered = !rooms || rooms.some(id => account.channelAllowFrom?.[id] === undefined);
  const broad = !guilds && !rooms && !Object.keys(account.channelAllowFrom ?? {}).length;
  return {
    guilds, admitted, broad,
    partial: !broad && uncovered && account.channelAllowFrom !== undefined,
    bots: !account.botRequireMention && account.botAllowFrom.some(bot =>
      !admitted || admitted.some(id => acceptsCommunitySender(account, id, bot))),
  };
}

const groupWarning = {
  detail: "No community, channel or human sender filter is set. Anyone able to post where the bot listens may satisfy its trigger.",
  remediation: "Limit guildIds or channels and set channelAllowFrom for each intended channel.",
};

// Use one representative for unlisted communities/rooms. No directory,
// channel visibility or membership lookup belongs in a configuration preview.
function mentionGuidance(account: Account, scope: NonNullable<ReturnType<typeof communityScope>>) {
  const config = account.behaviorConfig;
  const guilds = scope.guilds ?? [...Object.keys(config.communities ?? {}),
    ...(account.mentionFreePrivateChannelGuildIds ?? []), ""];
  const sources = new Set<string>();
  let conditional = false;
  for (const guildId of new Set(guilds)) {
    const community = behaviorCommunity(config, guildId);
    const rooms = scope.admitted ?? [...Object.keys(community?.rooms ?? {}).filter(id =>
      acceptsChannel(account, id) && account.channelAllowFrom?.[id]?.length !== 0), ""];
    const variants: ChannelMetadata[] = [];
    if (account.mentionFreePrivateChannels || community?.channelClasses?.privateText) {
      variants.push({ kind: "text", textVisibility: "private" });
    }
    if (community?.channelClasses?.text) variants.push({ kind: "text", textVisibility: "visible" });
    if (community?.channelClasses?.voice) variants.push({ kind: "voice" });
    // Categories override class rules. One example of each value is enough.
    for (const value of [true, false]) {
      const categoryId = Object.keys(community?.categories ?? {}).find(id =>
        community?.categories?.[id]?.behavior?.requireMention === value);
      if (categoryId) variants.push({ categoryId });
    }
    for (const channelId of rooms) {
      const room = { guildId, channelId };
      const { behavior, privateMode } = inboundBehavior(account, room, "unknown");
      const required = behavior.requireMention ?? account.requireMention;
      if (variants.some(metadata => {
        const visibility = metadata.textVisibility === "private" ? "private" : "unknown";
        const resolved = inboundBehavior(account, room, visibility, metadata).behavior;
        return (resolved.requireMention ?? account.requireMention) !== required;
      })) {
        conditional = true;
      } else if (!required) {
        if (community?.rooms?.[channelId]?.behavior?.requireMention === false) sources.add("room override in rooms.*.behavior.requireMention");
        else if (!privateMode && account.channels?.[channelId]?.requireMention === false) sources.add("channels.*.requireMention");
        else if (community?.behavior?.requireMention === false) sources.add("communities.*.behavior.requireMention");
        else if (config.account?.requireMention === false) sources.add("behavior.requireMention");
        else if (config.legacyAccount?.requireMention === false) sources.add("account requireMention");
        else if (config.defaults?.requireMention === false) sources.add("inherited shared behavior.requireMention");
        else sources.add("default behavior");
      }
    }
  }
  if (!sources.size && !conditional) return;
  const details = [];
  if (sources.size) details.push("A human message can trigger the bot without a mention (" + [...sources].join(", ") + ").");
  if (conditional) details.push("Whether a mention is required can depend on channelClasses, categories or mentionFreePrivateChannels. Review these overrides.");
  return pathFor(account) + ": " + details.join(" ") +
    " Set requireMention to true at the applicable scope or in the room's behavior. Use channelAllowFrom to restrict senders.";
}

export const doctor = {
  collectPreviewWarnings({ cfg, env }) {
    const warnings: string[] = [];
    for (const id of listAccountIds(cfg)) {
      const account = resolveAccount(cfg, env, id);
      if (!active(account)) continue;
      const scope = communityScope(account);
      if (!scope) continue;
      if (scope.broad) warnings.push(pathFor(account) + ": " + groupWarning.detail + " " + groupWarning.remediation);
      const guidance = mentionGuidance(account, scope);
      if (guidance) warnings.push(guidance);
    }
    return warnings;
  },
} satisfies NonNullable<ChannelPlugin<Account>["doctor"]>;

// Older Core versions lack resolveOpenGroupAccess. Remember only whether
// Core handled this resolved account, so the audit fallback never repeats it.
const nativeGroups = new WeakSet<Account>();

export const security = {
  resolveDmPolicy({ account }) {
    if (!active(account) || account.dmPolicy === "disabled") return null;
    // Core reports wildcard-only pairing/allowlist as locked. It also uses
    // this hook for pairing discovery, so never rewrite the policy to open.
    if (account.dmPolicy !== "open" && account.allowFrom.length > 0 &&
        account.allowFrom.every((id: string) => id === "*")) return null;
    const path = pathFor(account);
    return {
      policy: account.dmPolicy, allowFrom: account.allowFrom, policyPath: path + ".dmPolicy",
      allowFromPath: path + ".", approveHint: "Review pending pairing requests in OpenClaw.",
    };
  },
  dmRouting: {
    // Match scopeDirectRoute. A shared main session is split per sender at ingress.
    resolveDmScope({ account, cfg }) {
      return account.named || cfg.session?.dmScope === "main" ? "per-account-channel-peer" : undefined;
    },
  },
  resolveOpenGroupAccess({ account }) {
    if (!active(account) || !communityScope(account)?.broad) return null;
    nativeGroups.add(account);
    return groupWarning;
  },
  collectAuditFindings({ account }) {
    if (nativeGroups.has(account) || !active(account) || !communityScope(account)?.broad) return [];
    return [{
      checkId: root + ".group.open", severity: "warn", title: "Fluxer group sender access is open",
      detail: pathFor(account) + ": " + groupWarning.detail, remediation: groupWarning.remediation,
    }];
  },
  // Also called by Doctor. Keep these separate from preview-only guidance.
  collectWarnings({ account }) {
    if (!active(account)) return [];
    const path = pathFor(account);
    const warnings = [];
    if (["pairing", "allowlist"].includes(account.dmPolicy) && account.allowFrom.includes("*")) {
      warnings.push({
        checkId: root + ".dm.open", severity: "critical" as const, title: "Fluxer DM wildcard admits unknown senders",
        detail: path + ".allowFrom includes '*' even though dmPolicy is " + account.dmPolicy + ". Anyone can pass the DM sender check.",
        remediation: "Remove '*' from allowFrom. Keep explicit user IDs for allowlist or use pairing without the wildcard.",
      });
    }
    const scope = communityScope(account);
    if (scope?.partial) warnings.push({
      checkId: root + ".group.partial", severity: "warn" as const, title: "Fluxer sender rules cover only listed channels",
      detail: path + ".channelAllowFrom leaves other permitted channels without a human sender restriction.",
      remediation: "Narrow channels or add a channelAllowFrom entry for each intended channel. An empty list blocks all senders there.",
    });
    if (scope?.bots) warnings.push({
      checkId: root + ".group.bot_mentions", severity: "warn" as const, title: "Fluxer bots can trigger replies without a mention",
      detail: path + ".botRequireMention is false and an allowed bot can pass the channel sender rules.",
      remediation: "Set botRequireMention to true or narrow botAllowFrom and channelAllowFrom.",
    });
    return warnings;
  },
} satisfies NonNullable<ChannelPlugin<Account>["security"]>;
