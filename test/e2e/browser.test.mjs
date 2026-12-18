import test from "node:test";
import assert from "node:assert/strict";
import { run as execute } from "./run.mjs";

test("isolated Chromium: autocomplete, fresh durable reply, wrong identity, draft and duplicate", async t => {
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: process.env.QA_BROWSER || "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });

  const origin = "https://example.invalid";
  let optimistic = false, transient = false, response = "";
  let draft = "", verified = true, duplicate = false;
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
    ready: () => true, inspect() {}, close() {},
    async submit(p) { await p.keyboard.press("Enter"); return "10"; },
    async open() {
      await page.goto(origin + "/channels/1/2");
      return { page, guild: "1", channel: "2", user: "3", composer: "#box" };
    },
    verify: () => verified, botOption: () => true,
    author: el => el.getAttribute("data-author"),
  };
  const run = async expected => {
    const report = [];
    const result = await execute(env, "smoke", r => report.push(r));
    assert.equal(result, { PASS: 0, BLOCKED: 2, FAIL: 1 }[expected]);
    assert.equal(report[0].status, expected);
    if (expected === "PASS") assert.equal(report[0].reply, "11");
    await page.evaluate(() => globalThis.sessionStorage.clear());
  };
  await run("PASS");
  const { cases } = await import("./cases.mjs");
  const { Blocked } = await import("./client.mjs");
  optimistic = true;
  await assert.rejects(cases.off(env), Blocked);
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

});

test("real adapter binds signed-in user and room, rejects drafts and wrong DM peer", async t => {
  const { browserAdapter } = await import("./adapter.mjs");
  const { default: config } = await import("./config.example.json", { with: { type: "json" } });
  const { chromium } = await import("playwright-core");
  const { Blocked, client } = await import("./client.mjs");
  let draft = "", peer = config.bot.id;
  const launch = async opts => {
    const browser = await chromium.launch(opts);
    return {
      async newPage() {
        const page = await browser.newPage({ offline: true });
        await page.route("**/*", route => {
          const key = Object.keys(config.rooms).find(k => route.request().url().endsWith("/" + config.rooms[k].id));
          const label = key === "dm" ? "@Demo" : "#" + config.rooms[key].name;
          return route.fulfill({ contentType: "text/html; charset=utf-8", body: `
            <div aria-label="Benutzermenü für tester öffnen"><span data-flx-user-id="200">tester</span></div>
            <div class="ChannelHeader"><span data-flx-user-id="${peer}">Demo</span></div>
            <div contenteditable="true" aria-label="Nachricht an ${label}">${draft}</div>` });
        });
        const { EventEmitter } = await import("node:events");
        const { zstdCompressSync } = await import("node:zlib");
        page.once("framenavigated", () => {
          const socket = new EventEmitter();
          socket.url = () => "wss://example.invalid/?compress=zstd-stream";
          page.emit("websocket", socket);
          const d = { user: { id: "200" }, private_channels: [{ id: "406", type: 1, recipients: [{ id: "300" }] }] };
          socket.emit("framereceived", { payload: zstdCompressSync(JSON.stringify({ t: "READY", d })) });
        });
        return page;
      },
      close: () => browser.close(),
    };
  };
  const env = browserAdapter({ launch }, config, "unused");
  t.after(() => env.close());
  env.ready("chat");
  await env.inspect();
  const c = await client(env, "commands");
  await c.page.locator("span").first().evaluate(el => {
    const hidden = el.cloneNode(true);
    hidden.hidden = true;
    el.after(hidden);
    el.dataset.flxUserId = "999";
  });
  await assert.rejects(c.guard(), Blocked);
  peer = "900";
  await assert.rejects(client(env, "dm"), Blocked);
  draft = "untouched";
  await assert.rejects(client(env, "cards"), Blocked);
  assert.equal(await c.page.locator("[contenteditable]").innerText(), draft);
});
