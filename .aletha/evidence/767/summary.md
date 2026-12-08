## Summary

You asked for a lint rule that catches a `catch` which throws away its error. The `node` preset of `@aletha/eslint-plugin` now holds `aletha/no-swallowed-catch`: it reports a `catch` that neither throws nor reads the error it caught, with a message that names the fix. Consumers get it with the next plugin release. This repo's own ratchet keeps the rule off for now, so `main` stays green when the plugin bundle is next promoted; #769 turns it on.

## Changes

- New rule `aletha/no-swallowed-catch`: reports `catch {` and `catch (error)` blocks that never throw (a `throw` in a nested function does not count) and never read the error.
- Not reported: a `catch` that rethrows what it does not expect, one that throws a new error, one that reads the error (into a result, as a `cause`, inside a callback).
- The `node` preset turns the rule on as `error`; the `test`, `react` and `electron` presets do not change.
- `eslint.config.ratchet.js` sets `"aletha/no-swallowed-catch": "off"` on its own line, with the reason in the comment above it; `docs/architecture/ratchet.md` says the same.
- New fixture `fixtures/eslint-plugin/node/catches.ts` (three reports, one rethrowing `catch` not reported); `clean.ts` gets a rethrowing `catch`; the `eslint-node-preset` driver and feature map describe the rule.
- Run on this repo's `packages/` and `tools/` outside test files, the rule reports 85 `catch` blocks in 62 files, the count the ticket measured on `origin/main`.

## After merge

none

## Risks and deviations

- `tools/package.test.mjs` was not in the ticket's Scope and is now: its tarball test lints every file in `fixtures/eslint-plugin/node/`, so it now expects the new rule as well. I added it to the issue's Scope.
- The `eslint-plugin-bundle` feature's driver will report a difference on `catches.ts` until the next promote (#768): the promoted bundle does not have the rule yet, by design.

## Untested until merge

none
