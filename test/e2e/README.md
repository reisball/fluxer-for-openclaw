# Opt-in Fluxer web client acceptance

This is a repository test tool, not a plugin feature. One Node process drives
Playwright serially, without a second model to operate it. The bot under test
still needs its normal model for prompts. This is not a deployment recipe.
The live suites require a **trusted private adapter**; there is no built-in
access to a host, browser account, or approval service. Never point it at
personal accounts, production commands or an unreviewed archive.

## Offline first

Use Node 24, the normal repository dependencies and a local Chrome installation.
Install `playwright-core` (tested with 1.64.1) as a local development tool,
not a plugin dependency, e.g. `npm install --no-save --package-lock=false --legacy-peer-deps playwright-core@1.64.1`.
Run `npm run test:e2e:offline`. The browser fixtures use synthetic DOM and
canvas streams, not a real service. They don't establish live acceptance.
See [browser.test.mjs](browser.test.mjs) for an executable example of the
minimal environment contract. The logic-only tests can run without a browser:
`node --test test/e2e/{runner,preview}.test.mjs` (Bash).

## Live command

Keep the adapter module, its own Playwright installation, authenticated
storage states and results outside Git in a private directory. Use an approved
test tenant with exclusive access. **The adapter is executable code**: review
it like a deployment script. Use absolute paths and a new report per attempt:

```sh
npm run test:e2e -- --live smoke /private/adapter.mjs /private/candidate.tgz /private/run-01.jsonl
```

Replace `smoke` with a suite below. No automatic retries. CI environments
with `CI` set are refused. Reports are exclusive-create, mode 0600, JSON
Lines with UTC, SHA-256, elapsed milliseconds, case names, outcomes and
selected numeric evidence, never transcripts. Do not enable tracing, debug
logs or screenshots. Require exit 0 **and** a final PASS result. A failed
or blocked run exits 1; invocation or unexpected setup errors exit 2.
Check the failed case, restoration and last delivery before a fresh attempt.
An incomplete report is not a pass. Use a private supervisor with a deadline,
exclusive lock and independent recovery on crashes or loss of power.

| Suite | Checks |
| --- | --- |
| smoke | Unique mention, single echo surviving reload |
| chat | Smoke, working card enabled/disabled, plain verbose output, DM echo, numbered think/reasoning/model/verbose menus, existing off choice in channel and DM |
| preview | Partial and block answer edits, tool before text, linked reply, prefixes, boundaries and durable final |
| share | Native commands, access rejection, muted attendance, late viewer, parallel chat, moving blue/orange video, natural language, direct start and leave, tab loss, last viewer return and timeout |
| approvals | Three **inert** reaction decisions on a disposable non-executing gateway |
| full | All suites above in order, not a substitute for additional release-specific manual checks |

The first failure blocks later cases. No settings should be changed: use
fresh sessions already set to verbose off. Use the German web client with
English command output, the UI layout in [client.mjs](client.mjs), and
stable IDs. Client variants may need different selectors. Never substitute
a display name for an ID. The runner does not test voice notes, uploads,
polls, stickers, interruption, expired menus, every reply policy, or upgrades.

## Private adapter

The module exports one object. For example, in a separate private project:

```js
import { chromium } from "playwright-core";
import { webFixture } from "/checkout/test/e2e/web.mjs";
import { config, host } from "./local.mjs";
export default webFixture(chromium, config, host);
```

Supply these plain data fields in `config` (illustrative selectors only;
inspect the installed client). Keep all IDs as decimal strings.

```js
const config = {
  origin: "https://example.invalid", browser: "chrome",
  bot: { id: "100", name: "Demo", tag: "Demo#1234" },
  accounts: {
    viewer: { id: "200", storageState: "/private/viewer.json", account: "#signed-in-user" }
  },
  rooms: {
    commands: { guild: "300", channel: "400", composer: "[contenteditable=true]", destination: "#test-room" }
  },
  selectors: { userId: "data-user-id", authorId: "data-author-id",
    reactions: "button.reaction", quote: ".reply", replyId: "data-reply-id" }
};
```

