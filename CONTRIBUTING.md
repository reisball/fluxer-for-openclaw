# Contributing

## Issues

Check for duplicates. Use a short, specific title and keep each issue to one topic.

| Type | Label | Body sections |
| --- | --- | --- |
| Bug | `bug` | Summary; Plugin version and OpenClaw version; Steps to reproduce; Expected behavior; Actual behavior |
| Feature | `enhancement` | Problem; Proposed behavior; Acceptance criteria |
| Docs | `documentation` | Page or section; What needs to change |

## Pull requests

Keep each pull request focused and link the related issue, if there is one. Add or update tests and docs where behavior changes.

Start with the checks that run without an installed OpenClaw peer.

```sh
npm ci --legacy-peer-deps
npm run lint
npm test
npm run build
npm run verify:package
```

ESLint checks the plugin, tests and scripts. Local tests skip SDK cases until the peer is installed.
To reproduce the stable job, set `SDK_VERSION` to the default SDK pin in the [SDK workflow](.github/workflows/sdk.yml). The example uses the latest stable SDK if you omit it. Use a POSIX shell and run the dependency installation above first.

```sh
sdk_dir=$(mktemp -d)
npm install --prefix "$sdk_dir" --ignore-scripts --no-save --no-package-lock "openclaw@${SDK_VERSION:-latest}"
export OPENCLAW_SDK_ROOT="$sdk_dir/node_modules/openclaw"
ln -s "$OPENCLAW_SDK_ROOT" node_modules/openclaw
npm run typecheck
npm run verify:docs
npm test
npm run build
npm run verify:package
node scripts/smoke-installed-package.mjs
```

TypeScript checks all plugin sources in strict mode against the pinned stable SDK and the daily `latest` and `beta` SDKs. When upgrading the pin,
review the runtime entry points in `src/openclaw-runtime.d.ts` and remove local declarations once
the SDK publishes their types. Each core SDK job requires zero skipped tests, verifies the packed
adapter with mocked Fluxer I/O and installs it into a disposable profile.

The packaged smoke tests exercise native host paths even when there is no public plugin SDK equivalent.
The test-only resolver in `test/fixtures/sdk-bindings.mjs` finds the named host export in the installed
SDK's bundled chunks; missing or ambiguous bindings fail the lane. The published plugin does not use this resolver.

### Documentation checks

Run `npm run verify:docs` with the stable SDK linked. CI runs the same check on pinned stable and the daily `latest` and `beta` jobs.
It checks repository links, heading anchors, JSON examples and configuration field names.

- In the package README, use absolute GitHub file links (`https://github.com/reisball/fluxer-for-openclaw/blob/main/…`). ClawHub serves relative file links as downloads. Same-page anchors and relative links inside guides are fine.
- Use a plain `json` fence for channel fragments and full setups containing `channels.fluxer-for-openclaw`. The SDK validates the channel settings against the plugin manifest.
- Use `json openclaw`, `json binding` or `json message` for global settings, a single binding or a message action. These get syntax and basic shape checks.
- Explain each new field in inline code in a guide. Add new guides to [the index](docs/README.md) and the package file list in `scripts/verify-package.mjs`.
- Keep old configuration bookmarks in [the reference](docs/configuration.md).

### CI and SDK updates

| When | Checks |
| --- | --- |
| Pull request or push to `main` | Lint, tests and package checks without a peer; pinned minimum, stable and Extended Stable SDKs on Node.js 24; stable on Node.js 26; type and documentation checks on stable with Node.js 24 |
| Audio-related changes | Separate conversion tests and packaged Opus DM delivery on pinned stable |
| Daily at 04:23 UTC | Current npm tags `latest`, `extended-stable` and `beta`, plus type and documentation checks on `latest` and `beta`, and audio conversion on `latest` |

