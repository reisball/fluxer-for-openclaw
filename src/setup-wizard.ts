import { createRequire } from "node:module";
import type { ChannelSetupWizardAdapter, OpenClawConfig, SecretInput, WizardPrompter } from "openclaw/plugin-sdk/setup";
import { auditAccount, probeAccount, probeIdentity } from "./account-probe.ts";
import {
  acceptsAgentBinding, configurationError, isId, listAccountIds, resolveChannelAccount,
  type Account,
} from "./channel.ts";
import { behaviorOverrides } from "./behavior.ts";
import { listSetupChannels } from "./directory.ts";
import { channel, displayName, isNamedAccountId } from "./identity.ts";

type Context = Parameters<ChannelSetupWizardAdapter["configure"]>[0];
type Section = { enabled?: boolean; accounts?: Record<string, { token?: SecretInput }> };
const timeoutMs = 10_000;
const cloud = "https://fluxer.com";
const section = (cfg: OpenClawConfig) => (cfg.channels?.[channel] ?? {}) as Section;

// Do not catch the host's own cancellation or navigation signals. A local
// failure can skip just this channel when the interactive host permits it.
class SkipFluxer extends Error {}

async function cancel(ui: WizardPrompter, reason?: string): Promise<never> {
  if (reason) await ui.note(reason, "Fluxer setup stopped");
  throw new SkipFluxer();
}

async function stopSetup(ui: WizardPrompter, reason?: string): Promise<never> {
  const { WizardCancelledError } = await import("openclaw/plugin-sdk/setup");
  if (reason) await ui.note(reason, "Fluxer setup stopped");
  throw new WizardCancelledError();
}

function accountProblem(cfg: OpenClawConfig, id: string) {
  if (!isNamedAccountId(id)) return "Use 1–64 lowercase letters, digits, _ or -, starting with a letter or digit. Choose a non-reserved ID.";
  if (Object.hasOwn(section(cfg).accounts ?? {}, id) || cfg.bindings?.some(({ match }) =>
    match.channel === channel && match.accountId?.trim().toLowerCase() === id)) {
    return "This account ID already has an account or binding. Choose another ID.";
  }
}

