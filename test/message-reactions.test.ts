import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { prepareMessageReactions } from "../src/message-reactions.ts";

type Params = Parameters<typeof prepareMessageReactions>[0];
let skip = false;
try {
  import.meta.resolve("openclaw/plugin-sdk/channel-feedback");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
  skip = true;
}

async function fixture({ messageId = "101", cfg = {}, behavior, direct = false, mentioned = true, denied = false }: {
  messageId?: string; cfg?: Params["cfg"]; behavior?: Params["behavior"]; direct?: boolean; mentioned?: boolean; denied?: boolean;
} = {}) {
  const events: string[] = [];
  const start = await prepareMessageReactions({
    agentId: "fixture", cfg, behavior, mentioned,
    message: { scope: direct ? "direct" : "community", channelId: "22", id: messageId } as Params["message"],
    transport: {
      async setOwnReaction(channel, id, emoji, remove) {
        assert.equal(channel, "22");
        assert.equal(id, messageId);
        events.push((remove ? "-" : "+") + emoji);
        if (denied) throw new Error("forbidden");
      },
    } as Params["transport"],
    onError: () => events.push("error"),
  });
  assert.deepEqual(events, [], "no acknowledgement during preparation");
  const status = start?.();
  await setImmediate();
  return { events, status };
}

test("SDK acknowledgement scopes apply equally to static and status reactions", { skip }, async () => {
  for (const [scope, expected] of [
    [undefined, [true, false, false]], ["group-mentions", [true, false, false]],
    ["group-all", [true, true, false]], ["direct", [false, false, true]], ["all", [true, true, true]],
    ["off", [false, false, false]], ["none", [false, false, false]],
  ] as const) {
    for (const enabled of [true, false]) {
      for (const [index, allowed] of expected.entries()) {
        const { events, status } = await fixture({ direct: index === 2, mentioned: index === 0,
          cfg: { messages: { ackReactionScope: scope, statusReactions: { enabled } } } });
        assert.deepEqual(events, allowed ? ["+👀"] : [], String(scope));
        assert.equal(!!status, allowed && enabled);
        status?.finish("aborted");
      }
    }
  }
});

test("global, identity and behavior emoji, explicit disable and rejected reaction", { skip }, async () => {
  const agents = { list: [{ id: "fixture", identity: { emoji: "🌌" } }] };
  assert.deepEqual((await fixture({ cfg: { agents } })).events, ["+🌌"]);
  assert.deepEqual((await fixture({ cfg: { agents, messages: { ackReaction: "" } } })).events, []);
  const cfg = { agents, messages: { ackReaction: "💚", statusReactions: { enabled: true } } };
  assert.deepEqual((await fixture({ cfg, behavior: { ackReaction: "" } })).events, []);
  const ack = await fixture({ cfg, direct: true, denied: true,
    behavior: { ackReactionScope: "direct", ackReaction: "💜", statusReactions: { enabled: false } } });
  assert.equal(ack.status, undefined);
  assert.deepEqual(ack.events, ["+💜", "error"]);
});

test("status overrides inherit global enablement and leave unspecified SDK defaults intact", { skip }, async t => {
  const { DEFAULT_EMOJIS } = await import("openclaw/plugin-sdk/channel-feedback");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const overrides = {
    ackReaction: "💚",
    statusReactions: {
      emojis: { queued: "📥", web: "🔎", done: "🎉" },
      timing: { debounceMs: 20, stallSoftMs: 100 },
    },
  };
  const ack = await fixture({ behavior: overrides });
  assert.equal(ack.status, undefined);
  assert.deepEqual(ack.events, ["+💚"]);

  const { events, status } = await fixture({
    cfg: { messages: { statusReactions: { enabled: true } } }, behavior: overrides,
  });
  assert.ok(status);
  assert.deepEqual(events, ["+📥"]);
  status.options.onPreparedAgentRunStart({ runId: "one" });
  t.mock.timers.tick(19);
  await setImmediate();
  assert.deepEqual(events, ["+📥"]);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(events.at(-1), "+" + DEFAULT_EMOJIS.thinking);
  status.options.onToolStart({ name: "web_search" });
  t.mock.timers.tick(20);
  await setImmediate();
  assert.equal(events.at(-1), "+🔎");
  t.mock.timers.tick(80);
  await setImmediate();
  assert.equal(events.at(-1), "+" + DEFAULT_EMOJIS.stallSoft);
  status.finish("delivered");
  await setImmediate();
  assert.equal(events.filter(e => e.startsWith("+")).at(-1), "+🎉");
  assert.deepEqual(events.filter(e => e.startsWith("-")).sort(),
    ["-📥", "-" + DEFAULT_EMOJIS.thinking, "-🔎", "-" + DEFAULT_EMOJIS.stallSoft].sort());
});

