import test from "node:test";
import assert from "node:assert/strict";
import { ChannelType, PermissionFlags, Routes } from "@fluxerjs/core";
import { inspectVoiceSession } from "../src/voice-session.ts";

const policy = { guildId: "11", channelId: "22", liveSpeakerId: "44", screenShare: false, agentId: "demo", mediaOrigin: "wss://rtc.invalid" };
const rights = PermissionFlags.ViewChannel | PermissionFlags.ReadMessageHistory | PermissionFlags.SendMessages;
test("voice invitations require a unique same-community text room, equivalent visibility and current member rights", async () => {
  const voice = { id: "22", guild_id: "11", type: ChannelType.GuildVoice, permission_overwrites: [] };
  const text = { ...voice, id: "23", type: ChannelType.GuildText, name: "dev" };
  const guild = { id: "11", owner_id: "77", roles: [{ id: "11", permissions: String(rights) }] };
  const data = new Map<string, unknown>([
    [Routes.guildChannels("11"), [voice, text]], [Routes.guild("11"), guild],
    [Routes.guildMember("11", "44"), { user: { id: "44" }, roles: [] }],
    [Routes.guildMemberMe("11"), { user: { id: "99", bot: true }, roles: [] }],
  ]);
  const inspect = (name = "#dev") => inspectVoiceSession(policy, name, "99", async path => data.get(path));
  for (const name of ["#dev", "<#23>", "23"]) assert.equal(await inspect(name), "23");
  await assert.rejects(inspect("22"));
  for (const wrong of ["#Dev", "#de", "Other/#dev"]) await assert.rejects(inspect(wrong));
  const overwrite = { id: "11", type: 0, allow: "0", deny: String(PermissionFlags.ViewChannel) };
  for (const rooms of [[text], [voice, text, { ...text, id: "24" }], [voice, { ...text, guild_id: "12" }],
    [voice, { ...text, permission_overwrites: [overwrite] }], [voice, { ...text, type: ChannelType.PublicThread }]]) {
    data.set(Routes.guildChannels("11"), rooms);
    await assert.rejects(inspect());
  }
  data.set(Routes.guildChannels("11"), [voice, text]);
  guild.roles[0].permissions = String(rights & ~PermissionFlags.SendMessages);
  await assert.rejects(inspect());
  guild.roles[0].permissions = String(rights);
  data.delete(Routes.guildMember("11", "44"));
  await assert.rejects(inspect());
});
