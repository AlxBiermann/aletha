## Summary

The repo now has `.trellis/gate.json`, the config file of the product's own gate runner, written so that it runs exactly the checks of today's gate (Stage 0) in the same order and phases. Nothing uses the file yet: `pnpm gate`, pre-push, CI and the stop hooks behave as before. It is the step the next self-hosting tickets build on: the stop hooks switch to it in #246, `pnpm gate` and CI in #247. A test keeps the file in step with Stage 0, and the file is now protected by name.

## Changes

- New `.trellis/gate.json`: one row per Stage 0 check, each calling `node tools/gate/run.mjs --only <id>` with Stage 0's phase and fix text; a time budget of 150 s (what the stop hook allows today) and the stop hook's "next step" line for a red gate.
- New test `tools/gate/gate-json.test.mjs`: it fails, naming the check, when Stage 0 gains or loses a check without the file following, when rows are reordered, or when a phase, command or fix text differs from Stage 0's. The budget and the next-step line are compared with copies of today's stop-hook values kept in the test, because #246 deletes that hook.
- `.trellis/gate.json` is listed in `protectedPaths`; `.github/CODEOWNERS` is regenerated, and the shared policy cases and the policy floor test cover the new entry.
- `docs/architecture.md` describes the file, the order of the self-hosting steps and why each keeps the judging job from running the PR's own code.

## After merge

none

## Risks and deviations

- The vendored bundle `tools/vendor/trellis.mjs` on `main` (promoted in #254) is older than the config features this file uses (`phase` and `stop`), and it refuses the file. The proofs therefore run the product from source (`node packages/cli/src/bin.ts gate run`), as the tightened ticket says; the bundle can run the file only after a re-promote (#171 or #246).
- I added `stop.next` here, as the instructions asked, although #246 lists it too; #246 only needs to check it is present.
- A check that Stage 0 skips (for example `evidence` off a ticket branch) shows as passed in the product's report, because the nested Stage 0 run exits 0. The verdict is the same; only that one line differs.
- The rows call `tools/gate/run.mjs` from the judged tree. That is fine for the stop hooks (#246), but the judging CI job must not run the PR's code, so #247 has to change the rows to call the judge's copy through `TRELLIS_GATE_JUDGE`.
- I corrected the expected output of proof P1 after `start` and re-recorded the proof; the PR body shows this change. The refusal for `--phase static --only test` reads `--phase static with --only selects no check (test is exec)`. The frozen criterion had the word `test` after `--only`, which neither runner prints.
- No check tests the file against the product's schema, because code under `tools/` may not import `packages/`. Proofs P1 to P3 show that the source CLI accepts the file. Once #246 or #247 reads the file, a refused file makes the gate red.

## Untested until merge

none