const behavior = { statusReactions: { enabled: true } };
test("native status controller observes tools and compaction without claiming progress", { skip }, async t => {
  const { DEFAULT_TIMING, DEFAULT_EMOJIS, resolveToolEmoji } = await import("openclaw/plugin-sdk/channel-feedback");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const tick = async () => { t.mock.timers.tick(DEFAULT_TIMING.debounceMs + 1); await setImmediate(); };
  const { events, status } = await fixture({ behavior });
  assert.ok(status);
  const { options } = status;
  options.onPreparedAgentRunStart({ runId: "one" });
  await tick();
  assert.equal(events.at(-1), "+" + DEFAULT_EMOJIS.thinking);
  assert.equal(options.onToolStart({ name: "web_search" }), false);
  assert.equal(options.onItemEvent({ kind: "tool", phase: "start", name: "web_search" }), false);
  await tick();
  assert.equal(events.at(-1), "+" + resolveToolEmoji("web_search", DEFAULT_EMOJIS));
  assert.equal(options.onCompactionStart(), false);
  await tick();
  assert.equal(events.at(-1), "+" + DEFAULT_EMOJIS.compacting);
  assert.equal(options.onCompactionEnd(), false);
  options.onAgentRunTerminalOutcome("completed");
  status.finish("unknown");
  await setImmediate();
  assert.deepEqual(events.filter(e => e.startsWith("+")).at(-1), "+✅");
  assert.deepEqual(events.filter(e => e.startsWith("-")).sort(),
    ["-👀", "-" + DEFAULT_EMOJIS.thinking, "-" + resolveToolEmoji("web_search", DEFAULT_EMOJIS), "-" + DEFAULT_EMOJIS.compacting].sort());
  t.mock.timers.tick(DEFAULT_TIMING.doneHoldMs + DEFAULT_TIMING.stallHardMs);
});

test("error, abort, queued handoff and a different run never signal false completion", { skip }, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const mode of ["failed", "aborted", "queued", "other", "delivery"] as const) {
    const { events, status } = await fixture({ behavior });
    assert.ok(status);
    status.options.onPreparedAgentRunStart({ runId: "one" });
    if (mode === "queued") status.options.onQueuedFollowupAdmitted();
    if (mode === "other") status.options.onPreparedAgentRunStart({ runId: "two" });
    status.options.onAgentRunTerminalOutcome(mode === "failed" ? "failed" : "completed");
    status.finish(mode === "delivery" ? "failed" : mode === "aborted" ? "aborted" : "delivered");
    await setImmediate();
    assert.equal(status.options.onToolStart({ name: "web_search" }), false);
    assert.equal(status.options.onCompactionStart(), false);
    assert.equal(status.options.onCompactionEnd(), false);
    t.mock.timers.tick(60_000);
    await setImmediate();
    assert.deepEqual(events, mode === "failed" || mode === "delivery" ? ["+👀", "+❌", "-👀"]
      : mode === "aborted" ? ["+👀", "-👀"] : ["+👀"], mode);
  }
});

test("late queued outcomes from A do not settle the next message B", { skip }, async t => {
  const { DEFAULT_TIMING } = await import("openclaw/plugin-sdk/channel-feedback");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const result of ["delivered", "failed", "aborted", "unknown"] as const) {
    const a = await fixture({ behavior });
    const b = await fixture({ behavior, messageId: "102" });
    assert.ok(a.status && b.status);
    a.status.options.onPreparedAgentRunStart({ runId: "A" });
    a.status.options.onQueuedFollowupAdmitted();
    b.status.options.onPreparedAgentRunStart({ runId: "B" });
    const before = [...b.events];
    a.status.options.onAgentRunTerminalOutcome("completed");
    a.status.finish(result);
    await setImmediate();
    assert.deepEqual(b.events, before);
    assert.ok(!a.events.includes("+✅"));
    b.status.finish("delivered");
    await setImmediate();
    assert.equal(b.events.filter(event => event === "+✅").length, 1);
    const previous = a.events.length;
    t.mock.timers.tick(DEFAULT_TIMING.doneHoldMs + DEFAULT_TIMING.stallHardMs + 100);
    await setImmediate();
    assert.ok(!a.events.slice(previous).some(event => event.startsWith("+")), "stale status on A");
  }
});
