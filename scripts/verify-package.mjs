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
    "diagnostics", "direct-messages", "media", "messaging", "migration", "reactions", "setup", "streaming",
  ].map(name => "docs/" + name + ".md");
  assert.deepEqual(members, ["LICENSE", "README.md", "dist/index.js", "dist/secret-contract-api.js",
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
    "2026.12.9-beta.2", "2026.12.9-beta.3", "2026.12.9-rc.1", "2026.12.9", "2026.12.10", "2026.12.12-beta.1", "2026.12.12-beta.2", "2026.12.12-rc.1", "2026.12.12"]) {
    assert.ok(semver.satisfies(version, peer), `Expected peer range to admit ${version}`);
  }
  for (const version of ["2026.11.11", "2026.12.6-beta.0", "2026.12.8-rc.1", "2026.12.9-beta.1", "2026.12.10-beta.1", "2026.12.12-beta.0", "2026.12.13-beta.1"]) {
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
  assert.deepEqual(pkg.openclaw.extensions, ["./dist/index.js"]);
  const cfg = manifest.channelConfigs[channelId];
  assert.equal(cfg.schema.additionalProperties, false);
  assert.deepEqual(cfg.schema.allOf[0].then.required, ["origin", "agentId"]);
  const { accounts, ...legacyFields } = cfg.schema.properties;
  const { token, ...namedFields } = accounts.additionalProperties.properties;
  assert.deepEqual(namedFields, legacyFields);
  assert.ok(token && cfg.uiHints["accounts.*.token"].sensitive);
  assert.deepEqual(accounts.additionalProperties.allOf[0].then.required, ["origin", "token"]);
  assert.deepEqual(accounts.additionalProperties.allOf.slice(1), cfg.schema.allOf.slice(1));
  const exactId = { type: "string", pattern: "^[1-9][0-9]{0,19}$" };
  const idList = { type: "array", items: exactId };
  assert.deepEqual(cfg.schema.properties.guildId, exactId);
  assert.deepEqual(cfg.schema.properties.guildIds, idList);
  assert.deepEqual(cfg.schema.properties.outboundDmRecipients, idList);
  assert.deepEqual(cfg.schema.properties.channelAllowFrom, {
    type: "object", propertyNames: { pattern: exactId.pattern }, additionalProperties: idList,
  });
  assert.deepEqual(cfg.schema.allOf[1], { not: { required: ["channelId", "channels"] } });
  assert.ok(cfg.uiHints.guildIds.help && cfg.uiHints.channelAllowFrom.help);
  assert.ok(Object.hasOwn(cfg.uiHints, "botAllowFrom"));
  assert.deepEqual(cfg.schema.properties.dmPolicy, {
    type: "string", enum: ["disabled", "pairing", "allowlist", "open"], default: "disabled",
  });
  const allowFrom = cfg.schema.properties.allowFrom;
  assert.equal(allowFrom.type, "array");
  assert.equal(allowFrom.items.type, "string");
  const allowEntry = new RegExp(allowFrom.items.pattern);
  assert.ok(allowEntry.test("*") && allowEntry.test("12345") && !allowEntry.test("someone"));
  assert.ok(cfg.uiHints.dmPolicy.help && cfg.uiHints.allowFrom.help);
  assert.ok(Object.hasOwn(cfg.schema.properties, "requireMention"));
  assert.ok(!Object.hasOwn(cfg.schema.properties, "token"));
  assert.deepEqual(cfg.schema.properties.replyToMode, {
    type: "string", enum: ["off", "first", "all"],
  });
  const { requireMention, voice, liveTranscriptStyle, liveVoiceOutput, liveVoiceInterruption, liveVoiceEndSilenceMs, liveVoiceSilenceMs, liveVoiceResumeTimeoutSeconds, ...dmFields } = legacyFields.behavior.properties;
  assert.deepEqual(liveTranscriptStyle, { type: "string", enum: ["embed", "quote", "text"] });
  assert.deepEqual(liveVoiceInterruption, { type: "string", enum: ["ignore", "pause", "cancel"] });
  assert.deepEqual(liveVoiceEndSilenceMs, { type: "integer", minimum: 0, maximum: 10000 });
  assert.deepEqual(liveVoiceSilenceMs, { type: "integer", minimum: 0, maximum: 60000 });
  assert.deepEqual(liveVoiceResumeTimeoutSeconds, { type: "integer", minimum: 1, maximum: 300 });
  assert.deepEqual(liveVoiceOutput, { type: "string", enum: ["text", "voice", "call", "both"] });
  assert.deepEqual(legacyFields.liveVoiceOutput, liveVoiceOutput);
  assert.deepEqual(legacyFields.liveTranscriptStyle, liveTranscriptStyle);
  assert.deepEqual(legacyFields.voiceTranscriptStyle, liveTranscriptStyle);
  assert.deepEqual(dmFields.voiceTranscriptStyle, liveTranscriptStyle);
  assert.deepEqual(voice, {
    type: "object", additionalProperties: false,
    properties: {
      stopShareWhenAlone: { type: "boolean" }, leaveWhenAlone: { type: "boolean" },
      aloneTimeoutSeconds: { type: "integer", minimum: 0, maximum: 3600 },
    },
  });
  assert.deepEqual(legacyFields.dm, {
    type: "object", additionalProperties: false,
    properties: { behavior: { type: "object", additionalProperties: false, properties: dmFields } },
  });
  assert.deepEqual(legacyFields.linkPreview, { type: "boolean", default: true });
  for (const key of ["linkPreview", "accounts.*.linkPreview"]) {
    assert.ok(cfg.uiHints[key].label && cfg.uiHints[key].help);
  }
  assert.deepEqual(cfg.schema.properties.includeReplyContext, { type: "boolean", default: false });
  assert.ok(cfg.uiHints.replyToMode.help && cfg.uiHints.includeReplyContext.help);
  assert.deepEqual(legacyFields.voiceMediaLoadTimeoutSeconds, {
    type: "integer", minimum: 1, maximum: 2147483, default: 15,
  });
  assert.deepEqual(namedFields.voiceMediaLoadTimeoutSeconds, legacyFields.voiceMediaLoadTimeoutSeconds);
  for (const key of ["voiceMediaLoadTimeoutSeconds", "accounts.*.voiceMediaLoadTimeoutSeconds"]) {
    assert.ok(cfg.uiHints[key].label && cfg.uiHints[key].help);
  }
  assert.match(read("docs/setup.md"), /\]\(diagnostics\.md#/);
  assert.match(read("docs/media.md"), /`voiceMediaLoadTimeoutSeconds`/);
  assert.deepEqual(cfg.schema.properties.showVoiceTranscript, { type: "boolean", default: false });
  assert.ok(cfg.uiHints.showVoiceTranscript.label && cfg.uiHints.showVoiceTranscript.help);
  assert.deepEqual(cfg.schema.properties.voiceTranscriptReply, { type: "boolean", default: false });
  assert.ok(cfg.uiHints.voiceTranscriptReply.label && cfg.uiHints.voiceTranscriptReply.help);
  const { streaming, fluxer, statusReactions } = dmFields;
  for (const key of ["streaming", "fluxer", "toolProgressMessages"]) {
    assert.ok(!Object.hasOwn(legacyFields, key), key);
  }
  assert.ok(!Object.hasOwn(dmFields, "toolProgressMessages"));
  assert.doesNotMatch(JSON.stringify(cfg), /statusCard/);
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
  const iconPattern = fluxer.properties.status.properties.icon.anyOf[0].pattern;
  assert.match("💬", new RegExp(iconPattern, "u"));
  assert.doesNotMatch("text", new RegExp(iconPattern, "u"));
  assert.deepEqual(fluxer, {
    type: "object", additionalProperties: false, properties: {
      status: { type: "object", additionalProperties: false, properties: {
        mode: { type: "string", enum: ["headline", "list"] },
        maxLines: { type: "integer", minimum: 1, maximum: 10 },
        icon: { anyOf: [{ type: "string", pattern: iconPattern }, { const: false }] },
        timestamp: { type: "string", enum: ["off", "elapsed", "time"] },
      } },
      minimal: { type: "boolean" }, delegated: { type: "boolean" }, plan: { type: "boolean" }, patchSummary: { type: "boolean" },
      toolStatusIcons: { type: "boolean" }, clock: { type: "boolean" }, model: { type: "boolean" }, reply: { type: "boolean" },
      recap: { type: "boolean" }, toolProgressMessages: { type: "boolean" },
      reactionMenus: { type: "object", additionalProperties: false, properties: {
        enabled: { type: "boolean" }, model: { type: "boolean" }, think: { type: "boolean" },
        reasoning: { type: "boolean" }, verbose: { type: "boolean" },
        timeoutSeconds: { type: "integer", minimum: 1, maximum: 3600 },
      } },
      summary: { type: "object", additionalProperties: false, properties: {
        enabled: { type: "boolean" }, placement: { type: "string", enum: ["append", "reply"] },
      } },
    },
  });
  const overrides = (keys, field) => ({
    type: "object", additionalProperties: false, properties: Object.fromEntries(keys.map(key => [key, field])),
  });
  assert.deepEqual(statusReactions, {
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
    "statusReactions.enabled", "statusReactions.emojis", "statusReactions.timing", "fluxer.minimal", "fluxer.delegated",
    "streaming.progress.commandText", "fluxer.clock", "fluxer.model", "fluxer.plan", "fluxer.patchSummary", "fluxer.reply", "fluxer.recap",
    "fluxer.toolStatusIcons", "fluxer.status.mode", "fluxer.status.maxLines", "fluxer.status.icon", "fluxer.status.timestamp",
    "fluxer.reactionMenus.enabled", "fluxer.reactionMenus.model", "fluxer.reactionMenus.think",
    "fluxer.reactionMenus.reasoning", "fluxer.reactionMenus.verbose", "fluxer.reactionMenus.timeoutSeconds",
    "fluxer.toolProgressMessages", "fluxer.summary.enabled", "fluxer.summary.placement"]) {
    assert.ok(cfg.uiHints["behavior." + key]?.help, key);
  }
  assert.deepEqual(cfg.schema.properties.inboundAttachments, {
    type: "object", additionalProperties: false, properties: {
      maxCount: { type: "integer", minimum: 1, maximum: 50, default: 50 },
      maxFileBytes: { type: "integer", minimum: 1, maximum: 500000000, default: 50000000 },
      maxTotalBytes: { type: "integer", minimum: 1, maximum: 500000000, default: 200000000 },
    },
  });
  assert.ok(cfg.uiHints.inboundAttachments.help);
  assert.deepEqual(cfg.schema.properties.outboundAttachments, {
    ...cfg.schema.properties.inboundAttachments,
    properties: {
      ...cfg.schema.properties.inboundAttachments.properties,
      preparationTimeoutSeconds: { type: "integer", minimum: 1, maximum: 2147483, default: 300 },
      uploadBaseTimeoutSeconds: { type: "integer", minimum: 1, maximum: 2147483, default: 30 },
      assumedUploadBitsPerSecond: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER, default: 2_000_000 },
    },
  });
  assert.ok(cfg.uiHints.outboundAttachments.help);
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
