import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { channel } from "../src/identity.ts";
import { resolveAccount } from "../src/channel.ts";
import { readInput, readMessages } from "../src/message-read.ts";

const origin = "https://one.invalid";
const account = resolveAccount({ channels: { [channel]: { accounts: { one: {
  origin, token: "fixture-token", enabled: true,
} } } } });
const row = { id: "9007199254740993", author: { id: "40", username: "hidden" }, channel_id: "20",
  content: "sample", referenced_message: { content: "hidden" }, attachments: ["hidden"] };
const older = { ...row, id: "9007199254740992" };
const history = { fluxerReadMode: "history", limit: 2 };
const single = { fluxerReadMode: "message", messageId: row.id };

function fixture(t: TestContext) {
  let response: unknown;
  let code = 200;
  const paths: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.redirect, "error");
    if (url === origin + "/.well-known/fluxer") {
      return Response.json({ endpoints: { api_public: origin + "/api", gateway: "wss://one.invalid" } });
    }
    assert.equal(new Headers(init.headers).get("Authorization"), "Bot fixture-token");
    assert.equal(init.method, "GET");
    paths.push(url);
    return Response.json(response, { status: code });
  });
  return { paths, run(data: unknown, params: Record<string, unknown>, status = 200, guildId?: string) {
    response = data;
    code = status;
    return readMessages(account, readInput(params, "20", guildId), new AbortController().signal);
  } };
}

test("read paginates newest-first with exact snowflakes and projects text only", async t => {
  const { paths, run } = fixture(t);
  const page = await run([row, older], history);
  assert.deepEqual(page, { channelId: "20", nextBefore: older.id, messages: [row, older].map(x =>
    ({ messageId: x.id, authorId: "40", text: "sample", truncated: false })) });
  assert.deepEqual(await run([], { ...history, before: page.nextBefore }), { channelId: "20", messages: [] });
  const result = await run({ ...row, guild_id: "30", content: "🌌".repeat(4001) }, single, 200, "30");
  assert.deepEqual(result.messages, [{ authorId: "40", messageId: row.id, text: "🌌".repeat(4000), truncated: true }]);
  assert.deepEqual(paths, ["?limit=2", "?limit=2&before=" + older.id, "/" + row.id].map(part =>
    origin + "/api/v1/channels/20/messages" + part));
});

test("read rejects missing, misordered, mixed or inaccessible results without leaking content", async t => {
  const { run } = fixture(t);
  const denied = /^Error: Fluxer messages unavailable for this conversation$/;
  for (const data of [[older, row], [row, row], [row, older, row], [null], {}, [{ ...row, author: null }],
    [{ ...row, guild_id: "30" }], [row, { ...older, channel_id: "21" }]]) {
    await assert.rejects(run(data, history), denied);
  }
  await assert.rejects(run([row], { ...history, before: row.id }), denied);
  await assert.rejects(run(older, single), denied);
  await assert.rejects(run({ ...row, guild_id: "31" }, single, 200, "30"), denied);
  for (const status of [403, 404, 429, 500]) await assert.rejects(run({ error: "hidden" }, single, status), denied);
});

test("read modes do not silently broaden scope or mix lookup with pagination", () => {
  for (const fields of [{ limit: 0 }, { limit: 21 }, { limit: "1.5" }, { messageId: "10" }, { before: "a" },
    { after: "20" }, { threadId: "22" }, { target: "23" }, { to: "21" }, { guildId: "31" }, { channelId: "21" },
    { fluxerReadMode: "other" }, { query: "filter" }]) assert.throws(() => readInput({ ...history, ...fields }, "20", "30"));
  for (const fields of [{ message_id: "11" }, { before: "22" }, { messageId: 10 }, { limit: 1 }]) {
    assert.throws(() => readInput({ ...single, ...fields }, "20"));
  }
  assert.equal(readInput({ fluxerReadMode: "message", message_id: row.id }, "20").id, row.id);
});
