## Summary

Since #226, `node tools/evidence.mjs run` refuses to capture a proof that runs the test suite, but a record written before that, or edited by hand, still made CI run the suite twice and the `gate` check did not notice. Now the `evidence` check in `gate` applies the same rule to the stored record, and `evidence.mjs rerun` (also `rerun --check` in `gate-exec`) refuses such a record before it runs any proof. Only the record of the branch's own ticket is judged: the older records already on `main` stay as they are.

## Changes

- The `evidence` gate check refuses a stored proof run that runs the test suite, naming the run id, its command and the command to capture instead (`pnpm gate --phase static`, the `--only` list without `test`, or tests by path).
- `node tools/evidence.mjs rerun` and `rerun --check` refuse such a record with the same lines before executing any proof; #226's test that `rerun --check` still re-ran such a run is replaced by this one.
- One definition of the rule: the capture refusal, the gate check and `rerun` all use `tools/lib/proof-command.mjs`.
- Records of earlier tickets are never judged: when this ticket started, 57 of the 101 records on `main` held such a run (captured before #226); they stay green, which a test and proof P5 show.
- `AGENTS.md` names `gate:evidence` as an enforcer of "Proofs do not run the test suite"; `docs/architecture.md` describes the new refusal under "Gate architecture" and "Still exposed".

## After merge

none

## Risks and deviations

- Once this is on `main`, `main`'s judge refuses such a run in every open PR. Of the open agent PRs when this shipped, only #300 (#245) carries one: its P1 runs `node tools/gate/run.mjs $args` in a loop, and the rule cannot see what `$args` holds, so it counts as a whole-gate run. Merging #300 before this PR avoids that; otherwise its agent re-captures P1 so that the gate arguments are written out, then ships again.
- While tightening the ticket I added the `rerun` refusal (Goal 2), the explicit grandfathering rule (Goal 3) and proofs P3 to P5, and dropped `tools/gate/run.mjs` and `.trellis/baseline.json` from Scope: the check's `fix:` line already names `node tools/evidence.mjs run`, and each refusal line names the exact re-capture.

## Untested until merge

- That `gate` on GitHub, judging with `main`'s `tools/`, refuses such a run in another PR: until this merges, `main`'s judge has the old check. P2 runs the real gate on a copy of this tree instead.
