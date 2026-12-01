## Summary

The daily dependency audit turned `main` red on a critical advisory for `cross-spawn` (GHSA-ghv9-86vm-4v8m, command injection on Windows when spawning batch files; vulnerable `>=7.0.0 <7.1.0`, patched `>=7.1.0`). The lockfile resolved `cross-spawn@7.0.6`, pulled in only by `eslint@10.15.0`, whose range `^7.0.6` already admits the patched line. This PR updates the lockfile so `cross-spawn` resolves to `7.1.2`; no `package.json`, override or ignore entry changes. `pnpm-lock.yaml` is a protected path, so the PR waits for your merge.

## Changes

- `pnpm-lock.yaml` resolves `cross-spawn@7.1.2` instead of `7.0.6` (package key, snapshot, and `eslint`'s dependency line), made with `pnpm update cross-spawn -r --depth Infinity`; its dependencies `path-key`, `shebang-command` and `which` stay as they were.

## After merge

- Run the audit on `main` again: `gh workflow run audit --ref main`, then check that the newest run in GitHub, Actions, `audit` is green. Issue #574 closes with this PR.

## Risks and deviations

- `cross-spawn` is a development dependency of `eslint` only; the vendored bundles `tools/vendor/aletha.mjs` and `tools/vendor/eslint-plugin.mjs` contain no copy of it (`grep -c cross-spawn` prints 0 for the bundle), and `pnpm promote --check` still reports both bundles up to date, so no promote is due.
- Before the fix, P1's command counted 3 vulnerable lines (exit 0); that repro run was captured under P1 and then replaced by the passing run, since one proof id keeps one run.
- The reference fixtures under `fixtures/reference/*` have their own lockfiles and audit jobs and were left untouched.

## Untested until merge

- `pnpm audit --audit-level high` needs the network, so no proof re-runs it; locally it prints `No known vulnerabilities found` with exit 0 on this branch. The `audit` workflow itself runs on this PR because the lockfile changed.
