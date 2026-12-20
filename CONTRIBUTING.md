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

TypeScript checks all plugin sources in strict mode against the stable SDK. When upgrading the pin,
review the runtime entry points in `src/openclaw-runtime.d.ts` and remove local declarations once
the SDK publishes their types. Each core SDK job requires zero skipped tests, verifies the packed
adapter with mocked Fluxer I/O and installs it into a disposable profile.

The packaged smoke tests exercise native host paths even when there is no public plugin SDK equivalent.
The test-only resolver in `test/fixtures/sdk-bindings.mjs` finds the named host export in the installed
SDK's bundled chunks; missing or ambiguous bindings fail the lane. The published plugin does not use this resolver.

### Documentation checks

Run `npm run verify:docs` with the stable SDK linked. CI runs the same check on stable and the daily `latest` job.
It checks repository links, heading anchors, JSON examples and configuration field names.

- In the package README, use absolute GitHub file links (`https://github.com/reisball/fluxer-for-openclaw/blob/main/…`). ClawHub serves relative file links as downloads. Same-page anchors and relative links inside guides are fine.
- Use a plain `json` fence for channel fragments and full setups containing `channels.fluxer-for-openclaw`. The SDK validates the channel settings against the plugin manifest.
- Use `json openclaw`, `json binding` or `json message` for global settings, a single binding or a message action. These get syntax and basic shape checks.
- Explain each new field in inline code in a guide. Add new guides to [the index](docs/README.md) and the package file list in `scripts/verify-package.mjs`.
- Keep old configuration bookmarks in [the reference](docs/configuration.md).

### CI and SDK updates

| When | Checks |
| --- | --- |
| Pull request | Lint, tests and package checks without a peer, minimum and stable SDKs, type and documentation checks on stable |
| Push to `main` | All PR checks plus pinned Extended Stable and an additional Node.js run on stable |
| Audio-related changes | Separate conversion tests and packaged Opus DM delivery on pinned stable |
| Daily at 04:23 UTC | Current npm tags `latest`, `extended-stable` and `beta`, plus type and documentation checks and audio conversion on `latest` |

[Daily OpenClaw compatibility](.github/workflows/sdk-daily.yml) can also be started manually.
Each SDK job records the resolved version in its summary. Use those versions to reproduce failures
and refresh the [fixed matrix](.github/workflows/verify.yml) and [shared stable pin](.github/workflows/sdk.yml).
A passing beta does not extend the package's peer range.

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
- **Slow progress:** On a simulated clock, DM 501 starts at 5 seconds. At 300
  seconds, 37 of 50 files are complete, file 38 is interrupted, and the last
  12 are never requested. The channel gets one notice and a partial handoff.
- **Ordering:** Each account run reserves both native conversation and resolved
  agent/session in admission order. Waiting for either key costs no worker.
  A changed routing destination invalidates a reservation, not the next turn.
- **Capacity:** At most 33 admitted ordinary messages are outstanding per
  account run, including four active turns at most, two of which may have media.
  With 101 active and 200–231 waiting, DM 501 produces an `inbound_queue_full`
  warning. Explicit replay after draining dispatches it once. There is no
  guarantee of automatic replay. Stop and approval decisions use separate queues.

These are mocked transport and dispatch observations, not live response times.
