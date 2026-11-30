import assert from "node:assert/strict";
import test from "node:test";
import { downloadImages, MAX_IMAGE_BYTES, normalizeImageAttachments } from "../src/inbound-images.ts";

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

function run(raw: unknown, signal = new AbortController().signal) {
  return downloadImages(normalizeImageAttachments(raw, origin, channelId), origin, channelId, signal);
}

test("only same-origin exact current-channel CDN attachments with valid metadata normalize", () => {
  const item = wire();
  for (const bad of [
    { id: 31 }, { id: "0" }, { filename: "/" }, { filename: "im\u0000age.png" }, { filename: "extra.png" },
    { size: MAX_IMAGE_BYTES + 1 }, { size: 0 }, { size: 1.5 }, { size: "1" }, { size: Infinity },
    { content_type: "image/gif" }, { content_type: "image/svg+xml" }, { content_type: null },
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
  ]) assert.deepEqual(normalizeImageAttachments([{ ...item, ...bad }], origin, channelId), [], JSON.stringify(bad));
  assert.deepEqual(normalizeImageAttachments(null, origin, channelId), []);
  const encoded = wire("33", "café image.png");
  const direct = { ...wire("34"), url: origin + "/attachments/22/34/photo.png" };
  assert.deepEqual(normalizeImageAttachments([null, item, item, encoded, direct, wire("35")], origin, channelId)
    .map(attachment => [attachment.id, attachment.fileName, attachment.url]),
    [["31", "photo.png", item.url], ["33", encoded.filename, encoded.url], ["34", "photo.png", direct.url]]);
});

test("downloads genuine PNG, JPEG and WebP in order, without credentials or redirect following", async t => {
  const candidates = [
    { ...wire(), url: wire().url + signed },
    wire("32", "second.jpg", jpeg.length, "image/jpeg"),
    wire("33", "third.webp", webp.length, "image/webp"),
    wire("34"),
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
    return new Response(bytes, { headers: { "Content-Type": candidate.content_type, "Content-Length": String(bytes.length) } });
  });
  assert.deepEqual(await run(candidates), candidates.slice(0, 3).map((item, i) => ({
    fileName: item.filename, contentType: item.content_type, bytes: fixtures[i],
  })));
  assert.equal(fetch.mock.callCount(), 3);
  assert.equal(fetch.mock.calls[0].arguments[1].signal, fetch.mock.calls[2].arguments[1].signal);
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

test("shared transfer cap counts bytes even for rejected downloads and rejects oversized streams", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    new Response(Buffer.alloc(MAX_IMAGE_BYTES), { headers: { "Content-Type": "image/png" } }));
  assert.deepEqual(await run([wire("31", "a.png", MAX_IMAGE_BYTES), wire("32", "b.png", MAX_IMAGE_BYTES), wire("33")]), []);
  assert.equal(fetch.mock.callCount(), 2);

  let cancelled = false;
  fetch.mock.mockImplementationOnce(async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(Buffer.alloc(png.length + 1)); },
    cancel() { cancelled = true; },
  }), { headers: { "Content-Type": "image/png" } }));
  assert.deepEqual(await run([wire()]), []);
  assert.equal(cancelled, true);
});

test("one ten-second deadline covers headers and body; lifetime abort prevents subsequent I/O", async t => {
  const budget = new AbortController();
  const timeout = t.mock.method(AbortSignal, "timeout", (_ms: number) => budget.signal);
  const fetch = t.mock.method(globalThis, "fetch", async (_url: string, { signal }: RequestInit) =>
    new Response(new ReadableStream({
      start(controller) { signal!.addEventListener("abort", () => controller.error(signal!.reason), { once: true }); },
    }), { headers: { "Content-Type": "image/png" } }));
  const pending = run([wire(), wire("32")]);
  budget.abort();
  assert.deepEqual(await pending, []);
  assert.deepEqual(timeout.mock.calls[0].arguments, [10_000]);
  assert.equal(fetch.mock.callCount(), 1);
  const lifetime = new AbortController();
  lifetime.abort();
  assert.deepEqual(await run([wire()], lifetime.signal), []);
  assert.equal(fetch.mock.callCount(), 1);
});
