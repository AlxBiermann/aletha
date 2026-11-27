## Summary

Ticket #296 asked that agent-path files outside `docs/` stop pointing at the old architecture file
`docs/architecture.md` and name the section file under `docs/architecture/` instead. All 25 such
lines in feature maps, drivers, product code and the reference fixtures' smoke scripts now name the
section file. Two of them are texts a user sees: the help of `aletha metrics` and the `fix:` lines
of `aletha correct propose` refusals. The vendored bundle in `tools/vendor/` shows them only after
the next promote.

## Changes

- `aletha metrics --help` names `docs/architecture/metrics.md`.
- The `fix:` lines of `aletha correct propose` refusals name `docs/architecture/correction-loop.md`. Its tests, its driver and its feature map say the same.
- Comments in the core metrics modules name `metrics.md`, `metrics-flake-rate.md`, `metrics-ci-minutes.md` and `metrics-lead-time.md`.
- The feature maps `gate-run`, `metrics-changes`, `metrics-summary` and the three `reference-*` maps name the section file. So do the `reference-*` drivers and the three fixtures' `smoke.mjs` comments.
- The changed files are covered by 8 feature maps: `metrics-changes`, `metrics-summary`, `metrics-fetch`, `correct-propose`, `reference-vite-react`, `reference-next`, `reference-electron` and `drive-electron`. All 8 were driven again on 2026-11-27 and passed, and each has a new `last_verified`. The 4 fixture drives ran locally after the fixture installs and are not stored proofs, because CI has no fixture install.

## After merge

- Promote the CLI bundle so the vendored `aletha` prints the new texts: run `pnpm promote` in a checkout of `main` and open its PR. #552's promote, now in flight, does not include these texts. Until then `node tools/vendor/aletha.mjs metrics --help` still names `docs/architecture.md, Metrics`.

## Risks and deviations

- Before `start`, the scope grew from the ticket's first draft. These files were added to the codebase after the ticket was written: the Next.js and Electron fixtures with their maps, drivers and smoke scripts, the `correct propose` hint with its tests, its driver and its map, and `drive-electron`. The frozen check P1 needs all of them changed.
- Files that use `docs/architecture.md` only as a sample path were left unchanged (`fixtures/protected-paths/agent-paths.json`, tests under `tools/`). So were old evidence files and protected files, which belong to #297.

## Untested until merge

- The `fixtures` CI job (install, build and smoke of each reference fixture on Linux) has not run. Its scripts changed only in comments.