[Daily OpenClaw compatibility](.github/workflows/sdk-daily.yml) can also be started manually.
Each SDK job records the resolved version in its summary. Use those versions to reproduce failures
and refresh the [fixed matrix](.github/workflows/verify.yml) and [shared stable pin](.github/workflows/sdk.yml).
A passing beta does not extend the package's peer range. The 2027.1.1 line is
admitted from beta.1 through later betas and release candidates of that version;
check the workflow summary for the exact build tested.

#### Progress card cleanup

Starting with [OpenClaw 2027.1.1-beta.1](https://github.com/openclaw/openclaw/pull/236303),
hiding the last tool can leave the Working label visible until completion. Earlier
SDKs delete the card immediately. The [card tests](test/status-card.test.ts)
check both behaviors and use a resolved approval to exercise failed deletion
and retry across SDK versions.

#### Final voice delivery checks

[Native final TTS tests](test/native-final-tts.test.ts) distinguish the assistant's text from
[OpenClaw's incomplete-reply notice](https://github.com/openclaw/openclaw/pull/231951).
After local rejection without text fallback or an unconfirmed upload, expect no post on older
SDKs and exactly one linked warning starting with 2026.12.22 stable or 2026.12.24-beta.2
on the beta line. Neither path should retry the upload or replay the answer.

#### Queued attachment references

OpenClaw 2026.11.33–.36 share a [router](https://github.com/openclaw/openclaw/blob/v2026.11.36/src/auto-reply/reply/route-reply.ts#L305-L322)
that does not apply the implicit reply target. Check that Fluxer supplies the target, that
the attachments arrive without the implicit reference on these builds, and that explicit
replies still work. Do not extend the list to unverified patches. See [known issues](docs/known-issues.md).

#### ZIP and JAR recognition

The packaged channel test sends both a real JAR and a ZIP named `renamed.jar`.
OpenClaw 2026.11.33–.36 share the [same MIME map](https://github.com/openclaw/openclaw/blob/v2026.11.36/packages/media-core/src/mime.ts#L42-L60)
without a `.jar` mapping. Expect ZIP for the mislabeled file on these builds, but still
require the correct type, stored extension and exact bytes for each fixture.

#### January 2027 SDK migration

OpenClaw plans to remove [deprecated synchronous SQLite APIs](https://docs.openclaw.ai/plugins/sdk-migration/sqlite-async)
in the first January 2027 stable release, after the last compatibility day on December 31.
Use the [removal timeline](https://docs.openclaw.ai/plugins/sdk-migration/removal-timeline) for each API;
a synchronous callback alone does not imply a database read.

When updating the SDK, check these boundaries, including dynamic imports and callback implementations:

- **Sessions and commands:** [Channel dispatch](src/channel.ts) awaits `getSessionEntryAsync` and
  `resolveCommandAuthorizationAsync`. [Menus](src/reaction-menu-sdk.ts) await `resolveCommandArgMenuAsync`.
  The first-command session write uses `recordSessionMetaFromInbound`, not the deprecated
  `updateLastRoute` overload. Keep the final authorization check at the write.
- **Voice:** [Inbound dispatch](src/channel.ts) and [live output](src/live-output.ts) await
  `resolveTtsPrefsPathAsync`. Check the local [runtime declarations](src/openclaw-runtime.d.ts)
  against the installed SDK as well as running the voice tests.
- **Approvals and questions:** [Approvals](src/approvals.ts) use `authorizeActorActionAsync`;
  [system approvals](src/system-approvals.ts) use `nativeRuntimeAsync`. In [question replies](src/question-reactions.ts),
  the run's `assertCurrent` checks local state after authorization. It is not a dispatcher
  preparing database-backed authority; keep the synchronous check before the effect.
- **Threads:** [Routing](src/threads.ts) resolves the parent route and [dispatch](src/channel.ts)
  builds a session key. Neither uses the deprecated synchronous binding managers.
- **Recovery:** [Channel ingress](src/ingress-recovery.ts) awaits the queue's `complete(claim)`,
  not the deprecated `SessionPendingInputReceipt.complete`. Do not rename methods by spelling alone.
- **Configuration:** [Outbound delivery](src/index.ts) reads the prepared `getRuntimeConfigSnapshot`
  rather than cold-loading configuration with `getRuntimeConfig`.

The explicit-final test and the DM and multi-account package checks also construct native tools.
Use `await createOpenClawToolsAsync(...)` there. The legacy factory can emit auth-store and
sandbox warnings before the message tool runs. This test-only binding is not a plugin import.

For each tested version, check test and package logs for synchronous SQLite warnings.
Repeat the checks on the first build without the legacy APIs. A green run before removal
does not establish compatibility after removal. Track version-specific evidence and live
checks in [#415](https://github.com/reisball/fluxer-for-openclaw/issues/415).

### Browser screen sharing

Run the screen share suite alone with:

```sh
node --test test/browser-share.test.ts test/share-media.test.ts
```

These tests also run under `npm test`. They exercise call and tab lifecycle
and empty-room policies. With the SDK installed, they also cover text commands
for voice channel control and browser sharing. The media test feeds generated
JPEGs through the plugin and reads pixels back from a real local LiveKit video
track. It needs no credentials, model or live room.
Room signalling is simulated: remote playback, late viewers and simultaneous
chat still need an end-to-end check with a separate viewer.

See [direct browser QA](test/e2e/README.md) for setup, offline fixtures and opt-in checks against a running bot. Use `npm run test:e2e -- plan` to select checks since the latest stable release.

### Audio conversion

The core suite covers voice delivery using generated PCM WAV audio. Only the
[audio workflow](.github/workflows/audio.yml) and the daily audio job install FFmpeg.
For local conversion checks, install FFmpeg with `ffprobe` and run the following after the stable setup.

```sh
npm run test:audio
npm run verify:package -- --audio
```

[Dependabot](.github/dependabot.yml) checks GitHub Actions and npm dependencies weekly.
Review OpenClaw peer compatibility separately when changing the supported releases.

### Model persistence and installed-package checks

To reproduce the two integration checks, start with the dependencies installed above and set
`OPENCLAW_SDK_ROOT` to an installed matrix SDK:

```sh
ln -s "$OPENCLAW_SDK_ROOT" node_modules/openclaw  # if the peer is not already linked
node --test test/model-store.test.ts
npm run build
node scripts/smoke-installed-package.mjs
```

The model test supplies a fixed offline menu and simulated Fluxer reactions;
a fresh SDK process reads back the selected provider and model from a temporary
session store. The install smoke uses the locally packed plugin and an empty
profile, then checks the loaded channel registration (not just the manifest).
The installer may fetch runtime dependencies; it does not fetch a published
Fluxer plugin or start a gateway.

### Reproducing inbound queue behavior

Run with a pinned OpenClaw SDK to include native routing, question and card tests:

```sh
node --test test/channel.test.ts test/command-ingress.test.ts test/question-reactions.test.ts test/inbound-attachments*.test.ts
```

- **Held turn:** DM 501 reaches SDK dispatch before community turn 101 is
  released. The test reports elapsed time but asserts ordering, not a latency SLA.
- **Slow progress:** On a simulated clock, DM 501 starts at 5 seconds. All 50
  files finish at 400 seconds without a timeout notice. Each file has its own
  transfer and idle deadlines. A writer that passed its commit check
  before cancellation may publish briefly. The late result is discarded and cleanup
  is requested; the cancelled turn never returns that attachment.
- **Ordering:** Each account run reserves both native conversation and resolved
  agent/session in admission order. A changed destination invalidates a
  reservation, not the next turn.
- **Parallelism:** Three held downloads and five independent text turns can
  start together. With 40 messages waiting behind a held channel turn, an
  unrelated DM still reaches dispatch once. Approval and stop commands use
  separate queues. OpenClaw controls agent scheduling.

These are mocked transport and dispatch observations, not live response times.
