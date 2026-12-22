# Direct browser QA

Test an **already running** bot through the Fluxer web client. The runner
opens a local browser, sends real messages and closes the browser. It never
installs the plugin or controls the bot process. Browser evidence does not
identify the installed build: verify that separately before release sign-off.

## Prepare a checkout

From the repository root, use a supported Node version (e.g. Node 24.22),
npm and installed Google Chrome. Playwright is a local QA tool only.

```sh
npm ci --legacy-peer-deps
npm install --no-save --package-lock=false --legacy-peer-deps playwright-core@1.64.1
npm run test:e2e:offline
```

The offline checks use synthetic data, including browser interactions and
canvas video, not a live service. The regular `npm test` includes the
browser-free logic checks. No live credentials are needed for either.

## Select release checks

```sh
git fetch origin --tags
npm run test:e2e -- plan
```

Use a clean checkout with full history, upstream as origin, Git and GitHub
CLI with read access to this repository. The plan reads the latest stable
GitHub release, verifies its tag against origin and checks ancestry. It
prints the base and candidate commits, suites to run, pending groups and
reasons. Planning sends no messages. Fix missing or mismatched refs rather
than assuming smoke coverage.

Smoke is always included (once, inside chat if selected). Documentation,
tests and version-only bumps need no further live checks by themselves.
Shared, unknown or added runtime files select broad coverage. Check the
plan against the actual change before running it.

## Prepare a private test account

Use only a trusted HTTPS instance, dedicated test community and isolated
test user. Reserve the rooms exclusively, with no drafts, concurrent runs
or unrelated traffic. Use the German Fluxer UI, English command responses
and a bot that understands German instructions and can call read-only
`session_status`. Do not grant execution or owner privileges to the viewer.
Allow the bot to post, edit, delete its temporary messages and add reactions.
Allow the viewer to mention the bot, use the tested commands, react and DM
it. See [access control](../../docs/access-control.md) and
[commands](../../docs/commands.md).

Use [room behavior overrides](../../docs/behavior.md) under
`accounts.<id>.communities.<communityId>.channels.<channelId>.behavior` on
the bound test bot. Set direct-message behavior under `accounts.<id>.dm.behavior` and
allow the viewer in `accounts.<id>.dm.allowFrom` with `dm.policy: allowlist`.
The keys below refer to [config.example.json](config.example.json).
Only rooms for the chosen groups are required.

| Key | Expected behavior |
| --- | --- |
| media | Uploads enabled, text files and image understanding available; no extra caption or summary in answers |
| commands | Mentions, all four reaction menus enabled, verbose already off; for question cleanup, `messages.replyToMode: all` and summaries off |
| dm | Existing one-to-one thread with the bot, verbose menu enabled, verbose already off and the same progress settings as **cards** |
| cards | `streaming.mode: progress`, `streaming.progress.label: QA Working`, `streaming.progress.toolProgress: true`, no minimal mode, `statusCard.showToolStatusIcons: true` and rolling status rows |
| off | `streaming.mode: off`, `reactionMenus.enabled: false`, verbose off |
| partial, block | Corresponding streaming mode, `streaming.preview.toolProgress: true`, linked reply to input, no summary or recap |

Set `previewExpectation` in the private QA config **before** running either
preview mode. Verify the effective outbound hooks on the running host, not
just the configured streaming mode. Both preview rooms use the same host.

- `gated` (normal full installation): a `reply_payload_sending` or
  `message_sending` hook is registered. Fluxer itself registers a routing
  hook. Expect Session Status activity, then the complete approved answer
  with **zero** intermediate answer prefixes. Use the default Working label.
- `growing`: neither hook is registered and the reply streams. Require at
  least two distinct intermediate prefixes and the correct boundaries.

The runner does not infer a contract from what it sees. An absent or unknown
value blocks a preview run before sending. Keep the original result if a
sample is invalid. The browser observes visible edits; only isolated filter
tests can prove how rewriting and cancellation affect delivery.

