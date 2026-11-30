# Contributing

- Check the existing issues before opening a new one. For bugs, include the plugin and OpenClaw versions, steps to reproduce, and what you expected to happen. For features, describe the problem and the behavior you want.
- Keep each pull request focused and link the related issue, if there is one. Add or update tests and docs where behavior changes.

Run these checks before opening a pull request:

```sh
npm ci --legacy-peer-deps
npm test
npm run build
npm run verify:package
```
