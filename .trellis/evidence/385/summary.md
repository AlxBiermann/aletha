## Summary

`pnpm gate` and the pre-push hook now run the product's gate (`node tools/vendor/trellis.mjs gate run` over `.trellis/gate.json`) instead of Stage 0's `tools/gate/run.mjs`, through a small launcher, `tools/gate/launch.mjs`, as the stop hook already does since #246. For a user of the repo the command, the checks, every report line and the last line (`gate: GREEN` / `gate: RED (<ids>)`) stay the same; the visible changes are listed under Risks. `gate-exec` runs `pnpm gate`, so it moves too; the judging job `gate` keeps calling Stage 0 directly until #387, and `ship`'s own gate runs and the proof-command rule stay Stage 0 until #386.

## Changes

- New `tools/gate/launch.mjs`: runs the bundle of its own checkout in that checkout's top level, resolves `--root` against the caller's directory, and passes `--budget 1200` unless the caller gives one (the config's 150 s is the stop hook's limit; `gate-exec`'s `test` check alone takes up to 356 s).
- Fail closed: the launcher exits 0 only when the bundle exits 0 and its last line is `gate: GREEN`. A red report and a refused flag pass through unchanged; a missing bundle, a crash, another exit code, or exit 0 without that line exit 1 and say `restore it with git checkout origin/main -- tools/vendor/trellis.mjs`. On `--help` only the bundle's usage passes with exit 0 (it starts with `Usage: trellis gate run` and has no `gate:` line); anything else is judged like a gate run.
- `package.json`: `"gate": "node tools/gate/launch.mjs"`. `.githooks/pre-push`: `exec node tools/gate/launch.mjs`; the refusal to push to `main` and the environment scrubbing are unchanged.
- `.trellis/gate.json`: the `format` and `lint` rows carry Stage 0's `--fix` commands as `autofix` (Prettier `--write`, ESLint `--fix`), so `pnpm gate --fix` keeps working. `tools/gate/gate-json.test.mjs` holds them to what Stage 0's `runGate({ fix: true })` actually runs (it runs it on a tree whose tools log their arguments) and rejects a missing, changed or extra `autofix`.
- Tests: `tools/gate/launch.test.mjs` (arguments, every outcome, and the real pre-push hook on a green, a red and a missing bundle and on a push to `main`); the pre-push identity test stubs the launcher instead of `run.mjs`.
- `AGENTS.md` Commands row for `pnpm gate`; `docs/architecture/one-command.md` and `docs/architecture/self-hosting.md` describe the launcher and every difference to Stage 0; the header comment and usage line of `tools/gate/run.mjs` now name `node tools/gate/run.mjs` instead of `pnpm gate` (comments and one message, no behaviour).

## After merge

none

## Risks and deviations

- Differences to Stage 0, all measured by running both runners with the same flags in a scratch copy of this repo: a check Stage 0 skips shows as `✔ <id>` (`evidence` and `review` off a ticket branch, `evidence` inside a proof run, `review` without a changed file; same verdict, decided in #247). `--fix` runs only the selected rows' fixes (Stage 0 ran Prettier and ESLint whatever `--only` said) and prints `gate: --fix: no selected check has an autofix command; nothing was repaired` on stderr when there are none. `--fix --root` is refused. An unknown flag, `--only` or `--root` without a value, and a `--root` that is not a directory are refused in the product's words (for example `error: unknown option '--nope'`) instead of Stage 0's; exit 1 and stderr as before. `--row` (Stage 0's row flag) is not a launcher flag; `--budget`, `--changed`, `--base`, `--config` are new.
- Time, measured on this machine in one scratch copy of this repo on `main`, Stage 0 and the launcher alternating, three runs each: `--phase static` took 14.9, 14.0 and 19.3 s with Stage 0 and 17.4, 17.4 and 21.9 s with the launcher (load 3.6 to 6.3), about 2.5 s more (the product starts one Stage 0 process per row; the grooming measured about 1.4 s for that). The whole gate took 193.0, 169.3 and 193.6 s with Stage 0 and 249.3, 245.0 and 200.1 s with the launcher, but the load rose to 13 to 39 during those runs (other agents' gates), so the gap there (7 to 76 s) is mostly load; the pair at the lowest load differed by 6.5 s. Pre-push therefore gets a few seconds slower, as the ticket expected, until #248's swaps stop starting the Stage 0 runner per row.
- The proof-command rule (#226) still recognises only `pnpm gate` and `tools/gate/run.mjs`: `pnpm gate --phase static` is classified as before (allowed), `pnpm gate` and `pnpm gate --only lint,test` are refused as before, but a proof that calls `node tools/gate/launch.mjs` directly is not inspected yet. That rule moves to the launcher in #386, as the tracker #247 plans.
- `ship`'s own gate runs (`tools/ticket/commands/ship-evidence.mjs` and `ship-merge.mjs` since #429) and `tools/ci/local-verify.mjs` still call Stage 0 directly (#386, #363); they judge with the same checks.
- Scope: `tools/ticket/identity.test.mjs` is also in #105's Scope; started with `--allow-overlap` on the orchestrator's word, and only the stub's file name changed there. `tools/gate/run.mjs` was added to the Scope after `start` for its header comment and usage line (review finding).

## Untested until merge

- `gate-exec` on the runner (Actions has no minutes until 2026-12-01): its first run after the merge must show `✔ test (<seconds> s)` and `gate: GREEN` as its last line. Locally `pnpm gate --phase exec --durations` through the launcher printed `✔ test (203.8 s)` and `gate: GREEN` (load about 24), inside the 1200 s budget; under the config's 150 s it would have timed out.
