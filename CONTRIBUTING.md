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

CI also runs the packaged adapter against OpenClaw 2026.11.12 and
2026.12.1 with mocked Fluxer I/O. To run that smoke test locally, install
FFmpeg (including `ffprobe`), set `OPENCLAW_SDK_ROOT` to an installed
`openclaw` package directory for either version, and run `npm run verify:package`.
