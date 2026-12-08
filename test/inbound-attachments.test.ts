import { transferClock } from "./fixtures/transfer-clock.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { storeAttachments, DEFAULT_ATTACHMENT_FILE_BYTES, normalizeAttachments } from "../src/inbound-attachments.ts";

import { fixturePdf, textBytes } from "./fixtures/documents.ts";
import { zipBytes } from "./fixtures/archive.ts";
const origin = "https://fluxer.invalid:8443";
const channelId = "22";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mNgYPgPAAEDAQA2dBFAAAAAAElFTkSuQmCC", "base64");
const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABQf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCOALiMf//Z", "base64");
const webp = Buffer.from("UklGRjoAAABXRUJQVlA4IC4AAACQAQCdASoBAAEAAUAmJaACdLoAA5gA/vtV4/+lwf/S4P/pcH/pcH8bss4bpAAA", "base64");
const base = origin + "/media/attachments/22/";
const signed = "?hm=" + "a".repeat(64) + "&ex=ffffffff&is=69fa5335";

function wire(id = "31", filename = "photo.png", size = png.length, content_type = "image/png") {
  return { id, filename, size, content_type, url: base + id + "/" + encodeURIComponent(filename), expires_at: null };
}

function normalizeFiles(raw: unknown, origin: string, channelId: string) {
  return normalizeAttachments(raw, [origin], channelId).attachments;
}

async function captureAttachments(
  items: Parameters<typeof storeAttachments>[0], origins: string[], channelId: string, signal: AbortSignal,
  limits?: Parameters<typeof storeAttachments>[5],
) {
  const buffers: Buffer[] = [];
  const { stored } = await storeAttachments(items, origins, channelId, signal, async (stream, contentType) => {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array));
    const buffer = Buffer.concat(chunks);
    const id = String(buffers.push(buffer) - 1);
    return { id, path: id, size: buffer.length, contentType };
  }, limits);
  return stored.map(({ path, ...file }) => ({ ...file, bytes: buffers[Number(path)] }));
}

function run(raw: unknown, signal = new AbortController().signal) {
  return captureAttachments(normalizeFiles(raw, origin, channelId), [origin], channelId, signal);
}

test("only same-origin exact current-channel CDN attachments with valid metadata normalize", () => {
  const item = wire();
  for (const bad of [
    { id: 31 }, { id: "0" }, { filename: "/" }, { filename: "im\u0000age.png" }, { filename: "extra.png" },
    { size: DEFAULT_ATTACHMENT_FILE_BYTES + 1 }, { size: 0 }, { size: 1.5 }, { size: "1" }, { size: Infinity },
    { expired: true }, { expired: "false" }, { expires_at: "yesterday" }, { expires_at: "2000-01-01T00:00:00Z" },
    { url: null, proxy_url: item.url }, { url: item.url + "#" }, { url: item.url.replace("https:", "http:") },
    { url: item.url.replace("fluxer.invalid", "u:p@fluxer.invalid") },
    { url: item.url.replace("fluxer.invalid", "other.invalid") }, { url: item.url.replace(":8443", ":443") },
    { url: item.url.replace("/22/", "/23/") }, { url: item.url.replace("/31/", "/32/") },
    { url: item.url.replace("/media/", "/ignored/../media/") },
    { url: item.url.replace("photo.png", "%2e%2e/photo.png") }, { url: item.url.replace("photo.png", "bad%2fphoto.png") },
    { url: item.url.replace("photo.png", "%zz") }, { url: item.url + "?width=10" },
    { url: item.url + signed.replace("ffffffff", "00000001") }, { url: item.url + signed + "&mt=bad" },
    { url: item.url + signed.replace("is=", "ex=") },
    { url: origin + "/api/v1/channels/22/attachments/31/photo.png?mid=100" },
  ]) assert.deepEqual(normalizeFiles([{ ...item, ...bad }], origin, channelId), [], JSON.stringify(bad));
  assert.deepEqual(normalizeFiles(null, origin, channelId), []);
  const encoded = wire("33", "café image.png");
  const direct = { ...wire("34"), url: origin + "/attachments/22/34/photo.png" };
  assert.deepEqual(normalizeFiles([null, item, item, encoded, direct, wire("35")], origin, channelId)
    .map(attachment => [attachment.id, attachment.fileName, attachment.url]),
    [["31", "photo.png", item.url], ["33", encoded.filename, encoded.url], ["34", "photo.png", direct.url], ["35", "photo.png", wire("35").url]]);
});

