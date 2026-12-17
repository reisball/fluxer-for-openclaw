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

Run these checks before opening a pull request:

```sh
npm ci --legacy-peer-deps
npm test
npm run build
npm run verify:package
```

CI also runs the packaged adapter against every OpenClaw version in the
[SDK test matrix](.github/workflows/verify.yml) with mocked Fluxer I/O. To run that smoke test locally, install
FFmpeg (including `ffprobe`), set `OPENCLAW_SDK_ROOT` to an installed
`openclaw` package directory for one of the listed versions, and run `npm run verify:package`.

Local unit tests may skip cases that require the optional SDK fixture. Every [SDK job](.github/workflows/sdk.yml)
requires zero skipped tests, verifies the packed plugin and installs it into a disposable profile.

The packaged smoke tests exercise native host paths even when there is no public plugin SDK equivalent.
The test-only resolver in `test/fixtures/sdk-bindings.mjs` finds the named host export in the installed
SDK's bundled chunks; missing or ambiguous bindings fail the lane. The published plugin does not use this resolver.

### CI and SDK updates

Pull requests and pushes to `main` run package checks without an SDK alongside tests
with these pinned OpenClaw releases.

| OpenClaw release | Node.js | Effect on Verify |
| --- | --- | --- |
| Minimum supported and Extended Stable | 24 | Required |
| Stable | 24 and 26 | Required |
| Beta preview | 24 | Advisory |

[Daily OpenClaw compatibility](.github/workflows/sdk-daily.yml) resolves the npm tags `latest` and
`beta` at 04:23 UTC and can also be started manually in GitHub Actions. Each job records the exact
version in its summary. Either failure flags the daily run for investigation without blocking pull requests.
Use the recorded versions to reproduce failures and refresh the [fixed matrix](.github/workflows/verify.yml).
The Stable pin is shared by both Node versions. A passing beta preview does not extend the package's peer range.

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

Run the two local characterization cases with mocked Fluxer I/O and SDK dispatch:

```sh
node --test --test-name-pattern='same-account DM|an admitted DM rejected' test/channel.test.ts
```

- **Room available:** While community message 101 was held in dispatch, DM 501
  on the same account passed its first admission check but did not start typing
  or dispatch. After release it was checked again and dispatched second; neither
  message was dropped. In one local run the DM waited 52.1 ms from enqueue to
  dispatch, including 51.0 ms before release. The test reports both times; only
  the ordering matters, not the machine-dependent duration.
- **Full queue:** With 101 active and 32 community messages (200–231) waiting,
  DM 501 passed its first check but its dispatch enqueue was rejected. The
  fixture observed one `inbound_queue_full` warning and dispatches 101, then
  200–231 in order, without 501. Explicitly replaying 501 after draining led
  to one dispatch; duplicate submissions did not add another dispatch. This
  does not imply the gateway automatically replays dropped events.

These observations characterize ordinary messages on one account, not live
incident frequency, end-to-end response latency, or other accounts.
