import semver from "semver";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const temp = mkdtempSync(join(tmpdir(), "fluxer-for-openclaw-pack-"));
try {
  const [result] = JSON.parse(execFileSync("npm", ["pack", "--json", "--pack-destination", temp], { encoding: "utf8" }));
  const members = result.files.map(({ path }) => path).sort();
  const guides = [
    "README", "access-control", "accounts", "approvals", "behavior", "commands", "configuration",
    "diagnostics", "direct-messages", "known-issues", "live-status-cards", "media", "messaging", "migration", "reactions", "setup",
  ].map(name => "docs/" + name + ".md");
  assert.deepEqual(members, ["LICENSE", "README.md", "dist/index.js", "dist/secret-contract-api.js", "dist/setup-entry.js",
    ...guides, "openclaw.plugin.json", "package.json"]);
  const archive = join(temp, result.filename);
  const read = (path) => execFileSync("tar", ["-xOf", archive, "package/" + path], { encoding: "utf8" });
  const manifest = JSON.parse(read("openclaw.plugin.json"));
  const pkg = JSON.parse(read("package.json"));
  const channelId = "fluxer-for-openclaw";
  const displayName = "Fluxer for OpenClaw";
  assert.equal(pkg.name, "@reisball/fluxer-for-openclaw");
  assert.equal(result.filename, `reisball-fluxer-for-openclaw-${pkg.version}.tgz`);
  assert.equal(pkg.private, true);
  assert.equal(pkg.license, "Apache-2.0");
  assert.match(read("LICENSE"), /Apache License[\s\S]+Version 2\.0, January 2004/);
  assert.equal(pkg.openclaw.compat.pluginApi, ">=2026.11.12");
  const peer = pkg.peerDependencies.openclaw;
  for (const version of ["2026.11.12", "2026.12.6-beta.1", "2026.12.6", "2026.12.7",
    "2026.12.9-beta.2", "2026.12.9-beta.3", "2026.12.9-rc.1", "2026.12.9", "2026.12.10", "2026.12.12-beta.1", "2026.12.12-beta.2", "2026.12.12-rc.1", "2026.12.12",
    "2026.12.18-beta.2", "2026.12.18-beta.3", "2026.12.18-rc.1", "2026.12.18",
    "2026.12.21-beta.1", "2026.12.21-beta.2", "2026.12.21-rc.1", "2026.12.21",
    "2026.12.24-beta.1", "2026.12.24-beta.2", "2026.12.24-rc.1", "2026.12.24",
    "2027.1.1-beta.1", "2027.1.1-beta.2", "2027.1.1-rc.1", "2027.1.1"]) {
    assert.ok(semver.satisfies(version, peer), `Expected peer range to admit ${version}`);
  }
  for (const version of ["2026.11.11", "2026.12.6-beta.0", "2026.12.8-rc.1", "2026.12.9-beta.1", "2026.12.10-beta.1", "2026.12.12-beta.0", "2026.12.13-beta.1",
    "2026.12.18-beta.1", "2026.12.19-beta.1", "2026.12.21-beta.0", "2026.12.22-beta.1",
    "2026.12.24-beta.0", "2026.12.25-beta.1", "2027.1.1-beta.0", "2027.1.2-beta.1"]) {
    assert.ok(!semver.satisfies(version, peer), `Expected peer range to exclude ${version}`);
  }
  assert.equal(pkg.openclaw.build.openclawVersion, "2026.11.12");
  assert.equal(manifest.id, channelId);
  assert.equal(manifest.name, displayName);
  assert.deepEqual(manifest.channels, [channelId]);
  assert.deepEqual(Object.keys(manifest.channelConfigs), [channelId]);
  assert.equal(pkg.openclaw.channel.id, channelId);
  assert.equal(pkg.openclaw.channel.label, displayName);
  assert.equal(pkg.openclaw.channel.selectionLabel, displayName);
  assert.equal(pkg.openclaw.channel.docsPath, "/channels/fluxer-for-openclaw");
  assert.equal(pkg.openclaw.setupEntry, "./dist/setup-entry.js");
  assert.deepEqual(pkg.openclaw.extensions, ["./dist/index.js"]);
  assert.equal(pkg.openclaw.channel.doctorCapabilities.dmAllowFromMode, "nestedOnly");
  const cfg = manifest.channelConfigs[channelId];
  assert.equal(cfg.schema.additionalProperties, false);
  assert.deepEqual(Object.keys(cfg.schema.properties).sort(), ["accounts", "behavior", "dm", "enabled"]);
  const { accounts, behavior, dm } = cfg.schema.properties;
  const account = accounts.additionalProperties;
  assert.equal(account.additionalProperties, false);
  assert.deepEqual(account.allOf[0].then.required, ["origin", "token"]);
  const fields = account.properties;
  assert.ok(fields.token && cfg.uiHints["accounts.*.token"].sensitive);
  assert.deepEqual(fields.behavior, behavior);
  assert.doesNotMatch(JSON.stringify(behavior), /"default":/);
  const { requireMention, voiceCall, greetings, ...dmFields } = behavior.properties;
  assert.ok(greetings.properties.communityJoin);
  assert.deepEqual(requireMention, { type: "boolean" });
  assert.deepEqual(dm, {
    type: "object", additionalProperties: false,
    properties: { behavior: { type: "object", additionalProperties: false, properties: dmFields } },
  });
  const direct = fields.dm.properties;
  assert.deepEqual(direct.behavior, dm.properties.behavior);
  const exactId = { type: "string", pattern: "^[1-9][0-9]{0,19}$" };
  const idList = { type: "array", items: exactId };
  const access = fields.access.properties;
  assert.deepEqual(access.communityIds, idList);
  assert.deepEqual(access.channelIds, { ...idList, maxItems: 256 });
  assert.deepEqual(direct.outboundRecipients, idList);
  assert.deepEqual(access.channelAllowFrom, {
    type: "object", propertyNames: { pattern: exactId.pattern }, additionalProperties: idList,
  });
  assert.deepEqual(access.bots.properties.allowFrom, { ...idList, maxItems: 256, uniqueItems: true });
  assert.deepEqual(direct.policy, {
    type: "string", enum: ["disabled", "pairing", "allowlist", "open"], default: "disabled",
  });
  assert.equal(direct.allowFrom.type, "array");
  assert.equal(direct.allowFrom.items.type, "string");
  const allowEntry = new RegExp(direct.allowFrom.items.pattern);
  assert.ok(allowEntry.test("*") && allowEntry.test("12345") && !allowEntry.test("someone"));
  const { messages, streaming, statusCard, reactionMenus, voiceNote, reactions } = dmFields;
  assert.deepEqual(messages.properties.replyToMode, {
    type: "string", enum: ["off", "first", "all"],
  });
  assert.deepEqual(messages.properties.linkPreview, { type: "boolean" });
  assert.deepEqual(messages.properties.includeReplyContext, { type: "boolean" });
  assert.deepEqual(fields.outbound.properties.linkPreview, { type: "boolean", default: false });
  for (const key of ["channels", "dms", "members"]) {
    assert.equal(fields.directory.properties[key].default, true, "directory." + key);
  }
  const transcriptStyle = { type: "string", enum: ["embed", "quote", "text"] };
  assert.deepEqual(voiceNote.properties, {
    transcriptStyle, showTranscript: { type: "boolean" }, transcriptReply: { type: "boolean" },
    includeFinalText: { type: "boolean" },
  });
  assert.deepEqual(voiceCall, {
    type: "object", additionalProperties: false,
    properties: {
      mode: { type: "string", enum: ["stt-tts", "agent-proxy", "bidi"] },
      realtime: { type: "object", additionalProperties: false, properties: {
        speakerVoice: { type: "string", pattern: "\\S" },
      } },
      stopShareWhenAlone: { type: "boolean" }, leaveWhenAlone: { type: "boolean" },
      aloneTimeoutSeconds: { type: "integer", minimum: 0, maximum: 3600 },
      input: { type: "object", additionalProperties: false, properties: {
        transcriptStyle, showTranscript: { type: "boolean" },
        endSilenceMs: { type: "integer", minimum: 0, maximum: 10000 },
      } },
      output: { type: "object", additionalProperties: false, properties: {
        mode: { type: "string", enum: ["text", "voiceNote", "call", "textAndCall"] },
        interruption: { type: "string", enum: ["ignore", "pause", "cancel"] },
        resumeSilenceMs: { type: "integer", minimum: 0, maximum: 60000 },
        resumeTimeoutSeconds: { type: "integer", minimum: 1, maximum: 300 },
      } },
    },
  });
  const attachments = fields.attachments.properties;
  assert.deepEqual(attachments.voice.properties.loadTimeoutSeconds, {
    type: "integer", minimum: 1, maximum: 2147483, default: 15,
  });
  assert.ok(cfg.uiHints["accounts.*.access.bots.allowFrom"].label);
  for (const key of ["accounts.*.access.communityIds", "accounts.*.access.channelIds",
    "accounts.*.access.channelAllowFrom",
    "accounts.*.dm.policy", "accounts.*.dm.allowFrom", "accounts.*.outbound.linkPreview",
    "accounts.*.attachments.voice.loadTimeoutSeconds", "behavior.messages.linkPreview",
    "behavior.messages.replyToMode", "behavior.messages.includeReplyContext",
    "behavior.voiceNote.showTranscript", "behavior.voiceNote.transcriptReply"]) {
    assert.ok(cfg.uiHints[key]?.label && cfg.uiHints[key].help, key);
  }
  assert.match(read("docs/setup.md"), /\]\(diagnostics\.md#/);
  assert.match(read("docs/media.md"), /attachments\.voice\.loadTimeoutSeconds/);
  for (const key of ["streaming", "fluxer", "toolProgressMessages", "guildId", "guildIds",
    "channelId", "channels", "dmPolicy", "allowFrom", "linkPreview", "requireMention"]) {
    assert.ok(!Object.hasOwn(fields, key), key);
  }
  assert.ok(!Object.hasOwn(dmFields, "toolProgressMessages"));
  assert.ok(!Object.hasOwn(dmFields, "fluxer"));
  assert.deepEqual(streaming.properties.toolProgressMessages, { type: "boolean" });
  assert.deepEqual(streaming.properties.mode.enum, ["off", "progress", "partial", "block"]);
  assert.deepEqual(streaming.properties.preview, {
    type: "object", additionalProperties: false, properties: {
      toolProgress: { type: "boolean" }, commandText: { type: "string", enum: ["status", "raw"] },
      chunk: { type: "object", additionalProperties: false, properties: {
        minChars: { type: "integer", minimum: 1 }, maxChars: { type: "integer", minimum: 1 },
        breakPreference: { type: "string", enum: ["paragraph", "newline", "sentence"] },
      } },
    },
  });
  const iconPattern = statusCard.properties.status.properties.icon.anyOf[0].pattern;
  assert.match("💬", new RegExp(iconPattern, "u"));
  assert.doesNotMatch("text", new RegExp(iconPattern, "u"));
  assert.deepEqual(statusCard, {
    type: "object", additionalProperties: false, properties: {
      status: { type: "object", additionalProperties: false, properties: {
        mode: { type: "string", enum: ["headline", "list"] },
        maxLines: { type: "integer", minimum: 1, maximum: 10 },
        currentMaxChars: { type: "integer", minimum: 1 },
        historyMaxChars: { type: "integer", minimum: 1 },
        icon: { anyOf: [{ type: "string", pattern: iconPattern }, { const: false }] },
        timestamp: { type: "string", enum: ["off", "elapsed", "time"] },
      } },
      minimal: { type: "boolean" }, showSubagentCount: { type: "boolean" }, showPlan: { type: "boolean" },
      showPatchSummary: { type: "boolean" }, showToolStatusIcons: { type: "boolean" }, showClock: { type: "boolean" },
      showModel: { type: "boolean" }, replyToMessage: { type: "boolean" }, showRecap: { type: "boolean" },
      summary: { type: "object", additionalProperties: false, properties: {
        enabled: { type: "boolean" }, placement: { type: "string", enum: ["append", "reply"] },
        showTools: { type: "boolean" }, showCompaction: { type: "boolean" },
      } },
    },
  });
  const overrides = (keys, field) => ({
    type: "object", additionalProperties: false, properties: Object.fromEntries(keys.map(key => [key, field])),
  });
  assert.deepEqual(reactionMenus, {
    type: "object", additionalProperties: false, properties: {
      enabled: { type: "boolean" }, timeoutSeconds: { type: "integer", minimum: 1, maximum: 3600 },
      commands: overrides(["model", "think", "reasoning", "verbose"], { type: "boolean" }),
    },
  });
  assert.deepEqual(reactions.properties.status, {
    type: "object", additionalProperties: false, properties: {
      enabled: { type: "boolean" },
      emojis: overrides(["queued", "thinking", "tool", "coding", "web", "deploy", "build", "concierge",
        "done", "error", "stallSoft", "stallHard", "compacting"], { type: "string", pattern: "\\S" }),
      timing: overrides(["debounceMs", "stallSoftMs", "stallHardMs", "doneHoldMs", "errorHoldMs"],
        { type: "integer", minimum: 0, maximum: 2147483647 }),
    },
  });
  for (const key of ["streaming.mode", "streaming.preview.toolProgress", "streaming.preview.commandText",
    "streaming.preview.chunk.minChars", "streaming.preview.chunk.maxChars", "streaming.preview.chunk.breakPreference",
    "reactions.status.enabled", "reactions.status.emojis", "reactions.status.timing", "statusCard.minimal",
    "statusCard.showSubagentCount", "streaming.progress.commandText", "statusCard.showClock", "statusCard.showModel",
    "statusCard.showPlan", "statusCard.showPatchSummary", "statusCard.replyToMessage", "statusCard.showRecap",
    "statusCard.showToolStatusIcons", "statusCard.status.mode", "statusCard.status.maxLines", "statusCard.status.icon",
    "statusCard.status.currentMaxChars", "statusCard.status.historyMaxChars",
    "statusCard.status.timestamp", "reactionMenus.enabled", "reactionMenus.commands.model", "reactionMenus.commands.think",
    "reactionMenus.commands.reasoning", "reactionMenus.commands.verbose", "reactionMenus.timeoutSeconds",
    "streaming.toolProgressMessages", "statusCard.summary.enabled", "statusCard.summary.placement",
    "statusCard.summary.showTools", "statusCard.summary.showCompaction"]) {
    assert.ok(cfg.uiHints["behavior." + key]?.help, key);
  }
  assert.deepEqual(attachments.inbound, {
    type: "object", additionalProperties: false, properties: {
      maxCount: { type: "integer", minimum: 1, maximum: 50, default: 50 },
      maxFileBytes: { type: "integer", minimum: 1, maximum: 500000000, default: 50000000 },
      maxTotalBytes: { type: "integer", minimum: 1, maximum: 500000000, default: 200000000 },
    },
  });
  assert.ok(cfg.uiHints["accounts.*.attachments.inbound"].help);
  assert.deepEqual(attachments.outbound, {
    ...attachments.inbound,
    properties: {
      ...attachments.inbound.properties,
      preparationTimeoutSeconds: { type: "integer", minimum: 1, maximum: 2147483, default: 300 },
      uploadBaseTimeoutSeconds: { type: "integer", minimum: 1, maximum: 2147483, default: 30 },
      assumedUploadBitsPerSecond: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER, default: 2_000_000 },
    },
  });
  assert.ok(cfg.uiHints["accounts.*.attachments.outbound"].help);
  assert.match(read("dist/index.js"), /openclaw\/plugin-sdk\/channel-core/);
  assert.match(read("dist/index.js"), /openclaw\/plugin-sdk\/media-understanding-runtime/);
  assert.match(read("dist/index.js"), /openclaw\/plugin-sdk\/outbound-media/);
  assert.match(read("dist/index.js"), /openclaw\/plugin-sdk\/channel-outbound/);
  assert.match(read("dist/index.js"), /createChannelProgressDraftCompositor/);
  assert.match(read("dist/index.js"), /createFinalizableDraftLifecycle/);
  assert.match(read("dist/index.js"), /openclaw\/plugin-sdk\/media-store/);
  const audio = process.argv.includes("--audio");
  if (audio) assert.ok(process.env.OPENCLAW_SDK_ROOT, "Audio verification requires OPENCLAW_SDK_ROOT");
  if (process.env.OPENCLAW_SDK_ROOT) {
    execFileSync("tar", ["-xf", archive, "-C", temp]);
    const staged = join(temp, "package");
    const deps = join(staged, "node_modules");
    mkdirSync(deps);
    for (const dependency of ["@fluxerjs", "form-data-encoder"]) {
      symlinkSync(resolve("node_modules", dependency), join(deps, dependency), "dir");
    }
    symlinkSync(resolve(process.env.OPENCLAW_SDK_ROOT), join(deps, "openclaw"), "dir");
    const smoke = (name, ...args) => execFileSync(process.execPath,
      [`scripts/smoke-${name}.mjs`, staged, join(temp, name + "-state"), ...args], { stdio: "inherit" });
    if (audio) {
      smoke("dm-reply", "--audio");
    } else {
      smoke("community-multipart");
      smoke("channel-package");
      smoke("multi-account");
      smoke("dm-reply");
      smoke("account-lifecycle");
    }
  }
  console.log(`Package verified: ${result.filename} (${result.integrity})`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