Add rooms `cards`, `off`, `dm` (no guild; verify the bot recipient),
`partial`, `block`, `voice` and `approvals` for the relevant suites.
Use distinct QA accounts for viewer (non-owner), owner (voice) and reviewer
(disposable approval fixture). Each role gets its own browser context.
Use authorized login state only. Don't extract bearer tokens or use API sends.

The private host provides these bounded functions, synchronous or async:

- `ready(suite)`: read-only, true only after checking exclusive access, accounts,
  roles, current profiles, supported builds, empty drafts and recovery plan.
- For chat and full runs, `sessionStatusCalls(input)` returns the number of
  successful `session_status` calls from the runtime trace for that exact
  input message ID. Never infer calls from chat text or another turn.
  Missing evidence or zero calls blocks either working-card check.
- `start(archive, sha)`: verify pinned bytes, acquire the lease, snapshot
  state and start the approved isolated candidate. For an already deployed
  test build only verify and acquire. `installed()` returns the independently
  verified SHA-256 of the running archive (verify installed contents and
  runtime, never just echo the argument). `restore()` must be idempotent
  even on partial start; verify original service, sessions and lease release,
  returning true on success. No production rollout or permissions changes.
- `verify(page,key,role,user,channel)`: independently confirm current QA user,
  destination, DM recipient, bot isolation, room access and safe UI state.
  Return true only if confirmed. Override `author(article)`, `botOption(option,id)`,
  `reaction(article,emoji)`, `numbers(article)` and `replyTarget(article)`
  when the client's DOM differs. Return respectively the author ID, boolean
  user-ID match, exact button Locator, list of keycaps and source message ID.
  For custom browser provisioning supply the complete environment directly:
  `open(key,role)` returns `{page,user,guild,channel,composer}` instead of
  using webFixture. Use the same context per role throughout the run.

### Voice and approvals

Provide `host.voice` for share. Use the official client for user actions.
`ready()` checks an empty, approved room, no existing call, correct bot and
tool authorization. `presence(page,active)` joins muted/camera off or
disconnects; `watch(page,botId)` opens the identified screen and waits for
the moving blue pattern; both verify success and return true.
`waitColor(page,"orange")` waits for the transition. `state()` returns
`{phase,muted,camera,audio}` after settling, from roster and publication
observations (idle means all false). `tabs()` lists managed target IDs.
`source(id,input)` returns the verified new blank Playwright Page created
for that input only; `closeSource(id,input)` closes only that page.
`trace(input,reply)` correlates actual per-turn, account and session evidence
to `{action,phase,channel,user,path,count}` as specified in [share.mjs](share.mjs).
Use native only for zero model turns, tool-first only for the expected first
tool, never for fallback. `denied(input,user)` must prove policy rejection
of a silently dropped non-owner command; silence alone never passes.
`defaultPolicy()` confirms 10 s stop without leaving; `emptyStopMs(input)`
reports observed last departure to stop for the same share, not a sleep.
Each attempted voice scenario has a separate `.cleanup` result.
`cleanup()` must reconcile only this scenario's calls/tabs, leave through
the same owner session if necessary, disconnect test participants and
verify idle and chat health, even on failure. Return true only on success.

Provide `host.inert` **only** on a separately authorized isolated harness
with no command executor or persistent permissions. Set `isolated: true`;
`create(nonce)` creates a fresh synthetic prompt and returns
`{channel,id,text,approvalId}` after rendering. `bound(id,nonce)` must
verify that exact pending message and inert origin. `decisions(nonce)`
returns the recorded decision array. Never connect this suite to a real
approval queue. Without a trusted harness run narrower suites instead.

The browser reader recognizes visible inline keycap images in plain menu text.
For optimistic sends, wait for the confirmed input in the adapter. One vanished
copy with matching input and `data-flx-author-id` is excluded from edit evidence.
Reload checks allow five seconds for stale cached content to refresh and still
require identical final text, message IDs, authors and message count.
