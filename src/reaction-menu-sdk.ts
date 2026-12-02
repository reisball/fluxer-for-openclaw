import {
  createLogger, dispatchFluxerMenuSelection, readFluxerCommandSession, recheckFluxerMenu, resolveAccount,
  type FluxerMenuRequest,
} from "./channel.ts";
import { createReactionMenuController, sameMenuSession, type MenuCommand, type MenuSource, type MenuStage } from "./reaction-menu-controller.ts";
import type { MenuOwner } from "./reaction-menu.ts";
import type { FluxerReaction, Transport } from "./transport.ts";

type Config = Parameters<typeof import("openclaw/plugin-sdk/models-provider-runtime").buildPreparedModelsProviderData>[0];
type Entry = NonNullable<Awaited<ReturnType<typeof readFluxerCommandSession>>>;
type Interaction = { opening: FluxerMenuRequest } | { reaction: FluxerReaction; expected: MenuOwner };

async function prepareModels(cfg: Config, agentId: string, entry: Entry) {
  const { buildPreparedModelsProviderData } = await import("openclaw/plugin-sdk/models-provider-runtime");
  return buildPreparedModelsProviderData(cfg, agentId, { sessionEntry: entry, workspaceDir: entry.spawnedWorkspaceDir });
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
  return {
    choices: menu.choices,
    text(value: string) {
      return sdk.buildCommandTextFromArgs(command, { values: { [menu.arg.name]: value } });
    },
  };
}

export function createFluxerReactionMenus(ctx: any, transport: Transport, log: ReturnType<typeof createLogger>) {
  async function currentContext() {
    const { getRuntimeConfigSnapshot } = await import("openclaw/plugin-sdk/runtime-config-snapshot");
    const cfg = getRuntimeConfigSnapshot() ?? ctx.cfg;
    const account = resolveAccount(cfg);
    // Keep the account's launch identity and stop using the menu if its routing scope changed.
    if (!account.enabled || account.guildId !== ctx.account.guildId ||
        account.agentId !== ctx.account.agentId || account.origin !== ctx.account.origin) return;
    return { ...ctx, cfg, account };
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
    const entry = await readFluxerCommandSession(active, route);
    if (!entry?.sessionId || transport.signal.aborted) return;
    const owner = {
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

  const controller = createReactionMenuController<FluxerMenuRequest>({
    signal: transport.signal,
    async resolve(source, stage, interaction) {
      const result = await authorizedTarget(source, stage, interaction);
      if (!result) return;
      const { active, entry, owner, route, assertAuthorizedCurrent } = result;
      let title, choices;
      if (stage.command === "model") {
        if (entry.modelSelectionLocked) return;
        const models = await prepareModels(active.cfg, route.agentId, entry);
        if (models.isCurrent?.() === false) return;
        if (stage.provider) {
          title = "Choose a model";
          choices = Array.from(models.byProvider.get(stage.provider) ?? [], model =>
            ({ label: model, value: model }));
        } else {
          title = "Choose a provider";
          choices = models.providers.filter(provider => models.byProvider.get(provider)?.size)
            .map(provider => ({ label: provider, value: provider }));
        }
      } else {
        title = `Choose a level for /${stage.command}`;
        choices = (await prepareSetting(active.cfg, route.agentId, route.sessionKey, entry, stage.command))?.choices;
      }
      const latest = await readFluxerCommandSession(active, route);
      if (latest?.sessionId !== owner.sessionId || latest.lifecycleRevision !== owner.lifecycleRevision) return;
      if (choices?.length) return { owner, title, choices, assertAuthorizedCurrent };
    },
    send: (source, text) => transport.send(source.channelId, text),
    async apply(reaction, stage, value, expected) {
      const source = { channelId: reaction.channelId, userId: reaction.userId,
        guildId: reaction.guildId, messageId: reaction.messageId };
      const target = await authorizedTarget(source, stage, { reaction, expected });
      if (!target) return;
      const { active, entry, route, assertAuthorizedCurrent } = target;
      if (stage.command !== "model") {
        const setting = await prepareSetting(active.cfg, route.agentId, route.sessionKey, entry, stage.command);
        if (!setting?.choices.some(choice => choice.value === value)) return;
        const latest = await currentContext();
        if (!latest || latest.cfg !== active.cfg || transport.signal.aborted) return;
        await dispatchFluxerMenuSelection(latest, transport, reaction, expected, setting.text(value), log);
        return;
      }
      const provider = stage.provider;
      if (!provider || entry.modelSelectionLocked) return;
      const [{ applySessionModelSelection, resolveSessionModelRef }, { resolveStorePath }] = await Promise.all([
        import("openclaw/plugin-sdk/model-session-runtime"), import("openclaw/plugin-sdk/session-store-runtime"),
      ]);
      const catalog = await prepareModels(active.cfg, route.agentId, entry);
      const latest = await currentContext();
      if (!latest || latest.cfg !== active.cfg || transport.signal.aborted || catalog.isCurrent?.() === false ||
          !catalog.byProvider.get(provider)?.has(value)) return;
      const currentEntry = await readFluxerCommandSession(active, route);
      if (currentEntry?.sessionId !== expected.sessionId ||
          currentEntry.lifecycleRevision !== expected.lifecycleRevision || transport.signal.aborted ||
          catalog.isCurrent?.() === false) return;
      const defaultRef = catalog.resolvedDefault;
      if (!defaultRef) return;
      const current = resolveSessionModelRef(active.cfg, currentEntry, route.agentId) ?? defaultRef;
      assertAuthorizedCurrent();
      const result = await applySessionModelSelection({
        cfg: active.cfg, agentId: route.agentId, sessionKey: route.sessionKey,
        storePath: resolveStorePath(active.cfg.session?.store, { agentId: route.agentId }),
        sessionEntry: currentEntry, sessionStore: { [route.sessionKey]: currentEntry },
        defaultProvider: defaultRef.provider, defaultModel: defaultRef.model,
        currentProvider: current.provider, currentModel: current.model, modelCatalog: catalog.modelCatalog,
        request: { provider, model: value, isDefault: catalog.resolvedDefault?.provider === provider &&
          catalog.resolvedDefault?.model === value, runtime: { kind: "unchanged" } },
        markLiveSwitchPending: true,
      });
      if (transport.signal.aborted) return;
      await transport.send(reaction.channelId, result.status === "applied"
        ? `Model set to ${result.effectiveModelRef}.`
        : "Could not change the model. Open /model to try again.");
    },
  });

  return {
    onMenu(request: FluxerMenuRequest) {
      const msg = request.message;
      return controller.open({ channelId: msg.channelId, guildId: msg.guildId, userId: msg.senderId, messageId: msg.id },
        request.name, request);
    },
    react: controller.react,
  };
}
