import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

let ttsRuntime: string | undefined;
try {
  ttsRuntime = import.meta.resolve("openclaw/plugin-sdk/tts-runtime");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
}

test("the installed SDK selects native voice for supported automatic TTS audio files", {
  skip: !ttsRuntime && !process.env.OPENCLAW_SDK_ROOT && "Requires an installed OpenClaw peer SDK",
}, async t => {
  assert.ok(ttsRuntime, "The pinned OpenClaw SDK must be resolvable");
  const { version } = JSON.parse(await readFile(new URL("../../package.json", ttsRuntime), "utf8"));
  // Only test setup uses private exact-version registry bindings (as in smoke-dm-reply.mjs).
  const bindings = {
    "2026.11.12": ["runtime-Bt3Mq61b.mjs", "registry-empty-DczuQDzf.mjs"],
    "2026.12.1": ["runtime-Bp-aPyRe.mjs", "registry-empty-BemZ6KCg.mjs"],
    "2026.12.2": ["runtime-DLcc1auB.mjs", "registry-empty-BemZ6KCg.mjs"],
    "2026.12.3": ["runtime-BvoNjTSv.mjs", "registry-empty-BemZ6KCg.mjs"],
    "2026.12.4": ["runtime-BCCj-bjv.mjs", "registry-empty-BemZ6KCg.mjs"],
    "2026.12.6-beta.1": ["runtime-D0gucSw7.mjs", "registry-empty-CyuxTfD4.mjs"],
  }[version];
  if (!bindings && !process.env.OPENCLAW_SDK_ROOT) return t.skip("Requires a pinned SDK smoke version");
  assert.ok(bindings, "Update native TTS smoke bindings for " + version);
  const hostModule = (name: string) => import(new URL("../" + name, ttsRuntime).href);
  const { C: setActivePluginRegistry } = await hostModule(bindings[0]);
  const { t: createEmptyPluginRegistry } = await hostModule(bindings[1]);
  const { testApi } = await import("openclaw/plugin-sdk/tts-runtime");
  const { plugin } = await import("../src/index.ts");
  const registry = createEmptyPluginRegistry();
  registry.channels.push({ pluginId: plugin.id, plugin, source: "fluxer-tts-fixture" });
  setActivePluginRegistry(registry, "fluxer-tts-fixture");
  t.after(() => setActivePluginRegistry(createEmptyPluginRegistry(), "fluxer-tts-reset"));

  // Exercise the host's actual target choice and final audioAsVoice predicate,
  // stubbing only provider-result metadata (no provider or Fluxer calls).
  const target = testApi.resolveTtsSynthesisTarget(plugin.id);
  assert.equal(target, "audio-file");
  for (const [fileExtension, outputFormat, expected] of [
    [".mp3", "mp3", true], // ordinary OpenAI audio-file output
    [".wav", "wav", true],
    [".mp3", "mp3_44100_128", true], // ElevenLabs variant uses its file extension
    [".ogg", "ogg", true],
    [".opus", "opus", true], // Ogg/Opus can use either extension
    [".webm", "webm", true],
    [".m4a", "m4a", true],
    [".aac", "aac", true],
    [".pcm", "pcm", false],
    [".flac", "flac", false],
  ] as const) {
    await t.test(`${fileExtension} (${outputFormat}) => ${expected ? "voice" : "ordinary media"}`, () => {
      assert.equal(testApi.shouldDeliverTtsAsVoice({
        channel: plugin.id, target, fileExtension, outputFormat, voiceCompatible: false,
      }), expected);
    });
  }
});
