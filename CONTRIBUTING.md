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

Local unit tests may skip cases that require the optional SDK fixture. In each pinned SDK job, the selected unit tests must all run without skips.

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