test("downloads genuine PNG, JPEG and WebP in order, without credentials or redirect following", async t => {
  const candidates = [
    { ...wire(), url: wire().url + signed },
    wire("32", "second.jpg", jpeg.length, "image/jpeg"),
    wire("33", "third.webp", webp.length, "image/webp"),
  ];
  const fixtures = [png, jpeg, webp];
  let index = 0;
  const fetch = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const candidate = candidates[index];
    const bytes = fixtures[index++];
    assert.equal(url, candidate.url);
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    assert.equal(new Headers(init.headers).has("Authorization"), false);
    assert.equal(new Headers(init.headers).has("Cookie"), false);
    // Deliberately fragment both headers and trailers across chunk boundaries.
    return new Response(new ReadableStream({
      start(controller) {
        for (let offset = 0; offset < bytes.length; offset += 3) controller.enqueue(bytes.subarray(offset, offset + 3));
        controller.close();
      },
    }), { headers: { "Content-Type": candidate.content_type, "Content-Length": String(bytes.length) } });
  });
  assert.deepEqual(await run(candidates), candidates.slice(0, 3).map((item, i) => ({
    kind: "image", fileName: item.filename, contentType: item.content_type, bytes: fixtures[i],
  })));
  assert.equal(fetch.mock.callCount(), 3);
  assert.notEqual(fetch.mock.calls[0].arguments[1].signal, fetch.mock.calls[2].arguments[1].signal);
});

test("bad MIME, bytes, size, redirects and unavailable responses are never returned as media", async t => {
  const item = wire();
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null));
  for (const buildResponse of [
    () => new Response(png, { headers: { "Content-Type": "text/plain" } }),
    () => new Response(webp, { headers: { "Content-Type": "image/png" } }),
    () => new Response(Buffer.alloc(png.length, 65), { headers: { "Content-Type": "image/png" } }),
    () => new Response(png, { headers: { "Content-Type": "image/png", "Content-Length": "70" } }),
    () => new Response(png, { headers: { "Content-Type": "image/png", "Content-Length": "70, 69" } }),
    () => new Response(png.subarray(0, -1), { headers: { "Content-Type": "image/png" } }),
    () => new Response(Buffer.concat([png, Buffer.from([0])]), { headers: { "Content-Type": "image/png" } }),
    () => new Response(png, { headers: { "Content-Type": "image/png", "Content-Encoding": "gzip" } }),
    () => new Response(null, { status: 302, headers: { Location: item.url } }),
    () => Object.defineProperty(new Response(png, { headers: { "Content-Type": "image/png" } }), "redirected", { value: true }),
    () => new Response(null, { status: 403 }),
    () => new Response(null, { status: 404 }),
    () => new Response(null, { status: 410 }),
  ]) {
    const response = buildResponse();
    fetch.mock.mockImplementationOnce(async () => response);
    assert.deepEqual(await run([item]), []);
  }
  fetch.mock.mockImplementationOnce(async () => { throw new Error("private signed URL"); });
  assert.deepEqual(await run([item]), []);
});

test("oversized streams are rejected and cancelled", async t => {
  const fetch = t.mock.method(globalThis, "fetch");

  let cancelled = false;
  fetch.mock.mockImplementationOnce(async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(Buffer.alloc(png.length + 1)); },
    cancel() { cancelled = true; },
  }), { headers: { "Content-Type": "image/png" } }));
  assert.deepEqual(await run([wire()]), []);
  assert.equal(cancelled, true);
});

test("a 4 MB inbound file streams at 2 Mbit/s for 16 seconds", async t => {
  const clock = transferClock(t);
  // Pad a RIFF/WebP with an unknown chunk so this transfer test runs
  // without the optional SDK MIME detector used for large generic files.
  const bytes = Buffer.alloc(4_000_000);
  webp.copy(bytes);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("JUNK", webp.length);
  bytes.writeUInt32LE(bytes.length - webp.length - 8, webp.length + 4);
  let offset = 0;
  t.mock.method(globalThis, "fetch", async (_url: string, { signal }: RequestInit) =>
    new Response(new ReadableStream({
      pull(controller) {
        clock.tick(1_000);
        signal!.throwIfAborted();
        controller.enqueue(bytes.subarray(offset, offset + 250_000));
        offset += 250_000;
        if (offset === bytes.length) controller.close();
      },
    }), { headers: { "Content-Type": "image/webp" } }));
  const files = await run([wire("31", "slow.webp", bytes.length, "image/webp")]);
  assert.deepEqual(files.map(file => file.bytes.length), [4_000_000]);
});

