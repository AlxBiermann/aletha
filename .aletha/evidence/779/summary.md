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
- `packages/cli/src/init/setup/inputs.ts`: `pinnedCli` is exported, so `update` uses `init`'s
  release rule, and that rule now refuses leading zeros (`00.0.1`), which semver and npm refuse
  too; `init` on a root without `package.json` pins only such a release.
- `docs/architecture/init.md` ("`aletha update`", "What it reads") and the feature maps `update`
  and `init` describe it; the `update` driver adds a Cargo copy pinned to `0.0.1` that `update`
  moves to the checkout's version, and one with `pnpm dlx aletha@0.0.1` that it keeps.

## After merge

none

## Risks and deviations

- A repository whose files hold a pinned line it changed by hand sees those files `changed
  locally` with their difference, not replaced, as for any template change.
- `tools/ci/release-version.mjs` accepts a tag `v<digits>.<digits>.<digits>` with leading zeros;
  `init` and `update` no longer treat such a version as a release. I did not change `tools/`
  (protected); npm refuses to publish such a version anyway (inferred from semver, not tried).

## Untested until merge

- That the moved `npx --yes aletha@<version>` resolves on npm in a user's repository and CI: no
  proof uses the network.
