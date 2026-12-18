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
  let draft = "", verified = true, duplicate = false, restored = true;
  await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: `
    <div id="rows"></div><div contenteditable="true" id="box">${draft}</div>
    <div role="option" hidden><span>Demo#1234</span></div>
    <script>
    const option=document.querySelector('[role=option]');
    rows.innerHTML=sessionStorage.rows||"";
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
      add(10,3,box.innerText);add(11,4,box.innerText.split(" ").at(-1));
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