test("three sequential eight-second attachment bodies finish in 24 seconds", async t => {
  const clock = transferClock(t);
  const items = [wire("31"), wire("32"), wire("33")];
  t.mock.method(globalThis, "fetch", async (_url: string, { signal }: RequestInit) =>
    new Response(new ReadableStream({
      pull(controller) {
        clock.tick(8_000);
        signal!.throwIfAborted();
        controller.enqueue(png);
        controller.close();
      },
    }), { headers: { "Content-Type": "image/png" } }));
  assert.deepEqual((await run(items)).map(file => file.bytes), items.map(() => png));
});

test("body progress cannot extend the absolute size-scaled deadline", async t => {
  const clock = transferClock(t);
  let offset = 0;
  let observed: AbortSignal | undefined;
  t.mock.method(globalThis, "fetch", async (_url: string, { signal }: RequestInit) => {
    observed = signal!;
    return new Response(new ReadableStream({
      pull(controller) {
        clock.tick(4_000);
        signal!.throwIfAborted();
        controller.enqueue(png.subarray(offset, ++offset));
        if (offset === png.length) controller.close();
      },
    }, { highWaterMark: 0 }), { headers: { "Content-Type": "image/png" } });
  });
  assert.deepEqual(await run([wire()]), []);
  assert.equal(offset, 2);
  assert.equal(observed?.aborted, true);
});

test("a stalled body times out without consuming its sibling's deadline", async t => {
  const clock = transferClock(t);
  const started = Promise.withResolvers<void>();
  let first: AbortSignal;
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url: string, { signal }: RequestInit) => {
    if (++calls === 2) return new Response(png, { headers: { "Content-Type": "image/png" } });
    first = signal!;
    return new Response(new ReadableStream({
      start(controller) { signal!.addEventListener("abort", () => controller.error(signal!.reason), { once: true }); },
      pull() { started.resolve(); },
    }));
  });
  const pending = run([wire("31", "slow.bin", 50_000_000, "application/octet-stream"), wire("32")]);
  await started.promise;
  clock.tick(9_999); // No bytes: do not wait for the full 210-second size budget.
  assert.equal(first!.aborted, false);
  clock.tick(1);
  assert.equal(first!.aborted, true);
  assert.deepEqual((await pending).map(file => file.bytes), [png]);
});

test("two timed-out header waits stop the batch before another fetch", async t => {
  const clock = transferClock(t);
  const started = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url: string, { signal }: RequestInit) => {
    started[calls++]?.resolve();
    return new Promise<Response>((_, reject) => {
      signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
    });
  });
  const items = ["31", "32", "33"].map(id => wire(id, "large.bin", 50_000_000, "application/octet-stream"));
  const pending = storeAttachments(normalizeFiles(items, origin, channelId), [origin], channelId,
    new AbortController().signal, async () => { throw new Error("unexpected writer"); });
  for (const attempt of started) {
    await attempt.promise;
    clock.tick(10_000);
  }
  assert.deepEqual(await pending, { stored: [], failures: new Set(["unreadable"]) });
  assert.equal(calls, 2);
});

test("lifetime cancellation during headers prevents subsequent attachment I/O", async t => {
  const lifetime = new AbortController();
  const fetch = t.mock.method(globalThis, "fetch", async (_url: string, { signal }: RequestInit) => {
    lifetime.abort();
    signal!.throwIfAborted();
  });
  assert.deepEqual(await run([wire(), wire("32")], lifetime.signal), []);
  assert.equal(fetch.mock.callCount(), 1);
});

test("generic files and images share admission, regardless of extension or missing MIME", () => {
  const longUnicodeImage = "界".repeat(90) + ".png"; // Under 255 characters, over 255 UTF-8 bytes.
  const mixed = normalizeAttachments([
    { ...wire("31", "café.zip", zipBytes.length), content_type: null },
    wire("32", longUnicodeImage),
    wire("33", "résumé.TXT", textBytes.length, "text/plain; charset=UTF-8"),
    wire("34", "../fourth.pdf", 700, "application/pdf"),
  ], [origin], channelId, { maxCount: 4, maxFileBytes: 800, maxTotalBytes: 3200 });
  assert.deepEqual(mixed.attachments.map(({ kind, fileName, contentType }) => [kind, fileName, contentType]),
    [["file", "café.zip", "application/octet-stream"], ["image", longUnicodeImage, "image/png"],
      ["file", "résumé.TXT", "text/plain"]]);
  assert.deepEqual(mixed.failures, new Set(["unreadable"]));
  for (const bad of [
    wire("34", "../a.zip", zipBytes.length, "application/zip"),
    { ...wire("34", "a.zip", zipBytes.length, "application/zip"), expired: true },
    { ...wire("34", "a.zip", zipBytes.length, "application/zip"), url: "https://other.invalid/a.zip" },
  ]) assert.deepEqual(normalizeAttachments([bad], [origin], channelId),
    { attachments: [], failures: new Set(["unreadable"]) });
});

