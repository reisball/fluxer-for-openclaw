import { fileURLToPath } from "node:url";
import { nativeFixture } from "./fixtures/sdk-bindings.mjs";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import semver from "semver";
import { nativeToneWav } from "./fixtures/voice.ts";

let sdkEntry: string | undefined;
try {
  sdkEntry = import.meta.resolve("openclaw/plugin-sdk/channel-inbound");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
}

test("native final-mode TTS reaches Fluxer as voice and optional standalone final text", {
  skip: !sdkEntry && !process.env.OPENCLAW_SDK_ROOT && "Requires an installed OpenClaw peer SDK",
  timeout: 30_000,
}, async t => {
  assert.ok(sdkEntry, "The pinned OpenClaw SDK must be resolvable");

  const stateDir = await mkdtemp(join(tmpdir(), "fluxer-final-tts-"));
  const env = {
    OPENCLAW_STATE_DIR: stateDir,
    OPENCLAW_CONFIG_PATH: join(stateDir, "openclaw.json"),
    OPENCLAW_AGENT_DIR: join(stateDir, "agent"),
    OPENCLAW_TTS_PREFS: join(stateDir, "tts.json"),
  };
  const oldEnv = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(async () => {
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(stateDir, { recursive: true, force: true });
  });
  t.mock.method(globalThis, "fetch", async () => assert.fail("This fixture must not call a real provider or Fluxer"));

  const sdkRoot = new URL("../../", sdkEntry);
  const { version } = JSON.parse(await readFile(new URL("package.json", sdkRoot), "utf8"));
  // OpenClaw #231951 shipped on stable before the next beta picked it up.
  // This is a host notice, not permission to replay the original answer.
  const warnsOnFailedFinal = semver.satisfies(version, ">=2026.12.22 <2026.12.24-0 || >=2026.12.24-beta.2",
    { includePrerelease: true });
  const partialReplyNotice = "Part of my reply may be missing. Please ask again.";
  const bind = await nativeFixture(fileURLToPath(sdkRoot));
  const setActivePluginRegistry = await bind("runtime", "setActivePluginRegistry");
  const createEmptyPluginRegistry = await bind("registry-empty", "createEmptyPluginRegistry");
  const { buildChannelInboundEventContext, dispatchChannelInboundTurn } = await import("openclaw/plugin-sdk/channel-inbound");
  const { resolveAgentRoute } = await import("openclaw/plugin-sdk/routing");
  const { isReplyPayloadTtsSupplement } = await import("openclaw/plugin-sdk/reply-payload");
  const { chunkText } = await import("openclaw/plugin-sdk/reply-runtime");
  const { setRuntimeConfigSnapshot, clearRuntimeConfigSnapshot } = await import("openclaw/plugin-sdk/runtime-config-snapshot");
  const { plugin } = await import("../src/index.ts");
  const { dispatchInbound, resolveAccount } = await import("../src/channel.ts");
  const { voiceLimitsFromDiscovery } = await import("../src/outbound-voice.ts");

  const channel = plugin.id;
  const providerId = "tts-local-cli";
  const audio = nativeToneWav();
  const audioPath = join(stateDir, "tone.wav");
  const speechLog = join(stateDir, "speech.log");
  // Exercise the real bundled provider with a hermetic test executable: it
  // records the speech input and emits valid PCM, without invoking a service.
  const generator = join(stateDir, "speak.cjs");
  await writeFile(audioPath, audio);
  await writeFile(speechLog, "");
  await writeFile(generator, String.raw`
    const fs = require("node:fs");
    const [audioPath, speechLog, text] = process.argv.slice(2);
    fs.appendFileSync(speechLog, JSON.stringify(text) + "\n");
    process.stdout.write(fs.readFileSync(audioPath));
  `);
  const registry = createEmptyPluginRegistry();
  registry.channels.push({ pluginId: channel, plugin, source: "fluxer-native-final-tts-fixture" });
  setActivePluginRegistry(registry, "fluxer-native-final-tts-fixture");
  t.after(() => {
    clearRuntimeConfigSnapshot();
    setActivePluginRegistry(createEmptyPluginRegistry(), "fluxer-native-final-tts-reset");
  });

  const text = "This is the final visible reply.";
  const spoken = "This narration is different from the visible reply.";
  const response = text + "\n[[tts:text]]" + spoken + "[[/tts:text]]";
  const longText = "a".repeat(3900) + "b";
  const longResponse = longText + response.slice(text.length);
  for (const [index, scenario] of [
    { name: "enabled", caption: true, response },
    { name: "omitted", caption: undefined, response },
    { name: "voice disabled locally sends the held text once", caption: true, response, voiceDisabled: true },
    { name: "multi-chunk fallback uses ordinary text references and summary", caption: true, response: longResponse, voiceDisabled: true, appendSummary: true },
    { name: "default-off local rejection does not replay the answer", caption: undefined, response, voiceDisabled: true },
    { name: "unconfirmed upload does not send fallback text", caption: true, response, uploadUnconfirmed: true },
    { name: "synthesis skipped", caption: true, response: "Too short" },
    { name: "TTS off retains streaming", caption: true, response: text, auto: "off" },
    { name: "inbound audio attachment enables deferral", caption: true, response, auto: "inbound", input: "attachment" },
    { name: "inbound transcript alone does not defer", caption: true, response: text, auto: "inbound", input: "recording" },
  ].entries()) {
    await t.test(scenario.name, async scenarioTest => {
      const cfg = {
        channels: { [channel]: { accounts: { fixture: {
          enabled: true, origin: "https://fixture.fluxer.invalid", token: "fixture-token",
          access: { communityIds: ["30"] },
          behavior: {
            requireMention: false,
            ...(scenario.appendSummary ? { streaming: { mode: "progress" } } : { messages: { replyToMode: "all" } }),
            ...(scenario.caption === undefined ? {} : { voiceNote: { includeFinalText: scenario.caption } }),
          },
        } } } },
        plugins: { allow: [providerId, channel], entries: { [providerId]: { enabled: true } } },
        agents: { list: [{ id: "fixture", default: true, workspace: stateDir }] },
        bindings: [{ agentId: "fixture", match: { channel, accountId: "fixture" } }],
        tts: {
          auto: scenario.auto ?? "always", mode: "final", provider: providerId, prefsPath: env.OPENCLAW_TTS_PREFS,
          providers: { [providerId]: {
            command: process.execPath, args: [generator, audioPath, speechLog, "{{Text}}"], outputFormat: "wav",
          } },
        },
        logging: { file: join(stateDir, "fixture.log") },
      };
      await writeFile(env.OPENCLAW_CONFIG_PATH, JSON.stringify(cfg));
      setRuntimeConfigSnapshot(cfg);
      const posts: Array<{ kind: "text" | "voice"; target: string; replyTo?: string; text?: string }> = [];
      const hostDeliveries: Array<{ kind: string; text?: string; voice?: boolean; supplement: boolean }> = [];
      const edits: Array<{ target: string; id: string; content: string }> = [];
      const receipts: Array<Array<string | undefined>> = [];
      let voiceAttempts = 0;
      const logs: string[] = [];
      const inboundId = String(101 + index);
      const transport = {
        botId: "90",
        signal: new AbortController().signal,
        voiceLimits: { ...voiceLimitsFromDiscovery(undefined), ...(scenario.voiceDisabled ? { maxSeconds: 0 } : {}) },
        async typing() {},
        async storeAttachments() {
          return { stored: [{ kind: "file", path: audioPath, fileName: "tone.wav", contentType: "audio/wav" }], failures: [] };
        },
        async downloadVoice() { return { bytes: audio, format: "wav" }; },
        async send(target: string, text: string, replyTo?: string) {
          posts.push({ kind: "text", target, replyTo, text });
          return String(200 + posts.length);
        },
        async editText(target: string, id: string, content: string) { edits.push({ target, id, content }); },
        async sendVoice(target: string, bytes: Buffer, metadata: { duration: number }, replyTo?: string) {
          voiceAttempts++;
          if (scenario.uploadUnconfirmed) throw new Error("fluxer_message_unconfirmed");
          assert.deepEqual(bytes, audio);
          assert.equal(metadata.duration, 1);
          posts.push({ kind: "voice", target, replyTo });
          return String(200 + posts.length);
        },
      };
      await writeFile(speechLog, "");
      const blockStreamingOverrides: Array<boolean | undefined> = [];
      await dispatchInbound({
        cfg,
        account: resolveAccount(cfg, process.env, "fixture"),
        channelRuntime: {
          routing: { resolveAgentRoute },
          text: { chunkText },
          inbound: {
            buildContext: buildChannelInboundEventContext,
            dispatch: async (input: Parameters<typeof dispatchChannelInboundTurn>[0]) => {
              return dispatchChannelInboundTurn({
                ...input,
                // Replace only model generation, not native dispatch, final-mode
                // TTS policy/synthesis, payload normalization or the SDK queue.
                async replyResolver(_ctx, options) {
                  blockStreamingOverrides.push(options?.disableBlockStreaming);
                  if (scenario.appendSummary) await options?.onPreparedAgentRunStart?.({ runId: "fixture" });
                  return { text: scenario.response };
                },
                delivery: {
                  ...input.delivery,
                  async deliver(payload, info) {
                    hostDeliveries.push({ kind: info.kind, text: payload.text, voice: payload.audioAsVoice, supplement: isReplyPayloadTtsSupplement(payload) });
                    const result = await input.delivery.deliver(payload, info);
                    if (result && "receipt" in result && result.receipt) {
                      receipts.push(result.receipt.parts.map(part => part.replyToId));
                    }
                    return result;
                  },
                },
              });
            },
          },
        },
      }, transport as unknown as Parameters<typeof dispatchInbound>[1], {
        id: inboundId, guildId: "30", channelId: "20", senderId: "40",
        senderIsBot: false, text: "Please reply to me.", mentionedIds: [],
        ...(scenario.input === "attachment" ? { inboundAttachments: { attachments: [{}], failures: [] } } : {}),
        ...(scenario.input === "recording" ? { voiceMessage: { attachment: {} } } : {}),
      } as Parameters<typeof dispatchInbound>[2], (level, event) => logs.push(level + ": " + event),
      undefined, async () => ({ text: "Transcribed by Fluxer." }), () => undefined);
      const shouldSpeak = scenario.response === response || scenario.response === longResponse;
      const visibleText = scenario.appendSummary ? longText : text;
      assert.equal(await readFile(speechLog, "utf8"), shouldSpeak ? JSON.stringify(spoken) + "\n" : "");
      const failedFinal = scenario.uploadUnconfirmed || (scenario.voiceDisabled && !scenario.caption);
      const expectNotice = failedFinal && warnsOnFailedFinal;
      assert.deepEqual(hostDeliveries, [{
        kind: "final", text: shouldSpeak ? visibleText : scenario.response, voice: shouldSpeak ? true : undefined, supplement: shouldSpeak,
      }, ...(expectNotice ? [{
        kind: "final", text: partialReplyNotice, voice: undefined, supplement: false,
      }] : [])]);
      assert.equal(voiceAttempts, shouldSpeak && !scenario.voiceDisabled ? 1 : 0);
      if (scenario.appendSummary) {
        const chunks = chunkText(longText, 3900);
        assert.equal(chunks.length, 2);
        // Keep the post, receipt and status-card checks independent for diagnosis.
        await scenarioTest.test("both post and receipt parts retain the inbound reference", () => {
          assert.deepEqual(posts.slice(0, 2).map(p => p.replyTo), [inboundId, inboundId]);
          assert.deepEqual(posts.slice(0, 2).map(p => p.text), chunks);
          assert.deepEqual(receipts, [[inboundId, inboundId]]);
        });
        await scenarioTest.test("append edits the last confirmed plain text post", () => {
          assert.equal(edits.length, 1);
          assert.equal(edits[0].target, "20");
          assert.equal(edits[0].id, "202");
          assert.match(edits[0].content, /^b\n\n⏱️ /);
          assert.equal(posts.length, 2);
        });
      } else if (failedFinal) {
        assert.deepEqual(posts, expectNotice
          ? [{ kind: "text", target: "20", replyTo: inboundId, text: partialReplyNotice }]
          : [], logs.join(", "));
      } else assert.deepEqual(posts, scenario.voiceDisabled ? [{ kind: "text", target: "20", replyTo: inboundId, text }]
        : shouldSpeak ? [
        { kind: "voice", target: "20", replyTo: inboundId },
        { kind: "text", target: "20", replyTo: scenario.caption ? undefined : inboundId, text },
      ] : [
        { kind: "text", target: "20", replyTo: inboundId, text: scenario.response },
      ], logs.join(", "));
      assert.deepEqual(blockStreamingOverrides, [scenario.caption && (cfg.tts.auto === "always" || scenario.input === "attachment") ? true : undefined],
        "disable block streaming only on turns with the option enabled");
    });
  }
});
