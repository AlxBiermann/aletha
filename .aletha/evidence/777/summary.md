## Summary

You asked that `aletha init` stop refusing a repository without `package.json` (Cargo, Maven,
Gradle, Python, Composer, Go) and pin its own npm release instead, option 1 of your decision on
#679. Now such a repository gets `npx --yes aletha@<version>` in its hooks, `.aletha/gate.json`,
workflow, `AGENTS.md` text, next steps and `.aletha/installed.json`, where `<version>` is the
version of the `aletha` that ran (`0.1.0` today). `--cli` still wins on every root.

## Changes

- `aletha init` without `--cli` on a root without `package.json` writes `npx --yes aletha@<version>`
  with the running CLI's version, read from `packages/cli/package.json` through a JSON import so
  the bundle carries it.
- Only a plain `<major>.<minor>.<patch>` other than `0.0.0` is pinned; `0.0.0`, a prerelease such
  as `0.2.0-rc.1` or build metadata keeps a refusal that now names the version:
  `init: --cli: no package.json here pins aletha, and this aletha (<version>) is no npm release to pin: …`.
- `aletha update` without `--cli` and without a recorded `inputs.cli` gets the same pinned line.
- The `--cli` help of `init` and `update` prints the real pinned line (`npx --yes aletha@0.1.0`
  today), or says that a version that is no npm release has none, so `--cli` is required.
- Docs (`docs/architecture/init.md`, `docs/architecture/init-gate.md`, README "Install") and the
  feature maps `init` and `init-detect` describe the default; the `init` driver now sets up the
  Cargo copy without `--cli` and checks the pinned line.

## After merge

none

## Risks and deviations

- `packages/cli/src/init/setup/run.ts` was not in the ticket's Scope: its comment on
  `detectAndResolve` described the old refusal. I added it to the issue's Scope; only the comment
  changed.
- The refusal through `runInit` is no longer covered end to end (the #704 test went, as the
  ticket says): a checkout's version `0.1.0` is a release, so the refusal is tested on
  `resolveInputs` with the versions `0.0.0`, `0.2.0-rc.1` and `1.2.3+build`.
- A written pin stays at the version that ran; moving it to a newer release is the next ticket.

## Untested until merge

- That `npx --yes aletha@0.1.0` really runs in a user's repository and CI: no proof uses the
  network, so the pinned line is checked as text, not executed.
