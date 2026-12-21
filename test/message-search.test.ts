import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { channel } from "../src/identity.ts";
import { resolveAccount } from "../src/channel.ts";
import { searchInput, searchMessages } from "../src/message-search.ts";

const origin = "https://one.invalid";
const account = resolveAccount({ channels: { [channel]: { accounts: { one: {
  origin, token: "fixture-token", enabled: true,
} } } } });
const hit = { id: "50", channel_id: "20", content: "QA   result", embeds: ["private"], referenced_message: { content: "hidden" } };

function fixture(t: TestContext) {
  let response: unknown;
  let code = 200;
  const calls: object[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.redirect, "error");
    if (url === origin + "/.well-known/fluxer") {
      return Response.json({ endpoints: { api_public: origin + "/api", gateway: "wss://one.invalid" } });
    }
    assert.equal(new Headers(init.headers).get("Authorization"), "Bot fixture-token");
    assert.equal(init.method, "POST");
    assert.equal(url, origin + "/api/v1/search/messages");
    calls.push(JSON.parse(String(init.body)));
    return Response.json(response, { status: code });
  });
  return { calls, run(data: unknown, guildId?: string, status = 200, page = 1) {
    response = data;
    code = status;
    return searchMessages(account, searchInput({ query: " QA ", limit: 1, fluxerSearchPage: page }, "20", guildId),
      guildId, new AbortController().signal);
  } };
}

test("search sends only a channel context, returns bounded excerpts and safe references", async t => {
  const { calls, run } = fixture(t);
  const page = { hits_per_page: 1, page: 1, messages: [hit], channels: ["private"], total: 9999 };
  assert.deepEqual(await run(page, "10"), { status: "complete", page: 1, nextPage: 2,
    matches: [{ messageId: "50", url: origin + "/channels/10/20/50", excerpt: "QA result" }] });
  assert.deepEqual(calls, [{ context_channel_id: "20", content: "QA", scope: "current",
    hits_per_page: 1, page: 1, sort_by: "timestamp", sort_order: "desc" }]);
  assert.deepEqual(await run({ ...page, messages: [{ ...hit, content: "🌌".repeat(300) }], page: 400 }, undefined, 200, 400),
    { status: "complete", page: 400, matches: [{ messageId: "50", url: origin + "/channels/@me/20/50",
      excerpt: "🌌".repeat(240) + "…" }] });
  assert.deepEqual(await run({ ...page, messages: [] }), { status: "complete", page: 1, matches: [] });
  assert.deepEqual(await run({ indexing: true }), { status: "indexing" });
  assert.deepEqual(await run({ indexing: true }, undefined, 202), { status: "indexing" });
});

test("wrong channel, community, DM, malformed pages and server failures expose no details", async t => {
  const { run } = fixture(t);
  const denied = /^Error: Fluxer message search unavailable for this conversation$/;
  const page = { hits_per_page: 1, page: 1 };
  for (const messages of [[{ ...hit, channel_id: "21" }], [{ ...hit, guild_id: "11" }], [hit, hit],
    [{ ...hit, id: "private" }], [null], undefined]) {
    await assert.rejects(run({ ...page, messages }, "10"), denied);
  }
  await assert.rejects(run({ ...page, messages: [{ ...hit, guild_id: "10" }] }), denied);
  await assert.rejects(run({ ...page, page: 2, messages: [] }), denied);
  await assert.rejects(run({ error: "private" }, "10", 403), denied);
});

test("invalid filters cannot redirect or silently broaden a search", () => {
  for (const params of [{ target: "21" }, { to: "21" }, { channelId: "21" }, { guildId: "11" }, { threadId: "22" },
    { scope: "all" }, { query: " " }, { query: "a".repeat(1025) }, { before: "9" }, { limit: 0 },
    { limit: 26 }, { fluxerSearchPage: 401 }, { fluxerSearchPage: 0.5 }]) {
    assert.throws(() => searchInput({ query: "QA", ...params }, "20", "10"));
  }
  assert.throws(() => searchInput({ query: "QA", guildId: "10" }, "20"));
});