See [streaming](../../docs/live-status-cards.md) for settings. Keep prompts and
answers in a single message; allow roughly 3,600 characters for previews.
For **dm**, the client must expose a zstd-stream READY event identifying
the sole recipient. Unsupported formats block the run before sending.
For **cards** and **dmCards**, require a visible 📊 ✅ Session Status tool row;
missing completion evidence blocks the check. Both request three calls, then
check that only the input and one answer remain before and after reload.
The card observer reads visible, loaded tool and status emoji images in line
order as well as plain text. Check the effective DM profile before running:
a missing QA label or disabled status icons cannot verify the same contract.
For a delivery-mode comparison, run chat with the same bot and runtime under
both automatic and message-tool-only delivery. Verify the effective mode for
each turn separately; the browser cannot determine who sent the final reply.
For **off**, neither the absence of a card nor a total call count proves
successful session_status activity. Confirm that separately for the turn.
This check stays BLOCKED even if later menu checks pass. A blocked or failed
group stops changed; run preview separately if still required.

Keep all local files **outside the checkout**. The browser state grants
account access. Never share it, commit it or use a personal browser profile.

```sh
umask 077
QA="$HOME/.fluxer-qa"
mkdir -p "$QA"
cp test/e2e/config.example.json "$QA/config.json"
```

Replace the example origin (no trailing slash), community ID (`guild`),
viewer ID and username, bot ID, mention name and full tag, and channel IDs
and names. Use decimal **strings**, not numbers. Copy IDs from the web
client; use the DM channel ID, not the bot ID. Names match the composer
labels without # or @. Verify each destination before sending.

On a desktop with Chrome, open a fresh browser, sign in as the viewer,
select German and open a test room. Close the window to save state:

```sh
node node_modules/playwright-core/cli.js open --channel chrome \
  --save-storage="$QA/viewer.json" https://example.invalid
```

Replace the URL with the configured origin. Protect both files with mode
0600. Recreate expired state manually. For live runs only, an optional
`QA_PROXY` environment variable accepts an HTTP(S) proxy URL. Keep secrets
out of shell history, debug logging, screenshots and tracing.

## Run one group or the selected checks

```sh
npm run test:e2e -- --live smoke "$QA/config.json" "$QA/viewer.json" "$QA/smoke-01.jsonl"
npm run test:e2e -- --live changed "$QA/config.json" "$QA/viewer.json" "$QA/changed-01.jsonl"
```

Use absolute paths and a new report per invocation. Start with smoke for a
new setup. For release runs, use changed alone; it recomputes the plan.
Run outside CI. No automatic retries. Check the last delivery and drafts
before repeating interrupted checks.

- **smoke**: unique mention and one matching answer surviving reload.
- **chat**: smoke, temporary card, card and menu suppression, DM echo and temporary DM card,
  think/reasoning/model/verbose menus and confirmation of the already-off
  verbose choice in channel and DM.
- **preview**: partial and block modes. Requires tool activity, linked reply,
  a durable final and the preselected expectation. The report includes the
  expectation and, for a valid pass, the observed prefix count.
  A completed reply with the wrong paragraph count (`fixture-count`), markers
  (`fixture-marker`) or number sequence (`fixture-text`) is **BLOCKED**, not a
  streaming verdict. The report gives the first affected paragraph when known.
  The other mode can still run; neither a blocked sample nor a failed check passes.
  For a valid sample, distinguish missing tool activity (`preview-tool`),
  non-growing or divergent text (`preview-prefix`), missing final frame
  (`preview-final`), unexpected text before approval (`preview-early-text`),
  too few edits in growing mode (`preview-growth`) and incorrect boundaries
  (`partial-boundary`, `block-boundary`). A missing completion marker can
  time out at `send-reload` before the final text can be assessed.
- **question**: in commands, ask for a two-option fruit question via
  `ask_user`. Requires the English reaction footer, two matching controls
  and a fresh question ID. Chooses pear and checks that the prompt disappears
  and one matching answer survives reload.
- **media**: upload one generated PNG and one text file together, check the
  actual attachments and both independent six-digit codes after reload.
- **off**: isolate the disabled-card case. See [tool evidence](acceptance.md#tool-evidence).
- **extended**: chat, preview, question and media once each. Continues
  after blocked groups, not failures; blocked evidence stays blocked.
- **changed**: selected groups in order. Additional required evidence
  remains pending; the runner never turns a partial run into a pass.

Reports are exclusive-create JSON Lines (0600), with timestamps, outcomes
and numeric evidence, not message content. Require exit 0 and a final
`result` of PASS. Exit 1 indicates a failed check; 2 means blocked, invalid
invocation or interrupted setup. Missing final results never count as a pass.

### Full release acceptance

Follow the [complete test procedure](acceptance.md), including the
operator steps for real approval prompts, speech, sharing and greetings.
The browser runner alone cannot sign off a release.
