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