test("copies ZIP and arbitrary document bytes unchanged, retaining good siblings after a failed transfer", async t => {
  const arbitrary = Buffer.from([0xc3, 0x28, 0]);
  const candidates = [
    wire("31", "gone.zip", zipBytes.length, "application/zip"),
    wire("32", "café.zip", zipBytes.length, "application/octet-stream"),
    wire("33", "bytes.txt", arbitrary.length, "text/plain"),
  ];
  const responses = [
    new Response(null, { status: 410 }),
    new Response(zipBytes, { headers: { "Content-Type": "application/zip" } }),
    new Response(arbitrary, { headers: { "Content-Type": "text/plain; charset=UTF-8" } }),
  ];
  let index = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, candidates[index].url);
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    return responses[index++];
  });
  assert.deepEqual(await run(candidates), [
    { kind: "file", fileName: "café.zip", contentType: "application/zip", bytes: zipBytes },
    { kind: "file", fileName: "bytes.txt", contentType: "text/plain", bytes: arbitrary },
  ]);
});

test("generic file download rechecks approved origin and filename before I/O", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(fixturePdf()));
  const [file] = normalizeAttachments([wire("31", "safe.zip", zipBytes.length, "application/zip")], [origin], channelId).attachments;
  assert.ok(file);
  assert.deepEqual(await captureAttachments([file], ["https://other.invalid"], channelId, new AbortController().signal), []);
  assert.deepEqual(await captureAttachments([{ ...file, fileName: "bad/name.zip" }], [origin], channelId, new AbortController().signal), []);
  assert.equal(fetch.mock.callCount(), 0);
});

test("overrides admit more images, including a file exactly at the byte limit", async t => {
  const limits = { maxCount: 4, maxFileBytes: png.length, maxTotalBytes: 4 * png.length };
  const raw = ["32", "33", "34", "35"].map(id => wire(id));
  const normalized = normalizeAttachments(raw, [origin], channelId, limits).attachments;
  assert.deepEqual(normalized.map(item => item.id), ["32", "33", "34", "35"]);
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    new Response(png, { headers: { "Content-Type": "image/png" } }));
  const adapted = await captureAttachments(normalized, [origin], channelId, new AbortController().signal, limits);
  assert.deepEqual(adapted.map(item => item.bytes), [png, png, png, png]);
  assert.equal(fetch.mock.callCount(), 4);
});

test("shared total override counts failed bytes and skips a non-fitting attachment before fetch", async t => {
  const smallFile = Buffer.from([1, 2]);
  const limits = { maxCount: 3, maxFileBytes: png.length, maxTotalBytes: png.length + smallFile.length };
  const candidates = [
    wire("31"), wire("32"), wire("33", "bytes.txt", smallFile.length, "text/plain"),
  ];
  const normalized = normalizeAttachments(candidates, [origin], channelId).attachments;
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    calls.push(url);
    return url === candidates[0].url
      ? new Response(Buffer.alloc(png.length), { headers: { "Content-Type": "image/png" } })
      : new Response(smallFile, { headers: { "Content-Type": "text/plain" } });
  });
  assert.deepEqual(await captureAttachments(normalized, [origin], channelId, new AbortController().signal, limits), [
    { kind: "file", contentType: "text/plain", fileName: "bytes.txt", bytes: smallFile },
  ]);
  assert.deepEqual(calls, [candidates[0].url, candidates[2].url]);
});

test("over-limit attachment metadata rejects the whole batch", () => {
  const limits = { maxCount: 2, maxFileBytes: 10, maxTotalBytes: 15 };
  for (const [sizes, limitViolation] of [
    [[1, 1, 1], "maxCount"], [[1, 11], "maxFileBytes"], [[8, 8], "maxTotalBytes"],
  ] as const) {
    const raw = sizes.map((size, index) => wire(String(31 + index), undefined, size));
    assert.deepEqual(normalizeAttachments(raw, [origin], channelId, limits),
      { attachments: [], failures: new Set(), limitViolation });
  }
});