function validOrigin(value: string) {
  try {
    const url = new URL(value);
    return /^https:\/\/[^/?#@\\\s]+\/?$/.test(value) && url.pathname === "/" && !url.username && !url.password;
  } catch {
    return false;
  }
}

// Display labels are untrusted; only numeric IDs participate in selection.
function label(value: string, token: string) {
  return value.replaceAll(token, "[hidden]").replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().slice(0, 100);
}

function parseIds(value: string) {
  return [...new Set(value.split(/[\s,]+/).filter(Boolean))];
}

async function askIds(ui: WizardPrompter, message: string, max = Infinity) {
  const validate = (value: string) => {
    const ids = parseIds(value);
    if (!ids.length || !ids.every(isId)) return "Enter numeric Fluxer IDs separated by commas.";
    if (ids.length > max) return "Too many IDs (maximum " + max + ").";
  };
  const input = await ui.text({ message, validate });
  const problem = validate(input);
  if (problem) return cancel(ui, problem);
  return parseIds(input);
}

async function chooseChannels(ui: WizardPrompter, account: Account, advanced: boolean) {
  const entries = await listSetupChannels(account).catch(() => []);
  const options = entries.map(({ id, handle }) => ({
    value: id, label: label(handle, account.token!) + " (" + id + ")",
  }));
  const manual = "manual";
  if (options.length) {
    options.push({ value: manual, label: "Enter numeric channel IDs instead" });
    const selection = advanced
      ? await ui.multiselect({ message: "Choose trusted text channels", options })
      : [await ui.select({ message: "Choose one trusted text channel", options })];
    if (!selection.includes(manual)) {
      if (!selection.length || selection.length > 256 || !selection.every(id => entries.some(e => e.id === id))) {
        return cancel(ui, "Select between 1 and 256 listed channels.");
      }
      return { ids: [...new Set(selection)], options };
    }
    if (selection.length !== 1) return cancel(ui, "Choose either listed channels or manual entry, not both.");
  } else {
    await ui.note("No writable text channels listed. You can enter IDs directly; each channel will still be checked.", "Fluxer");
  }
  const ids = await askIds(ui, advanced ? "Trusted text channel IDs" : "Trusted text channel ID", advanced ? 256 : 1);
  return { ids, options };
}

async function preferences(ui: WizardPrompter, advanced: boolean, ids: string[], forceAllowFrom: boolean) {
  const ask = (message: string, initialValue = false) => ui.confirm({ message, initialValue });
  const restrict = forceAllowFrom || (advanced && await ask("Limit channel access to specific human users?"));
  const senders = restrict ? await askIds(ui, "Allowed user IDs for all selected channels") : [];
  const requireMention = !advanced || await ask("Require a mention or a direct reply to the bot?", true);
  const allowFrom = advanced && await ask("Accept direct messages from specific users?")
    ? await askIds(ui, "Allowed inbound DM user IDs") : [];
  const outboundRecipients = advanced && await ask("Let the agent start DMs to specific users?")
    ? await askIds(ui, "Allowed outbound DM user IDs") : [];
  const mode = advanced ? await ui.select({
    message: "Live updates", initialValue: "off",
    options: [
      { value: "progress", label: "Working card" }, { value: "off", label: "Off" },
      { value: "partial", label: "Partial reply preview" }, { value: "block", label: "Block reply preview" },
    ],
  }) : "off";
  const menus = !advanced || await ask("Offer reaction menus for supported commands?", true);
  const transcript = advanced && await ask("Show OpenClaw voice note transcripts in chat?");
  return {
    senders,
    access: {
      channelIds: ids,
      ...(restrict && { channelAllowFrom: Object.fromEntries(ids.map(id => [id, senders])) }),
    },
    dm: { policy: allowFrom.length ? "allowlist" : "disabled", allowFrom, outboundRecipients },
    behavior: {
      requireMention, streaming: { mode }, reactionMenus: { enabled: menus },
      voiceNote: { showTranscript: transcript }, greetings: { communityJoin: { enabled: false } },
    },
  };
}

async function checkRoutes(cfg: OpenClawConfig, account: Account, targets: Map<string, string>, users: string[]) {
  const { resolveAgentRoute } = await import("openclaw/plugin-sdk/routing");
  const matches = (kind: "channel" | "direct", id: string, guildId?: string) => {
    const route = resolveAgentRoute({ cfg, channel, accountId: account.accountId, peer: { kind, id }, guildId });
    return acceptsAgentBinding(account, route) && route.agentId === account.agentId;
  };
  return Array.from(targets).every(([id, guild]) => matches("channel", id, guild)) &&
    users.every(id => matches("direct", id));
}

async function compareCredential(cfg: OpenClawConfig, key: string, value: SecretInput, resolved: string) {
  const previous = section(cfg).accounts?.[key]?.token;
  if (!previous) return "missing";
  if (typeof previous === "string") return previous.trim() === resolved.trim() ? "duplicate" : "different";
  if (typeof value !== "string" && previous.source === value.source &&
      previous.provider === value.provider && previous.id === value.id) return "duplicate";

  // The host may have moved a pasted token to its store since the previous setup.
  const { resolveConfiguredSecretInputString } = await import("openclaw/plugin-sdk/secret-input-runtime");
  const result = await resolveConfiguredSecretInputString({
    config: cfg, env: process.env, value: previous, path: "channels." + channel + ".accounts." + key + ".token",
  });
  const prior = result.value?.trim();
  if (!prior) return "unchecked";
  return prior === resolved.trim() ? "duplicate" : "different";
}

async function identify(ctx: Context, id: string, origin: string) {
  const { cfg, prompter: ui, options } = ctx;
  const { promptSingleChannelSecretInput } = await import("openclaw/plugin-sdk/setup");
  const existing = listAccountIds(cfg);
  const preferredEnvVar = existing.length ? "FLUXER_" + id.toUpperCase().replaceAll("-", "_") + "_BOT_TOKEN" : "FLUXER_BOT_TOKEN";
  const used = existing.some(key => {
    const token = section(cfg).accounts?.[key]?.token;
    return token && typeof token !== "string" && token.source === "env" && token.id === preferredEnvVar;
  });
  for (;;) {
    const credential = await promptSingleChannelSecretInput({
      cfg, prompter: ui, providerHint: channel, credentialLabel: "Fluxer bot token",
      secretInputMode: options?.secretInputMode, preferredEnvVar: used ? undefined : preferredEnvVar,
      accountConfigured: false, canUseEnv: false, hasConfigToken: false,
      envPrompt: "Use environment?", keepPrompt: "Keep existing token?", inputPrompt: "Fluxer bot token",
    });
    if (credential.action !== "set") return cancel(ui);
    const unchecked: string[] = [];
    for (const key of existing) {
      const prior = resolveChannelAccount(cfg, key);
      if (!validOrigin(prior.origin) || new URL(prior.origin).origin !== new URL(origin).origin) continue;
      const comparison = await compareCredential(cfg, key, credential.value, credential.resolvedValue);
      if (comparison === "unchecked") unchecked.push(key);
      if (comparison === "duplicate") {
        return cancel(ui, "These credentials are already used by another bot on this instance. Use a separate bot token.");
      }
    }
    const account = resolveChannelAccount({ channels: { [channel]: { accounts: {
      [id]: { enabled: true, origin, token: credential.resolvedValue },
    } } } }, id);
    const first = await probeAccount({ account, timeoutMs });
    if (first.ok) return { account, token: credential.value, bot: probeIdentity(first)!, unchecked };
    if (!("configured" in ctx) || (first.reason !== "unauthorized" && first.reason !== "invalid_token")) {
      return cancel(ui, first.error);
    }
    await ui.note(first.error, "Fluxer authentication");
    if (!await ui.confirm({ message: "Try a different bot credential?", initialValue: false })) return cancel(ui);
  }
}

async function isConfigured(cfg: OpenClawConfig) {
  const { hasConfiguredSecretInput } = await import("openclaw/plugin-sdk/setup");
  return listAccountIds(cfg).some(id => {
    const account = resolveChannelAccount(cfg, id);
    return account.enabled && hasConfiguredSecretInput(section(cfg).accounts?.[id]?.token) &&
      !configurationError({ ...account, token: "configured" });
  });
}

async function propose(ctx: Context) {
  const { cfg, prompter: ui, accountOverrides, options, forceAllowFrom } = ctx;
  const root = section(cfg);
  const active = listAccountIds(cfg).filter(key => resolveChannelAccount(cfg, key).enabled);
  if (root.enabled === false) return cancel(ui, "Fluxer is disabled. Review its settings before enabling it.");
  // A mismatch, not just configured=false, indicates that the host may
  // already have re-enabled configured bots. "skip" would persist that change.
  if ("configured" in ctx && ctx.configured === false && await isConfigured(cfg)) {
    return stopSetup(ui, "Review disabled Fluxer settings before enabling accounts manually." +
      " Accounts that would be active: " + active.join(", "));
  }
  const advanced = await ui.select({
    message: "Add a Fluxer bot", options: [
      { value: "quick", label: "Quick setup", hint: "One trusted channel, mention required, DMs off" },
      { value: "advanced", label: "Advanced setup", hint: "Channels, users, DMs, live updates, menus and voice notes" },
    ],
  }) === "advanced";
  const requested = accountOverrides[channel] ?? options?.accountIds?.[channel];
  const id = (await ui.text({
    message: "New Fluxer account ID", placeholder: "lab",
    initialValue: requested && !accountProblem(cfg, requested) ? requested : undefined,
    validate: value => accountProblem(cfg, value.trim()),
  })).trim();
  const problem = accountProblem(cfg, id);
  if (problem) return cancel(ui, problem);
  const host = await ui.select({
    message: "Fluxer instance", options: [
      { value: "cloud", label: "Fluxer Cloud (" + cloud + ")" }, { value: "custom", label: "Self-hosted" },
    ],
  });
  const origin = host === "cloud" ? cloud : (await ui.text({
    message: "HTTPS origin of your trusted Fluxer instance", placeholder: "https://fluxer.example.org",
    validate: value => validOrigin(value.trim()) ? undefined : "Use an HTTPS origin without a path, credentials or query.",
  })).trim().replace(/\/$/, "");
  if (!validOrigin(origin)) return cancel(ui, "Invalid Fluxer origin.");

  const { account, token, bot, unchecked } = await identify(ctx, id, origin);
  const identity = (bot.username ? label(bot.username, account.token!) + " " : "") + "(" + bot.id + ")";
  await ui.note(identity + " on " + origin, "Verified Fluxer bot");

  const { listAgentIds } = await import("openclaw/plugin-sdk/agent-runtime");
  const agents = listAgentIds(cfg);
  const agentId = await ui.select({ message: "Route this bot to which OpenClaw agent?",
    options: agents.map(value => ({ value, label: value })) });
  if (!agents.includes(agentId)) return cancel(ui, "Choose an existing OpenClaw agent.");
  const channels = await chooseChannels(ui, account, advanced);
  const { senders, access, dm, behavior } = await preferences(ui, advanced, channels.ids, forceAllowFrom);

  // Human prompts may outlive the original probe's shared deadline.
  const targetAccount = { ...account, channelIds: channels.ids, agentId };
  const probe = await probeAccount({ account: targetAccount, timeoutMs });
  if (!probe.ok) return cancel(ui, probe.error);
  if (probeIdentity(probe)?.id !== bot.id) return cancel(ui, "The bot identity changed during setup. Start again.");
  const targets = new Map<string, string>();
  const audit = await auditAccount({ account: targetAccount, probe, timeoutMs,
    onTarget: (channelId, guildId) => targets.set(channelId, guildId) });
  if (audit?.ok !== true || targets.size !== channels.ids.length) {
    return cancel(ui, audit?.ok === false
      ? "A selected text channel does not permit this bot to view and send messages."
      : "Could not verify every selected text channel. Check IDs and permissions or retry later with fewer channels.");
  }
  const entry = {
    enabled: true, origin, agentId, token, dm, behavior,
    access: { ...access, communityIds: [...new Set(targets.values())] },
  };
  const updated = { ...root, enabled: true, accounts: { ...root.accounts, [id]: entry } };
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const schema = createRequire(import.meta.url)("../openclaw.plugin.json").channelConfigs[channel].schema;
  if (!validateJsonSchemaValue({ schema, value: updated }).ok) {
    return cancel(ui, "The proposed Fluxer configuration is invalid. Check the existing accounts and settings.");
  }
  const next: OpenClawConfig = {
    ...cfg, channels: { ...cfg.channels, [channel]: updated },
    bindings: [...(cfg.bindings ?? []), { agentId, match: { channel, accountId: id } }],
  };
  const resolved = { ...resolveChannelAccount(next, id), token: account.token };
  if (configurationError(resolved) || !await checkRoutes(next, resolved, targets, [...dm.allowFrom, ...dm.outboundRecipients])) {
    return cancel(ui, "Account validation or routing failed. Check existing bindings for the selected agent and destinations.");
  }
  const dmOptions = behaviorOverrides(resolved.behaviorConfig, { direct: true, channelId: "" });
  const updates = (mode: string, menus: boolean, transcript: boolean) =>
    "updates: " + mode + "; reaction menus: " + (menus ? "on" : "off") +
    "; show voice note transcripts: " + (transcript ? "yes" : "no");
  await ui.note([
    "Account: " + id + " → " + agentId,
    "Bot: " + identity + " on " + origin,
    ...(active.length ? ["Other enabled accounts: " + active.join(", ")] : []),
    ...(unchecked.length ? ["Could not check for duplicate tokens on these accounts: " + unchecked.join(", ") +
      ". Verify that each bot has a separate token before continuing."] : []),
    ...(listAccountIds(cfg).length ? ["Multiple accounts: specify accountId for scheduled and explicit sends."] : []),
    ...channels.ids.map(key => "Community " + targets.get(key) + ": " + (channels.options.find(o => o.value === key)?.label ?? key)),
    "Channel users: " + (senders.join(", ") || "all humans who can post in these channels"),
    behavior.requireMention ? "Mention or direct reply required" : "No mention required",
    "Inbound DMs: " + (dm.allowFrom.join(", ") || "off"),
    "Start DMs to: " + (dm.outboundRecipients.join(", ") || "off"),
    "Channel " + updates(behavior.streaming.mode, behavior.reactionMenus.enabled, behavior.voiceNote.showTranscript),
    ...(dm.allowFrom.length || dm.outboundRecipients.length ? [
      "DM " + updates(dmOptions.streaming?.mode ?? "off", dmOptions.fluxer?.reactionMenus?.enabled ?? true,
        dmOptions.showVoiceTranscript ?? false),
    ] : []),
  ].join("\n"), "Review Fluxer access and routing");
  if (!await ui.confirm({ message: "Use this Fluxer account and binding?", initialValue: false })) return cancel(ui);
  return { cfg: next, accountId: id };
}

async function interactive(ctx: Context) {
  try {
    return await propose(ctx);
  } catch (error) {
    if (error instanceof SkipFluxer) return "skip" as const;
    throw error;
  }
}

export const setupWizard: ChannelSetupWizardAdapter = {
  channel,
  async getStatus({ cfg }) {
    const configured = await isConfigured(cfg);
    return { channel, configured, statusLines: [displayName + (configured ? ": configured" : ": not configured")] };
  },
  async configure(ctx) {
    const result = await interactive(ctx);
    return result === "skip" ? stopSetup(ctx.prompter) : result;
  },
  configureInteractive: interactive,
  configureWhenConfigured: interactive,
};
