import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import {
  defaultAttachmentLimits, inboundAttachmentBatchTimeoutMs, INBOUND_ATTACHMENT_BATCH_TIMEOUT_MS,
  MAX_ATTACHMENT_TRANSFER_BYTES, mediaTransferTimeoutMs,
} from "../src/attachment-limits.ts";
import {
  attachmentFailureNotice, releaseStoredAttachments, storeAttachments, type InboundAttachment,
} from "../src/inbound-attachments.ts";
import { transferClock } from "./fixtures/transfer-clock.ts";

const origin = "https://fluxer.invalid";

function file(id: string): InboundAttachment {
  return {
    id, fileName: id + ".txt", size: 1, kind: "file", contentType: "text/plain",
    url: origin + "/attachments/22/" + id + "/" + id + ".txt",
  };
}

test("one maximum-size file fits the message budget even with raised limits", () => {
  const size = MAX_ATTACHMENT_TRANSFER_BYTES;
  const raised = { ...defaultAttachmentLimits, maxFileBytes: size, maxTotalBytes: size };
  assert.equal(INBOUND_ATTACHMENT_BATCH_TIMEOUT_MS, 300_000);
  assert.equal(inboundAttachmentBatchTimeoutMs([{ size: 50_000_000 }], defaultAttachmentLimits), 300_000);
  assert.equal(inboundAttachmentBatchTimeoutMs([{ size }], raised), 2_040_000);
  assert.ok(inboundAttachmentBatchTimeoutMs([{ size }], raised) > mediaTransferTimeoutMs(size));
  assert.equal(inboundAttachmentBatchTimeoutMs([{ size: 1 }, { size: 1 }], raised), 300_000);
});

for (const mode of ["expiry during read", "expiry during write", "cancel during write"]) {
  test(`one batch deadline: ${mode}`, { timeout: 5000 }, async t => {
    const clock = transferClock(t);
    const lifetime = new AbortController();
    const dir = mkdtempSync(join(tmpdir(), "fluxer-batch-"));
    t.after(() => rmSync(dir, { force: true, recursive: true }));
    const ready = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const settled = Promise.withResolvers<void>();
    const completed = Array.from({ length: 33 }, (_, i) => file(String(100 + i)));
    const expected = completed.map(item => item.fileName);
    const held = file("201");
    let cancelled = false;
    let active: AbortSignal;
    let commitAllowed: () => void;
    const fetch = t.mock.method(globalThis, "fetch", async (url: string, { signal }: RequestInit) => {
      if (url === file("99").url) return new Response(null, { status: 404 });
      if (url !== held.url) {
        clock.tick(9000); // 297 s across completed files; no idle or individual timeout.
        return new Response("a");
      }
      active = signal!;
      if (mode !== "expiry during read") return new Response("a");
      return new Response(new ReadableStream({
        pull() { ready.resolve(); }, // Ignore the fetch signal; the reader still needs cancellation.
        cancel() { cancelled = true; },
      }, { highWaterMark: 0 }));
    });

    const pending = storeAttachments([file("99"), ...completed, held, file("202")], [origin], "22", lifetime.signal,
      async (stream, contentType, _dir, _limit, name, _hint, options) => {
        const path = join(dir, name!);
        const temp = path + ".tmp";
        writeFileSync(temp, "");
        try {
          for await (const chunk of stream) writeFileSync(temp, chunk as Uint8Array);
          options!.assertCommitAllowed!();
          if (name === held.fileName) {
            commitAllowed = options!.assertCommitAllowed!;
            ready.resolve();
            await finish.promise; // Publish late despite cancellation, without another check.
          }
          renameSync(temp, path);
          return { id: name!, path, size: 1, contentType };
        } finally {
          rmSync(temp, { force: true });
          if (name === held.fileName) settled.resolve();
        }
      });

    await ready.promise;
    clock.tick(2999);
    assert.equal(active!.aborted, false);
    assert.deepEqual(readdirSync(dir).sort(), [...expected, "201.txt.tmp"]);
    if (mode === "cancel during write") lifetime.abort();
    else clock.tick(1);
    const result = await pending; // Must settle without releasing the writer.
    t.after(() => releaseStoredAttachments(result.stored));
    assert.equal(active!.aborted, true);
    assert.equal(fetch.mock.callCount(), completed.length + 2);
    if (mode === "cancel during write") {
      assert.deepEqual(result, { stored: [], failures: new Set() });
      assert.deepEqual(readdirSync(dir), ["201.txt.tmp"]);
    } else {
      assert.equal(lifetime.signal.aborted, false);
      assert.deepEqual(result.stored.map(f => f.fileName), expected);
      assert.deepEqual(result.failures, new Set(["unavailable", "batchTimeout"]));
      assert.equal(attachmentFailureNotice(result.failures),
        "Some Fluxer attachments couldn’t be processed: no longer available from Fluxer; attachment preparation timed out; unfinished files were skipped.");
    }
    if (mode === "expiry during read") assert.equal(cancelled, true);
    else assert.throws(commitAllowed!);
    finish.resolve();
    await settled.promise;
    await setImmediate();
    const retained = mode === "cancel during write" ? [] : expected;
    assert.deepEqual(readdirSync(dir).sort(), retained);
    assert.deepEqual(result.stored.map(f => f.fileName), retained);
    assert.equal(fetch.mock.callCount(), completed.length + 2);
  });
}
