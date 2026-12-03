## Summary

Stage 0's gate check `evidence` is split in two. The row `evidence` now runs the product's built-in `aletha/evidence`, which checks that the proof record of the branch's ticket is present and valid and that every run passed and is current. This repository's own rules over that record move to a new static row `proof-rules` right after it: the frozen `criteria.json`, no stored proof that runs the test suite, and `summary.md`. Each rejecting case of the former check is now red in one of the two rows. `ship`'s local checks become `evidence,proof-rules,review`. Two rules in the `AGENTS.md` table now name `gate:proof-rules`. Stage 0's registry `CHECKS` is left empty; #404 deletes the runner.

## Changes

- `.aletha/gate.json`: `evidence` is `{ "use": "aletha/evidence", "group": "evidence", "fix": "node tools/evidence.mjs run <P-id> \"<claim>\" -- <command>, or node tools/evidence.mjs rerun" }`. New row `proof-rules` runs the judge's `tools/gate/checks/proof-rules.mjs`; its fix names its three causes (a refused proof, `criteria.json`, `summary.md`).
- `tools/gate/checks/evidence.mjs` and its test become `proof-rules.mjs` and `proof-rules.test.mjs`, reduced to the repo's rules. It skips where `evidence` skips: off a ticket branch and inside a proof run. A missing or invalid bundle is left to `evidence`.
- `tools/gate/run.mjs`: `CHECKS` is empty. `run.test.mjs`, `run-report.test.mjs` and the product's `run.test.ts` drop the cases that selected `evidence` from it.
- `tools/gate/gate-json.test.mjs` pins `evidence` (built-in) and `proof-rules` (script) as swapped, each with rejecting cases. A probe check stands in for a Stage 0 row in the cases that test the runner's row rules.
- `ship`'s `LOCAL_CHECKS` and its tests: `evidence,proof-rules,review`.
- `AGENTS.md`: "Proofs do not run the test suite …" and "Code PRs open with the agent's linted `summary.md` …" name `gate:proof-rules`.
- `packages/cli/src/evidence/check.test.ts` keeps the product's verdict per run (failed, stale, current) without importing Stage 0's `checkRuns`.
- `tools/gate/checks/dead-code.json` lists the new script. The docs and the feature maps `evidence` and `gate-run` say all of this; both maps were driven green.

## After merge

none

## Risks and deviations

- **Where each rejecting case of the former check is red now:**

| Case | Row |
| --- | --- |
| policy unreadable | both |
| tampered `criteria.json` | `proof-rules` |
| bundle missing (P1) or invalid (bad JSON, stray file, schema) | `evidence` |
| run failed (exit code or output) | `evidence` |
| run stale or without `changeHash` (P2) | `evidence` |
| stored run of the test suite (P3) | `proof-rules` |
| `summary.md` missing (P4), invalid, or its need undecidable | `proof-rules` |

- **Two frozen criteria were wrong and are changed in the open (`--criteria-changed`):**
  - P3's `sed -i.bak` left `evidence.json.bak` in the record folder, so the bundle was invalid and no rule over stored runs could fire, with the former check as well. P3 now removes the `.bak` file.
  - P5 checked the pr tree out with a detached `HEAD`, which both the built-in and the former check skip as no ticket branch. Its stub also printed no result line, so the row was red even if the judged tree's bundle had judged. P5 now checks the pr tree out on `agent/998-pr`, and its stub prints `evidence ok: stub`, so only the judge's bundle keeps the row red.

  Both keep their claim, and both are red now.
- **The scope grew beyond the ticket text.** Emptying `CHECKS` breaks tests that selected `evidence` from it, so the issue's Scope got those test files, `dead-code.json`, the evidence map and the docs that named the local checks.
- **The `evidence` row keeps `"group": "evidence"`,** which the ticket's row text leaves out. The published check run `aletha/evidence` is built from the rows of that group.
- **`proof-rules` has no `group`.** CI's required `gate` job runs it, so it blocks a merge. It is not part of the published check run `aletha/evidence`, because the workflow's `--only` list for check runs (`.github/workflows/gate.yml`, outside this ticket) names `evidence` only. No follow-up is planned; adding it later means changing that list together with the row.
- **`gate-exec` does not judge staleness.** An earlier doc left that question to this ticket. Only the row `evidence` (the built-in, in the static `gate` job) judges it; `tools/evidence.mjs rerun --check` in `gate-exec` reruns the proofs and ends on the count line.
- **The wording differs between the two lines of a red `evidence` row.** The built-in's problem line names `aletha evidence run`, while the row's `fix:` line names `node tools/evidence.mjs run`. Here proofs are captured with the latter, which adds this repository's capture-time rules (#402).
- **The `proof-rules` fix line names all three of its causes:** a refused proof, `criteria.json` and `summary.md`.
- **One stale comment stays:** the doc comment of `evidenceRunProblems` in `packages/core/src/evidence.ts:338` still names Stage 0's `checkRuns`. It is kept in the vendored bundle, so changing it would make `pnpm promote --check` report the bundle out of date; it goes with the next promote.

## Untested until merge

CI judges this pull request with `main`'s gate config, that is with Stage 0's `evidence` row. The two new rows first judge the pull requests after this one. P1–P5 prove them locally, P5 in CI's layout.
