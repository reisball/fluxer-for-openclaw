import test from "node:test";
import assert from "node:assert/strict";
import { execute } from "./run.mjs";

test("isolated Chromium: autocomplete, fresh durable reply, wrong identity, draft and duplicate", async t => {
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: process.env.QA_BROWSER || "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  const sha = "b".repeat(64);
  const origin = "https://example.invalid";
  let optimistic = false, transient = false, response = "";
  let draft = "", verified = true, duplicate = false, restored = true;
  await page.route("**/*", route => route.fulfill({ contentType: "text/html; charset=utf-8", body: `
    <div id="rows"></div><div contenteditable="true" id="box">${draft}</div>
    <div role="option" hidden><span>Demo#1234</span></div>
    <script>
    const option=document.querySelector('[role=option]');
    rows.innerHTML=sessionStorage.rows||"";
    if (rows.lastChild && ${optimistic}) {
      const body=rows.lastChild.querySelector("span");
      const saved=body.textContent;
      body.textContent="Checking";setTimeout(()=>{body.textContent=saved},250);
    }
    box.oninput=()=>{option.hidden=box.innerText!=="@Demo"};
    option.onclick=()=>{
      option.hidden=true;box.innerHTML='<span data-lexical-composer-mention="user" contenteditable="false">@Demo</span>';
      box.focus();getSelection().collapse(box,1);
    };
    box.onkeydown=e=>{
      if(e.key!=="Enter")return;
      e.preventDefault();
      function add(id,user,text){
        const el=document.createElement("article");
        el.id="chat-messages-2-"+id;el.dataset.author=user;
        el.innerHTML='<div class="messageContent"><span class="markup"></span></div>';
        el.querySelector("span").textContent=text;rows.append(el);
      }
      if (${optimistic}) {
        add(9,3,box.innerText);const local=rows.lastChild;local.dataset.flxAuthorId="3";
        queueMicrotask(()=>{local.remove();sessionStorage.rows=rows.innerHTML});
      }
      add(10,3,box.innerText);const final = ${JSON.stringify(response)} || box.innerText.split(" ").at(-1);
      add(11,4,${transient} ? "🌌 Checking" : final);
      if (final.includes("2️⃣")) {
        const body=rows.lastChild.querySelector("span");
        const img=document.createElement("img");body.style.whiteSpace="pre-wrap";img.width=16;img.height=16;img.alt="2️⃣";body.replaceChildren(img," off");
      }
      if (${transient}) setTimeout(() => {
        rows.lastChild.querySelector("span").textContent=final;
        sessionStorage.rows=rows.innerHTML;
      }, 100);
      if(${duplicate})add(12,4,box.innerText.split(" ").at(-1));
      sessionStorage.rows=rows.innerHTML;box.innerHTML="";
    };
    </script>` }));
  const env = {
    origin, bot: { id: "4", name: "Demo", tag: "Demo#1234" },
    ready: () => true, installed: () => sha, start() {}, restore: () => restored,
    async open() {
      await page.goto(origin + "/channels/1/2");
      return { page, guild: "1", channel: "2", user: "3", composer: "#box" };
    },
    verify: () => verified, botOption: () => true,
    author: el => el.getAttribute("data-author"),
  };
  const run = async expected => {
    const report = [];
    const result = await execute(env, "smoke", "synthetic", sha, r => report.push(r));
    assert.equal(result, expected === "PASS" && restored);
    assert.equal(report[2].status, expected);
    if (expected === "PASS") assert.equal(report[2].reply, "11");
    await page.evaluate(() => globalThis.sessionStorage.clear());
  };
  await run("PASS");
  const { cases } = await import("./cases.mjs");
  const { Blocked } = await import("./client.mjs");
  for (const count of [0, undefined, "1", 1]) {
    env.sessionStatusCalls = id => { assert.equal(id, "10"); return count; };
    if (count === 1) assert.equal((await cases.off(env)).reply, "11");
    else await assert.rejects(cases.off(env), Blocked);
    await page.evaluate(() => globalThis.sessionStorage.clear());
  }
  optimistic = true;
  assert.equal((await cases.off(env)).reply, "11");
  await page.evaluate(() => globalThis.sessionStorage.clear());
  optimistic = false;
  response = "2️⃣ off";
  const { client } = await import("./client.mjs");
  const c = await client(env, "commands");
  assert.equal((await c.send("menu")).reply.text, response);
  await page.evaluate(() => globalThis.sessionStorage.clear());
  response = "";
  transient = true;
  await assert.rejects(cases.off(env), assert.AssertionError);
  await page.evaluate(() => globalThis.sessionStorage.clear());
  transient = false;
  env.numbers = () => [];
  response = "Verbose logging enabled.";
  await assert.rejects(cases.disabled(env), assert.AssertionError);
  await page.evaluate(() => globalThis.sessionStorage.clear());
  response = "Current verbose level: off.";
  assert.equal((await cases.disabled(env)).reply, "11");
  await page.evaluate(() => globalThis.sessionStorage.clear());
  response = "";
  verified = false;
  await run("BLOCKED");
  verified = true; draft = "not mine";
  await run("BLOCKED");
  assert.equal(await page.locator("#box").innerText(), draft);
  draft = ""; duplicate = true;
  await run("FAIL");
  duplicate = false; restored = false;
  await run("PASS");
});

test("standard adapter binds the browser context, user and destination and restores once", async () => {
  const { webFixture } = await import("./web.mjs");
  const { client } = await import("./client.mjs");
  const { chromium } = await import("playwright-core");
  let restores = 0;
  const launch = async opts => {
    const browser = await chromium.launch(opts);
    return {
      async newContext() {
        const context = await browser.newContext({ offline: true });
        await context.route("**/*", route => route.fulfill({ contentType: "text/html", body:
          '<div id="account" data-user="1">QA</div><div id="target">QA</div><div id="box" contenteditable="true">draft</div>' }));
        return context;
      },
      close: () => browser.close(),
    };
  };
  const env = webFixture({ launch }, {
    browser: process.env.QA_BROWSER || "chrome",
    origin: "https://example.invalid", bot: { id: "4" },
    accounts: { viewer: { id: "1", storageState: "unused", account: "#account" } },
    rooms: { commands: { guild: "2", channel: "3", composer: "#box", destination: "#target" } },
    selectors: { userId: "data-user" },
  }, { start() {}, verify: () => true, restore() { restores++; return true; } });
  await env.start();
  try {
    const c = await client(env, "commands");
    await assert.rejects(c.send("not sent"));
    assert.equal(await c.page.locator("#box").innerText(), "draft");
    await c.page.locator("#account").evaluate(el => { el.dataset.user = "4"; });
    await assert.rejects(c.guard());
    await c.page.locator("#account").evaluate(el => { el.dataset.user = "1"; });
    await c.page.locator("#target").evaluate(el => el.remove());
    await assert.rejects(c.guard());
  } finally { assert.equal(await env.restore(), true); }
  assert.equal(restores, 1);
});
