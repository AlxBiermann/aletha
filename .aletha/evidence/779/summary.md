## Summary

You asked that `aletha update` move a pinned `npx --yes aletha@<release>` forward, so hooks and CI
resolve the version that ran `update` (#679). Now, without `--cli`, a recorded line of exactly that
form with a release older than the running `aletha` becomes `npx --yes aletha@<running version>`
(`0.1.0` today): `update --check` names every file holding it behind, and `update` replaces them
and records the new line in `.aletha/installed.json`. A newer or equal release, `@0.0.0`, any other
line (`pnpm exec aletha`, `npx aletha@1`) and a `--cli` given stay as before.

## Changes

- `aletha update` moves a recorded `npx --yes aletha@<x.y.z>` to the running release when that is
  newer (major, minor, patch compared as numbers), never back; the hook file, `.aletha/gate.json`,
  the workflow and `AGENTS.md` then render with the new line.
- `pinnedCli` in `packages/cli/src/init/setup/inputs.ts` is exported, so `update` uses `init`'s
  release rule (plain `<major>.<minor>.<patch>`, not `0.0.0`); nothing else there changed.
- `docs/architecture/init.md` ("`aletha update`", "What it reads") and the feature maps `update`
  and `init` describe it; the `update` driver adds a Cargo copy pinned to `0.0.1` that `update`
  moves to the checkout's version.

## After merge

none

## Risks and deviations

- A repository whose files hold a pinned line it changed by hand sees those files `changed
  locally` with their difference, not replaced, as for any template change.

## Untested until merge

- That the moved `npx --yes aletha@<version>` resolves on npm in a user's repository and CI: no
  proof uses the network.
