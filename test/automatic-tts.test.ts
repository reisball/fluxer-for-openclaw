import { fileURLToPath } from "node:url";
import { nativeFixture } from "./fixtures/sdk-bindings.mjs";
import assert from "node:assert/strict";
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
  const bind = await nativeFixture(fileURLToPath(new URL("../../", ttsRuntime)));
  const setActivePluginRegistry = await bind("runtime", "setActivePluginRegistry");
  const createEmptyPluginRegistry = await bind("registry-empty", "createEmptyPluginRegistry");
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
