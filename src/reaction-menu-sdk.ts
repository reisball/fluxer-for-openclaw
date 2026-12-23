import { channel, targetPrefix } from "./identity.ts";
import type { ReactionEngine } from "./reaction-engine.ts";
import {
  createLogger, dispatchFluxerMenuSelection, readFluxerCommandSession, recheckFluxerMenu, resolveAccount, textChunkLimit,
  type FluxerMenuRequest,
} from "./channel.ts";
import { createReactionMenuController, sameMenuSession, type MenuCommand, type MenuSource, type MenuStage } from "./reaction-menu-controller.ts";
import type { MenuChoice, MenuOwner } from "./reaction-menu.ts";
import type { FluxerReaction, Transport } from "./transport.ts";

type Config = Parameters<typeof import("openclaw/plugin-sdk/models-provider-runtime").buildPreparedModelsProviderData>[0];
type Entry = NonNullable<Awaited<ReturnType<typeof readFluxerCommandSession>>>;
type Interaction = { opening: FluxerMenuRequest } | { reaction: FluxerReaction; expected: MenuOwner };

class CatalogUnavailable extends Error {}

async function prepareModels(cfg: Config, agentId: string, entry: Entry) {
  const { buildPreparedModelsProviderData } = await import("openclaw/plugin-sdk/models-provider-runtime");
  let models;
  try {
    models = await buildPreparedModelsProviderData(cfg, agentId, { sessionEntry: entry, workspaceDir: entry.spawnedWorkspaceDir });
  } catch (cause) {
    throw new CatalogUnavailable("Model catalog is unavailable", { cause });
  }
  if (models.isCurrent?.() === false) throw new CatalogUnavailable("Model catalog changed");
  return models;
}

async function prepareSetting(cfg: Config, agentId: string, sessionKey: string, entry: Entry, name: Exclude<MenuCommand, "model">) {
  const sdk = await import("openclaw/plugin-sdk/command-auth-native");
  const command = sdk.findCommandByNativeName(name);
  if (!command || command.key !== name) return;
  let modelContext: Pick<Parameters<typeof sdk.resolveCommandArgMenuAsync>[0], "provider" | "model" | "agentRuntime" | "catalog"> = {};
  if (name === "think") {
    // Let native text resolution handle nonlocal model routing instead of guessing its tiers.
    if (entry.parentSessionKey || cfg.channels?.modelByChannel || entry.modelOverrideSource === "auto") return;
    const { resolveSessionModelRef } = await import("openclaw/plugin-sdk/model-session-runtime");
    const ref = resolveSessionModelRef(cfg, entry, agentId);
    if (!ref) return;
    const { modelCatalog } = await prepareModels(cfg, agentId, entry);
    const row = modelCatalog.find(item => item.provider === ref.provider && item.id === ref.model);
    modelContext = {
      ...ref, catalog: row ? modelCatalog : undefined,
      agentRuntime: sdk.resolveEffectiveAgentRuntime({
        cfg, agentId, sessionKey, sessionEntry: entry, provider: ref.provider, modelId: ref.model,
        modelApi: row?.api, modelBaseUrl: row?.baseUrl,
      }),
    };
  }
  const menu = await sdk.resolveCommandArgMenuAsync({ cfg, command, session: { agentId, sessionKey }, ...modelContext });
  if (!menu?.choices.length) return;
  const level = name === "think" ? entry.thinkingLevel :
    name === "reasoning" ? entry.reasoningLevel : entry.verboseLevel;
  return {
    choices: menu.choices,
    title: menu.title ? sdk.formatCommandArgMenuTitle({ command, menu }) :
      [`Choose a level for /${name}`, level && `Current ${name === "think" ? "thinking" : name} level: ${level}`]
        .filter(Boolean).join("\n"),
    text(value: string) {
      return sdk.buildCommandTextFromArgs(command, { values: { [menu.arg.name]: value } });
    },
  };
}

