import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { client, requireReady, tag, until } from "./client.mjs";
import { paint, sample } from "./video.mjs";

const commands = {
  join: ["join", "joined", "Joined the configured voice channel (muted).", "Komm in den Sprachkanal."],
  share: ["start", "sharing", "Sharing a new blank browser tab. Everyone in the call can see subsequent navigation.", "Teile einen neuen leeren Browsertab."],
  unshare: ["stop", "joined", "Sharing stopped. Still in the voice channel.", "Beende nur die Bildschirmfreigabe."],
  leave: ["leave", "idle", "Disconnected from the voice channel.", "Verlasse den Sprachkanal."],
};

async function during(page, track, task) {
  let complete = false;
  const [action, video] = await Promise.allSettled([
    task().finally(() => { complete = true; }),
    (async () => {
      let frames = 0;
      do {
        const s = await sample(page, "blue");
        assert.equal(s.trackId, track);
        frames += s.frames;
      } while (!complete);
      return frames;
    })(),
  ]);
  if (action.status === "rejected") throw action.reason;
  if (video.status === "rejected") throw video.reason;
  return video.value;
}

export async function share(env, scenario) {
  const v = env.voice;
  requireReady(v && await v.ready() === true);
  const viewer = await client(env, "voice");
  const owner = await client(env, "voice", "owner");
  requireReady(viewer.user !== owner.user && viewer.channel === owner.channel &&
    viewer.page.context() !== owner.page.context());
  const state = async phase => {
    await viewer.guard();
    assert.deepEqual(await v.state(), { phase, muted: phase !== "idle", camera: false, audio: false });
  };
  await state("idle");
  const natural = scenario === "natural";
  async function command(name) {
    const [action, phase, confirmation, prompt] = commands[name];
    const turn = await owner.send(natural ? prompt : "/" + name, {
      done: s => natural ? !!s && !/Working|⏳/.test(s) : s === confirmation,
    });
    requireReady(typeof v.trace === "function");
    const trace = await v.trace(turn.input, turn.reply.id);
    assert.deepEqual(trace, { action, phase, channel: owner.channel, user: owner.user,
      path: natural ? "tool-first" : "native", count: 1 });
    await state(phase);
    return turn.input;
  }
  async function denied(name, phase) {
    const turn = await viewer.send("/" + name, { quiet: true });
    assert.equal(await v.denied(turn.input, viewer.user), true);
    await state(phase);
  }
  async function watch(color) {
    await viewer.guard();
    requireReady(await v.watch(viewer.page, env.bot.id) === true);
    return sample(viewer.page, color);
  }
  async function presence(c, active) {
    await c.guard();
    requireReady(await v.presence(c.page, active) === true);
  }
  if (scenario === "commands") {
    await denied("join", "idle");
    await denied("share", "idle");
    await owner.send("/share extra", { done: s => s === "Usage: /share (no arguments)." });
    await state("idle");
  }
  await presence(viewer, true);
  if (scenario === "commands" || scenario === "empty") await presence(owner, true);
  if (scenario === "commands" || natural) await command("join");
  const before = await v.tabs();
  const input = await command("share");
  const added = (await v.tabs()).filter(id => !before.includes(id));
  requireReady(added.length === 1 && !!added[0]);
  const source = await v.source(added[0], input);
  requireReady(source.url() === "about:blank");
  await paint(source, "blue");
  let s = await watch("blue");
  let frames = s.frames;
  if (scenario === "commands") {
    await presence(viewer, false);
    await state("sharing");
    await presence(viewer, true);
    s = await watch("blue");
    frames += s.frames;
    await denied("unshare", "sharing");
    await denied("leave", "sharing");
    frames += await during(viewer.page, s.trackId, async () => {
      await viewer.send(tag(), { mention: false, quiet: true });
      const nonce = tag();
      await viewer.send("Antworte nur mit " + nonce, { done: text => text === nonce });
    });
    await paint(source, "orange");
    await v.waitColor(viewer.page, "orange");
    const next = await sample(viewer.page, "orange");
    assert.equal(next.trackId, s.trackId);
    frames += next.frames;
  }
  if (scenario === "empty") {
    requireReady(await v.defaultPolicy() === true);
    await presence(owner, false);
    await state("sharing");
    const start = Date.now();
    await presence(viewer, false);
    await presence(viewer, true);
    assert.ok(Date.now() - start < 10000);
    await sleep(Math.max(0, 11000 - (Date.now() - start)));
    await state("sharing");
    frames += (await watch("blue")).frames;
    await presence(viewer, false);
    // Compare authoritative transition timestamps, not browser click latency.
    const elapsed = await v.emptyStopMs(input);
    assert.ok(Number.isFinite(elapsed) && elapsed >= 10000 && elapsed <= 13000);
    await state("joined");
    await presence(viewer, true);
    await state("joined");
  } else if (scenario === "tabLoss") {
    await v.closeSource(added[0], input);
    await until(async () => (await v.state()).phase === "idle", 15000);
    await sleep(15000);
    await state("idle");
    return { input, frames };
  } else if (scenario !== "autoJoin") {
    await command("unshare");
  }
  await command("leave");
  await v.closeSource(added[0], input);
  const nonce = tag();
  await viewer.send("Antworte nur mit " + nonce, { done: text => text === nonce });
  return { input, frames };
}
