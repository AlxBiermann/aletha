## Summary

`ship` now runs this checkout's gate through the launcher `tools/gate/launch.mjs`, as `pnpm gate` and the pre-push hook do since #385, and the proof-command rule (#226, #229) recognises every way into the gate, not only `pnpm gate` and Stage 0's runner. For a user of the repo, `ship` prints the product's report where it printed Stage 0's, refuses whenever the gate gives no green verdict, and a proof such as `node tools/vendor/trellis.mjs gate run` or `node tools/gate/launch.mjs --only lint,test` is refused at capture, in the gate's `evidence` check and in `rerun` with the same replacement `pnpm gate` already named.

## Changes

- `ship`'s own gate run (when the pre-push hook will not run) calls `node tools/gate/launch.mjs`; it is green only on exit 0 with `gate: GREEN` as the last line of the report, and a run that does not end on a verdict line (a crash, a missing bundle, output after the verdict) is refused with "gate is red: the run ended without a verdict line".
- The catch-up's local re-check (`evidence` and `review` after GitHub merged `main` into the PR) runs through the launcher too and takes the red ids from the report's last line instead of its first `gate: RED (…)` line, so a nested report no longer hides a second red check; a run without a verdict counts as red.
- A test pins the catch-up's two check ids to the rows of `.trellis/gate.json`: every row is either re-checked locally or listed as left to CI, so a row added later fails the test until someone decides.
- The proof-command rule recognises `node tools/gate/launch.mjs`, the product's `gate run` (vendored bundle, `packages/cli/src/bin.ts` also run directly, the `trellis` bin; each `node` form and the bin also through `pnpm exec` or `npx`) and Stage 0's `--row <id>`, with the same selection rules; a `--root` naming another tree than `.` and a `--config` naming another file than `.trellis/gate.json` are not refused, `--changed`, `--fix`, `--durations`, `--budget` and `--base` select nothing.
- `docs/architecture/gate-exec-time.md` lists the forms; `docs/architecture/self-hosting.md` marks this step of #247 done.

## After merge

none

## Risks and deviations

- `ship` now runs the product's gate where it ran Stage 0's: the differences #385 lists apply (a check Stage 0 skips shows as `✔`, the 1200 s budget, the product's refusal texts), and starting the bundle per row costs a few seconds more.
- A proof with `--fix` and the `test` check selected is refused like any whole gate; with `test` not selected it is allowed: the rule is about the test suite, and a proof that changes files is already refused by `ship` ("proof commands left changes in the working tree").
- The rule does not inspect the stop hook's entry (`node tools/hooks/stop.mjs`, `trellis hook stop`), which also runs the gate: a script entry point, as before.
- `ship` reads the verdict only from the report's last line, slightly stricter than the Goal's "last `gate: ` line" (review finding): both runners end their report with it, and output after it means the run did not finish as a gate run.
- `docs/architecture/self-hosting.md` was added to Scope after `start` for its #247 status line.

## Untested until merge

- `gate-exec` re-runs the six proofs on the Linux runner (Actions has no minutes until 2026-12-01); they need no network and no `rg`.