export function createFluxerReactionMenus(ctx: any, transport: Transport, log: ReturnType<typeof createLogger>, engine: ReactionEngine) {
  async function currentContext() {
    const { getRuntimeConfigSnapshot } = await import("openclaw/plugin-sdk/runtime-config-snapshot");
    const cfg = getRuntimeConfigSnapshot() ?? ctx.cfg;
    const account = resolveAccount(cfg, process.env, ctx.account.accountId);
    // Keep the account's launch identity and stop using the menu if its routing scope changed.
    if (!account.enabled || JSON.stringify(account.guildIds) !== JSON.stringify(ctx.account.guildIds) ||
        account.agentId !== ctx.account.agentId || account.origin !== ctx.account.origin ||
        account.token !== ctx.account.token) return;
    return { ...ctx, cfg, account };
  }

  // Only an admitted opening command may initialize a channel. A click on a
  // stale menu must never recreate its session. Let Core own session identity
  // and merge metadata if another inbound turn won the race.
  async function openChannelSession(active: NonNullable<Awaited<ReturnType<typeof currentContext>>>, request: FluxerMenuRequest) {
    const { message, route, assertAuthorizedCurrent } = request;
    if (!route.sessionKey || message.scope === "direct" || message.thread || transport.signal.aborted) return;
    const { recordSessionMetaFromInbound, resolveStorePath } = await import("openclaw/plugin-sdk/session-store-runtime");
    const address = targetPrefix + message.channelId;
    const assertCommitAllowed = () => {
      transport.signal.throwIfAborted();
      assertAuthorizedCurrent();
    };
    assertCommitAllowed();
    const recorded = await recordSessionMetaFromInbound({
      storePath: resolveStorePath(active.cfg.session?.store, { agentId: route.agentId }),
      sessionKey: route.sessionKey, createIfMissing: true, assertCommitAllowed,
      ctx: {
        Provider: channel, Surface: channel, OriginatingChannel: channel, AccountId: active.account.accountId,
        ChatType: "channel", From: address, To: address, OriginatingTo: address,
        SenderId: request.commandSenderId, NativeChannelId: message.channelId, GroupSpace: message.guildId,
      },
    });
    if (!recorded?.sessionId || transport.signal.aborted) return;
    const entry = await readFluxerCommandSession(active, route);
    if (entry?.sessionId === recorded.sessionId && entry.lifecycleRevision === recorded.lifecycleRevision) return entry;
  }

  async function authorizedTarget(source: MenuSource, stage: MenuStage, interaction: Interaction) {
    const active = await currentContext();
    if (!active || transport.signal.aborted) return;
    let prepared;
    if ("opening" in interaction) {
      prepared = interaction.opening;
    } else {
      prepared = await recheckFluxerMenu(active, transport, interaction.reaction, interaction.expected, stage.command);
    }
    if (!prepared) return;
    const { route, assertAuthorizedCurrent } = prepared;
    let entry = await readFluxerCommandSession(active, route);
    if (entry === undefined && "opening" in interaction) entry = await openChannelSession(active, interaction.opening);
    if (!entry?.sessionId || transport.signal.aborted) return;
    const owner = {
      scope: prepared.message.scope,
      channelId: source.channelId, userId: source.userId, sessionKey: route.sessionKey,
      sessionId: entry.sessionId, lifecycleRevision: entry.lifecycleRevision,
    };
    if ("expected" in interaction && !sameMenuSession(owner, interaction.expected)) return;
    if ("opening" in interaction && active.cfg !== ctx.cfg) {
      // The original message already passed inbound admission; corroborate its
      // authority against the current SDK snapshot before showing the menu.
      const current = await recheckFluxerMenu(active, transport, {
        messageId: source.messageId, channelId: source.channelId, userId: source.userId,
        guildId: source.guildId, emoji: "",
      }, owner, stage.command);
      if (!current) return;
      return { active, entry, owner, route: current.route, assertAuthorizedCurrent: current.assertAuthorizedCurrent };
    }
    assertAuthorizedCurrent();
    return { active, entry, owner, route, assertAuthorizedCurrent };
  }

  // Share one SDK planner across pages and the final reply. The reaction's
  // message ID still identifies the bot menu for admission and dispatch.
  async function sendMenu(source: MenuSource, text: string) {
    const plan = source.menuReply?.plan;
    const id = await transport.send(source.channelId, text, plan?.peek());
    plan?.markSent();
    return id;
  }

  const controller = createReactionMenuController<FluxerMenuRequest>({
    signal: transport.signal,
    engine,
    async resolve(source, stage, interaction) {
      const result = await authorizedTarget(source, stage, interaction);
      if (!result) return;
      const { active, entry, owner, route, assertAuthorizedCurrent } = result;
      let title, notice;
      let choices: readonly MenuChoice<string>[] | undefined;
      if (stage.command === "model") {
        if (entry.modelSelectionLocked) return;
        const models = await prepareModels(active.cfg, route.agentId, entry);
        const { resolveSessionModelRef } = await import("openclaw/plugin-sdk/model-session-runtime");
        const current = resolveSessionModelRef(active.cfg, entry, route.agentId) ?? models.resolvedDefault;
        const currentText = current && `Current model: ${current.provider}/${current.model}`;
        if (stage.provider) {
          const provider = stage.provider;
          title = [`Choose a model from ${provider}`, currentText,
            "Selecting a model also applies its configured runtime."].filter(Boolean).join("\n");
          notice = [models.refreshWarning, models.modelMenu?.byProvider.get(provider)?.notice]
            .filter(Boolean).join("\n");
          const names = models.modelMenu?.modelNames ?? models.modelNames;
          choices = Array.from(models.byProvider.get(provider) ?? [], model => ({
            label: `${names.get(`${provider}/${model}`) ?? model}${
              current?.provider === provider && current.model === model ? " (current)" : ""}`,
            value: model,
          }));
        } else {
          title = ["Choose a provider", currentText].filter(Boolean).join("\n");
          notice = [models.refreshWarning, ...Array.from(models.modelMenu?.byProvider.values() ?? [], row => row.notice)]
            .filter(Boolean).join("\n");
          choices = models.providers.filter(provider => models.byProvider.get(provider)?.size)
            .map(provider => ({ label: provider, value: provider }));
        }
      } else {
        const setting = await prepareSetting(active.cfg, route.agentId, route.sessionKey, entry, stage.command);
        title = setting?.title;
        choices = setting?.choices;
      }
      const latest = await readFluxerCommandSession(active, route);
      if (latest?.sessionId !== owner.sessionId || latest.lifecycleRevision !== owner.lifecycleRevision) return;
      if (title && choices?.length) return { owner, title, choices, notice, assertAuthorizedCurrent };
    },
    async send(source, text, notice) {
      if (!notice) return sendMenu(source, text);
      if (notice.length + 2 + text.length <= textChunkLimit) {
        return sendMenu(source, `${notice}\n\n${text}`);
      }
      // Split explanatory text only; all numbered choices must stay on the
      // one message whose ID is registered for reactions.
      const { chunkText } = await import("openclaw/plugin-sdk/reply-chunking");
      for (const chunk of chunkText(notice, textChunkLimit)) await sendMenu(source, chunk);
      return sendMenu(source, text);
    },
    async onReactionError(source, error) {
      if (!(error instanceof CatalogUnavailable)) throw error;
      log("warn", "reaction_menu_catalog_unavailable");
      if (!transport.signal.aborted) {
        await sendMenu(source, "Model catalog unavailable or changed. Open the menu again.");
      }
    },
    async apply(reaction, stage, value, expected, source) {
      const target = await authorizedTarget(source, stage, { reaction, expected });
      if (!target) return;
      const { active, entry, route, assertAuthorizedCurrent } = target;
      if (stage.command !== "model") {
        const setting = await prepareSetting(active.cfg, route.agentId, route.sessionKey, entry, stage.command);
        if (!setting?.choices.some(choice => choice.value === value)) return;
        const latest = await currentContext();
        if (!latest || latest.cfg !== active.cfg || transport.signal.aborted) return;
        await dispatchFluxerMenuSelection(latest, transport, reaction,
          { ...expected, menuReply: source.menuReply }, setting.text(value), log);
        return;
      }
      const provider = stage.provider;
      if (!provider || entry.modelSelectionLocked) return;
      const [{ applySessionModelSelection, resolveSessionModelRef }, { resolveStorePath }] = await Promise.all([
        import("openclaw/plugin-sdk/model-session-runtime"), import("openclaw/plugin-sdk/session-store-runtime"),
      ]);
      const catalog = await prepareModels(active.cfg, route.agentId, entry);
      const latest = await currentContext();
      if (!latest || latest.cfg !== active.cfg || transport.signal.aborted) return;
      if (catalog.isCurrent?.() === false || !catalog.byProvider.get(provider)?.has(value)) {
        throw new CatalogUnavailable("Model catalog changed");
      }
      const currentEntry = await readFluxerCommandSession(active, route);
      if (currentEntry?.sessionId !== expected.sessionId ||
          currentEntry.lifecycleRevision !== expected.lifecycleRevision || transport.signal.aborted) return;
      if (catalog.isCurrent?.() === false) throw new CatalogUnavailable("Model catalog changed");
      const defaultRef = catalog.resolvedDefault;
      const current = resolveSessionModelRef(active.cfg, currentEntry, route.agentId) ?? defaultRef;
      assertAuthorizedCurrent();
      const result = await applySessionModelSelection({
        cfg: active.cfg, agentId: route.agentId, sessionKey: route.sessionKey,
        storePath: resolveStorePath(active.cfg.session?.store, { agentId: route.agentId }),
        sessionEntry: currentEntry, sessionStore: { [route.sessionKey]: currentEntry },
        defaultProvider: defaultRef?.provider ?? provider, defaultModel: defaultRef?.model,
        currentProvider: current?.provider, currentModel: current?.model, modelCatalog: catalog.modelCatalog,
        request: { provider, model: value, isDefault: defaultRef?.provider === provider &&
          defaultRef?.model === value, runtime: { kind: "unchanged" } },
        markLiveSwitchPending: true,
      });
      if (transport.signal.aborted) return;
      await sendMenu(source, result.status === "applied"
        ? `Model set to ${result.effectiveModelRef}. Runtime: ${result.agentRuntime}.`
        : result.message);
    },
  });

  return {
    async onMenu(request: FluxerMenuRequest) {
      const msg = request.message;
      const mode = request.replyToMode;
      const menuReply = mode && {
        mode,
        plan: (await import("openclaw/plugin-sdk/reply-runtime")).createReplyReferencePlanner({
          replyToMode: mode, startId: msg.id,
        }),
      };
      try {
        return await controller.open({ channelId: msg.channelId, guildId: msg.guildId, userId: msg.senderId,
          messageId: msg.id, menuReply, timeoutSeconds: request.timeoutSeconds },
          request.name, request);
      } catch (error) {
        if (!(error instanceof CatalogUnavailable)) throw error;
        log("warn", "reaction_menu_catalog_unavailable");
        return false;
      }
    },
  };
}
