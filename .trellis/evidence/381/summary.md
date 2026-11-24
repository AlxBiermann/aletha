## Summary

Each row of `.trellis/gate.json` ran `node tools/gate/run.mjs --only <id>` relative to the tree being judged. So with `trellis gate run --root <dir>` the judged tree supplied its own judge (a copy whose own `corrections.mjs` always passed was judged green with a broken queue line), and on a red gate the product's report repeated Stage 0's whole report inside its own, including a second `gate: RED (<id>)` line. Now every row runs the judge's Stage 0 runner against the judged tree and prints only that check's own output. Locally and in the stop hooks nothing else changes: without `--root` the judge and the judged tree are the same checkout.

## Changes

- `node tools/gate/run.mjs --row <id> [--root <dir>]` runs one check and prints only its own output (a red check's output, a skipped check's reason), with no status, `fix:` or `gate:` line; exit 0 on pass or skip, 1 on fail.
- `--row` refuses `--only`, `--phase`, `--fix`, `--durations`, a second id or a second `--row`; an unknown id gets Stage 0's `unknown check id(s): …` refusal.
- Every row of `.trellis/gate.json` is now `node "$TRELLIS_GATE_JUDGE/tools/gate/run.mjs" --row <id> --root "$TRELLIS_GATE_ROOT"`; `phase` and `fix` are unchanged.
- A red gate through the product now reads exactly like Stage 0's report: each red check's output once and one `gate: RED (<ids>)` line, the last. The green report is byte for byte what it was.
- `tools/gate/gate-json.test.mjs` holds the rows to the new form and rejects the old `--only` form, a row that runs `tools/` relative to its working directory, and the judge's runner without `--root`.
- `parseArgs` in `tools/gate/run.mjs` was split into small helpers; its complexity violation is gone and `.trellis/baseline.json` is lowered by one.
- `docs/architecture/self-hosting.md` and `docs/architecture/one-command.md` describe the new row form; `one-command.md` was added to the ticket's Scope after `start` because it named the old form.

## After merge

none

## Risks and deviations

- The proof criteria P1 and P3 were tightened before `start` so that their temporary file or directory is removed (`trap … EXIT`); their intent is unchanged.
- `pnpm gate`, pre-push and CI still run Stage 0 directly; only the stop hooks run the product over these rows until #385 and #387.

## Untested until merge

- The rows under a real judging job in CI (`base/` judging `pr/`): CI does not use the product runner yet (#387), and Actions runs no jobs until 2026-12-01.
