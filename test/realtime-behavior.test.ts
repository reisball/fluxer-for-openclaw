import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { behaviorOverrides } from "../src/behavior.ts";
import { resolveAccount } from "../src/channel.ts";

test("omitted call mode and voice do not inject defaults into behavior overrides", () => {
  const target = { guildId: "11", channelId: "33", metadata: { kind: "voice" } } as const;
  assert.deepEqual(behaviorOverrides(undefined, target), {});
  assert.deepEqual(behaviorOverrides({ defaults: {
    voiceCall: { realtime: {}, output: { mode: "voiceNote" } },
    voiceNote: { showTranscript: true, transcriptStyle: "quote" },
  } }, target), { liveVoiceOutput: "voice", showVoiceTranscript: true, voiceTranscriptStyle: "quote" });
});

test("call mode and realtime voice inherit independently without changing notes, playback or room policy", () => {
  const { behaviorConfig } = resolveAccount({ channels: { "fluxer-for-openclaw": {
    behavior: { voiceCall: { mode: "agent-proxy", realtime: { speakerVoice: "shared" } } },
    accounts: { alpha: {
      behavior: { voiceCall: { realtime: { speakerVoice: "account" } } },
      communities: { "11": {
        behavior: { voiceCall: { mode: "bidi" } },
        channelTypes: { voice: { behavior: { voiceCall: { realtime: { speakerVoice: "voice-room" } } } } },
        categories: { "22": { behavior: { voiceCall: { mode: "agent-proxy", realtime: {} } } } },
        channels: {
          "33": { behavior: { voiceCall: { realtime: { speakerVoice: "channel" } } } },
          "44": { behavior: {
            voiceCall: { mode: "stt-tts", leaveWhenAlone: false, output: { mode: "call" } },
            voiceNote: { showTranscript: false, transcriptStyle: "embed" },
          } },
        },
      } },
    } },
  } } }, {}, "alpha");
  const resolve = (guildId: string, channelId: string, categoryId?: string) =>
    behaviorOverrides(behaviorConfig, { guildId, channelId, metadata: { kind: "voice", categoryId } });
  assert.deepEqual(resolve("12", "55"), { liveVoiceMode: "agent-proxy", liveSpeakerVoice: "account" });
  assert.deepEqual(resolve("11", "55"), { liveVoiceMode: "bidi", liveSpeakerVoice: "voice-room" });
  assert.deepEqual(resolve("11", "55", "22"), { liveVoiceMode: "agent-proxy", liveSpeakerVoice: "voice-room" });
  assert.deepEqual(resolve("11", "33", "22"), { liveVoiceMode: "agent-proxy", liveSpeakerVoice: "channel" });
  assert.deepEqual(resolve("11", "44"), {
    liveVoiceMode: "stt-tts", liveSpeakerVoice: "voice-room", liveVoiceOutput: "call",
    voice: { leaveWhenAlone: false }, showVoiceTranscript: false, voiceTranscriptStyle: "embed",
  });
});

test("the manifest accepts realtime options only in call behavior", async t => {
  try {
    import.meta.resolve("openclaw/plugin-sdk/json-schema-runtime");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
    return t.skip("Requires an installed OpenClaw peer SDK");
  }
  const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
  const { schema } = JSON.parse(readFileSync(new URL("../openclaw.plugin.json", import.meta.url), "utf8"))
    .channelConfigs["fluxer-for-openclaw"];
  const accepts = (value: unknown) => validateJsonSchemaValue({ schema, value }).ok;
  for (const mode of ["stt-tts", "agent-proxy", "bidi"]) {
    const behavior = { voiceCall: { mode, realtime: { speakerVoice: "voice-id" } } };
    assert.ok(accepts({ behavior, accounts: { alpha: { behavior, communities: { "11": {
      behavior, channelTypes: { voice: { behavior } }, categories: { "22": { behavior } }, channels: { "33": { behavior } },
    } } } } }));
  }
  assert.ok(accepts({ behavior: { voiceCall: { realtime: { speakerVoice: "override" } } } }));
  for (const voiceCall of [{ mode: "call" }, { speakerVoice: "voice-id" }, { output: { mode: "bidi" } },
    { realtime: { speakerVoice: " " } }, { realtime: { speakerVoice: 12 } }, { realtime: { provider: "other" } }]) {
    assert.equal(accepts({ behavior: { voiceCall } }), false, JSON.stringify(voiceCall));
  }
  assert.equal(accepts({ behavior: { voiceNote: { mode: "bidi" } } }), false);
  assert.equal(accepts({ behavior: { voiceNote: { realtime: { speakerVoice: "voice-id" } } } }), false);
  assert.equal(accepts({ accounts: { alpha: { voiceCall: { mode: "bidi" } } } }), false);
});
