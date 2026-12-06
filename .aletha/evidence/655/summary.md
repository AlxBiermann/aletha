## Summary

`pnpm promote` rebuilds both vendored bundles from the current sources, so the gate, this repo's hooks and `tools/evidence.mjs` run the product as it is on `main`. `pnpm promote --check` was red on `main` since #645, and is green again.

## Changes

- `tools/vendor/aletha.mjs` gets the source changes since the last promote (ticket #637, PR #647, at 997e6f73):
  - #636 (PR #645): token columns in `metrics changes` and `metrics summary`;
  - #640 (PR #659): the new command `aletha usage record`;
  - #651 (PR #661): version 0.1.0;
  - #662 (PR #663): the omp hook module reports the exit code instead of EPIPE, with capped output;
  - #652 (PR #664): `init` imports `eslint-plugin-aletha`.
- `tools/vendor/eslint-plugin.mjs` gets #652's plugin `meta` (PR #664): it now reads `eslint-plugin-aletha` 0.1.0 instead of `@aletha/eslint-plugin` 0.0.0. The presets' rules and messages are unchanged.
- The feature map `eslint-plugin-bundle` was driven again (`drive eslint-plugin-bundle: ok`; it failed before this promote because of the meta lag) and gets `last_verified: 2026-12-06`.

## After merge

- Nothing to do.
- #656 can start: it makes `ship` run `node tools/vendor/aletha.mjs usage record` before the evidence commit.

## Risks and deviations

- **Outside Scope:** `.agents/skills/verify-aletha/features/eslint-plugin-bundle.md`. It covers `tools/vendor/eslint-plugin.mjs`, so map-drift requires it to change together with the bundle.
- **This repo's hooks change with the bundle:** the stop hook and the edit hook run the new CLI from the next session on.
- **No new behaviour beyond the merged tickets:** every change in the bundle comes from the merged tickets listed above. A reviewer reads the source diff `git diff 997e6f73..HEAD -- packages pnpm-lock.yaml '*tsconfig*.json'`, not the bundle text.

## Untested until merge

Nothing beyond what the gate runs on this branch.
