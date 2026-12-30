import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { meetingQueue } from "../src/meeting-audio.ts";

const session = { sessionId: "test", source: { providerId: "fluxer-voice" },
  startedAt: "2026-01-01T10:00:00Z" };

for (const drain of [false, true]) {
  const count = drain ? 10 : 4;
  test((drain ? "operator stop" : "disconnect") + " preserves finished text behind a stalled first clip", async () => {
    const stalled = Promise.withResolvers<string>();
    const events: string[] = [];
    let warnings = 0;
    const queue = meetingQueue({ session, async onUtterance(item) {
      await tick();
      events.push(item.speaker.id + ":" + item.text);
    } }, async (_slot, clip) => clip.startedAt === 0 ? stalled.promise : "said " + clip.startedAt, () => { warnings++; });
    for (let i = 0; i < count; i++) queue.submit(String(i + 10), { bytes: Buffer.of(i), startedAt: i, durationMs: 10 });
    await tick();
    assert.deepEqual(events, []);
    // Keep the test alive through the real, unref'ed STT drain deadline.
    const keepAlive = setTimeout(() => {}, 16000);
    try { await queue.stop(drain); } finally { clearTimeout(keepAlive); }
    events.push("stopped");
    stalled.resolve("late");
    queue.submit("99", { bytes: Buffer.of(99), startedAt: 99, durationMs: 10 });
    await tick();
    assert.deepEqual(events, [...Array.from({ length: count - 1 }, (_, i) => (11 + i) + ":said " + (i + 1)), "stopped"]);
    assert.ok(warnings > 0);
  });
}
