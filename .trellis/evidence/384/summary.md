## Summary

This PR re-promotes the CLI bundle `tools/vendor/trellis.mjs` so that it carries `trellis gate run --durations` (#382) and `--fix` (#383), which #247 needs before `pnpm gate` and pre-push can move to the vendored runner. Merged alone, it changes nothing you can observe in this repository: the static gate (`feature-map`, `map-drift`, `ratchet`), the ESLint findings and the stop hook give the same results with the old and the new bundle. The new flags and commands only become available to the next tickets, #385 first. The bundle is built from `main` at `8a2c8dd`, whose last change to `packages/` and `pnpm-lock.yaml` is `7a785f3` (#416).

## Changes

- `tools/vendor/trellis.mjs`: 700033 bytes, sha256 `375d695af8ac8635d383ca2c617a376be88071f59b0118f6905d44ee8c0e92a7` (was 674999 bytes, `342c29264ba384dbcae7b1426a61c5742df75c144d39933156234b59a63527e8`, the build of `087e5e8`: with `packages/` and `pnpm-lock.yaml` of `087e5e8` laid over a copy, `pnpm promote --check` reports the old bundle up to date). Written by `pnpm promote` only; a second `pnpm promote` writes the same bytes, and `pnpm promote --check` confirms it (P1).
- `tools/vendor/eslint-plugin.mjs` is unchanged: `pnpm promote` writes the same 44723 bytes, sha256 `46b181e068553647aac42d3ef83622232e83daaeb52afc46488ae3c4ec0b43a5`, because `git log 087e5e8..8a2c8dd -- packages/eslint-plugin pnpm-lock.yaml` is empty.
- What the CLI bundle gains, from `git log 087e5e8..8a2c8dd -- packages/cli packages/core` (five commits, no others under `packages/` or in `pnpm-lock.yaml`): `634f7aa` #410 (ticket #382) `gate run --durations`, each check's line ends with its seconds (P2); `afb6757` #412 (ticket #388) `trellis correct check`, which on this repo prints `corrections ok: 21 line(s)`; `77e2d03` #413 (ticket #367) `trellis verify lint <skill-dir>`; `95a33a7` #415 (ticket #133) the proof environment of the `evidence` commands also drops `TRELLIS_APP_CONFIG`; `7a785f3` #416 (ticket #383) `gate run --fix` runs each check's `autofix` command first and refuses together with `--root` (P3).
- Static gate, old and new bundle on this branch's tree: `map lint ok: 26 file(s)`; `map drift ok: 26 map file(s)` with the same changed-file count for both; ESLint with `eslint.config.ratchet.js` over `packages` and `tools`: 285 files, 55 messages (complexity 32, max-depth 13, max-lines 2, max-lines-per-function 2, max-params 1, `trellis/no-imperative-timers` 5), message list sha256 `6c2becfbf7e4c345541a3bc931185450a9e8a1f0c0b980124325e8113ba97f74` (the plugin bundle is the same file); `ratchet ok: 285 file(s) linted, 55 violation(s) within the baseline`, `ratchet base ok`. `node tools/gate/run.mjs --only feature-map,map-drift,ratchet` prints the same three `✔` lines before and after the promote.
- Stop hook, driven through the launcher `tools/hooks/stop.mjs` for Claude Code and omp with the old and the new bundle, in a scratch copy on a ticket branch whose `.trellis/gate.json` keeps this repo's `stop` settings (`next` and, since #409, `handoff`) and has one red row: the same sequence for both bundles and both harnesses, block, block (each ending with this repo's `stop.next`: `Fix the cause, then finish with node tools/ticket.mjs ship. …`), the hand-over block with this repo's text (`Round 3 and the gate is still red: stop fixing and run node tools/ticket.mjs block 999 "…"`), then release. The full reason texts hash the same with both bundles.
- The proof environment change of #415 reaches nothing here: no file in this repository runs the vendored `evidence` commands. Proofs run through Stage 0's `tools/evidence.mjs`, and the CI workflow's evidence page runs `node packages/cli/src/bin.ts evidence page` from source. The bundle runs only in the gate checks `feature-map`, `map-drift`, `ratchet` (`map lint`, `map drift`, `ratchet check`) and in the stop hook (`hook stop`).

## After merge

none

## Risks and deviations

- The ticket's Scope lost its second line (`tools/vendor/eslint-plugin.mjs`, "only if `pnpm promote` rewrites it") before `start`: nothing under `packages/eslint-plugin` or in `pnpm-lock.yaml` changed since the last promote, so `pnpm promote` cannot rewrite it. The Goal now says that the gained tickets are counted from the last promote's source commit (`087e5e8`), not from the promote commit itself; both ranges hold the same five commits.
- The stop-hook comparison used a gate config reduced to one red row with this repo's `stop` key, as #378 did: the full gate takes minutes per stop, and the rounds are counted the same whatever the rows are.
- If a change to `packages/` or `pnpm-lock.yaml` merges before this PR, P1 turns red and the branch needs `pnpm promote` again.

## Untested until merge

- P1 rebuilds the bundles on Linux only when the CI job `gate-exec` re-runs the proofs; GitHub Actions runs no jobs for this repository until 2026-12-01, so the Linux rebuild is unverified. Earlier promotes built the same bytes on macOS and Linux.
- A live Claude Code or omp session ending on a red gate with the new bundle: both entries were driven here as the harnesses call them (stdin JSON into `tools/hooks/stop.mjs --harness claude|omp`).
