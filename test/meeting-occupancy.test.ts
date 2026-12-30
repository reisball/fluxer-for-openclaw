import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { resolveChannelAccount } from "../src/channel.ts";
import { channel } from "../src/identity.ts";
import { meetingRoster } from "../src/meeting-occupancy.ts";
import { fluxerMeetings } from "../src/meeting-transcripts.ts";

const source = { providerId: "fluxer-voice", accountId: "demo", guildId: "11", channelId: "22" };
const config = {
  transcripts: { autoStart: [{ ...source, whenOccupied: true }] },
  channels: { [channel]: { accounts: { demo: {
    origin: "https://example.test", token: "fixture", enabled: true,
    access: { communityIds: ["11"], channelIds: ["22"] },
    voiceCall: { enabled: true, agentId: "demo", communityId: "11", channelId: "22", mediaOrigin: "wss://rtc.invalid" },
  } } } },
};
const state = (user_id: string, channel_id: string | null = "22", connection_id = "one") =>
  ({ guild_id: "11", user_id, channel_id, connection_id });

test("only configured verified humans activate native occupancy, across startup, moves and reconnect", async () => {
  const edges: boolean[] = [], lookups: string[] = [];
  const life = new AbortController();
  const roster = meetingRoster(source);
  const run = { account: resolveChannelAccount(config, "demo"), ready: false, roster,
    transport: { signal: life.signal, botId: "44", voiceHuman: async (guild: string, user: string) => {
      assert.equal(guild, "11");
      lookups.push(user);
      return user === "33" ? true : user === "99" ? undefined : false;
    } } };
  const provider = fluxerMeetings({ config: () => config, lookup: () => run as any, warn: assert.fail });
  const request = { source, onOccupied: () => edges.push(true), onEmpty: () => edges.push(false), startupWaitMs: 500 };
  assert.equal((await provider.watchOccupancy!({ ...request, source: { ...source, channelId: "45" } })).ok, false);
  roster.dispatch("READY", { guilds: [{ id: "11", voice_states: [state("44"), state("55"), state("99"), state("34", "23")] }] });
  const watch = provider.watchOccupancy!(request);
  run.ready = true;
  roster.ready(true);
  const registration = await watch;
  assert.ok(registration.ok);
  await tick();
  assert.deepEqual(lookups, ["55", "99"]);
  assert.deepEqual(edges, [false]);
  const change = (s: object) => roster.dispatch("VOICE_STATE_UPDATE", s);
  change({ ...state("33"), guild_id: "12" });
  change(state("33"));
  change(state("33", "22", "two"));
  await tick();
  change(state("33", null));
  assert.deepEqual(edges, [false, true]);
  change(state("33", "23", "two"));
  assert.deepEqual(edges, [false, true, false]);
  roster.dispatch("GUILD_CREATE", { id: "11", voice_states: [state("33")] });
  await tick();
  roster.ready(false);
  roster.ready(true);
  await tick();
  roster.dispatch("GUILD_DELETE", { id: "11" });
  assert.deepEqual(edges, [false, true, false, true, false, true, false]);
  await registration.value.stop();
  await registration.value.stop();
  change(state("33"));
  await tick();
  assert.equal(edges.length, 7);
  life.abort();
});

test("departure and cancellation ignore late verification; no watcher without an explicit rule", async () => {
  const roster = meetingRoster(source), life = new AbortController();
  const member = Promise.withResolvers<boolean>();
  const edges: string[] = [];
  roster.ready(true);
  const request = { source, abortSignal: life.signal, onOccupied: () => edges.push("full"), onEmpty: () => edges.push("empty") };
  roster.subscribe(request, "44", () => member.promise, new AbortController().signal);
  roster.dispatch("VOICE_STATE_UPDATE", state("33"));
  roster.dispatch("VOICE_STATE_UPDATE", state("33", null));
  roster.dispatch("VOICE_STATE_UPDATE", state("34"));
  life.abort();
  member.resolve(true);
  await tick();
  assert.deepEqual(edges, ["empty"]);
  assert.equal(fluxerMeetings({ config: () => ({ ...config, transcripts: { enabled: false } }),
    lookup: () => undefined, warn: assert.fail }).watchOccupancy, undefined);
});
