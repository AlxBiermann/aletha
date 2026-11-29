## Summary

The stop hook of a ticket session no longer runs the whole test suite. `.aletha/gate.json` now sets `"skip": ["test"]` under `stop`, so a session's stop is judged on the 17 `static` rows (format, lint, typecheck, boundaries, …, evidence, review) in about 20 s instead of about two and a half minutes. The tests still run before every push (`.githooks/pre-push` runs `tools/gate/launch.mjs`, every row) and in the required check `gate-exec`, so a failing test no longer blocks a session's stop, but it still cannot be pushed or merged.

## Changes

- `.aletha/gate.json`: `stop.skip` is `["test"]`; the vendored bundle (promoted in #571) accepts the key.
- `tools/gate/gate-json.test.mjs`: pins `stop` to exactly `{ next, handoff, skip: ["test"] }`; new rejecting cases for a `stop` without `skip`, with an empty or another list, or with the keys in another order; a test that the skipped check is the only one and is an `exec` check, so every `static` row still judges a stop.
- `AGENTS.md`: the stop-hook rule now says the stop gate blocks on a red `static` row; a new row says `test` is left out of the stop gate and is enforced by `.aletha/gate.json`, `tools/gate/gate-json.test.mjs`, `.githooks/pre-push` and `ci:gate-exec`.
- `docs/architecture/one-command.md`, `self-hosting.md`, `parallel-work.md`: describe what the stop gate runs now instead of "once a follow-up sets the key", and which readers of `.aletha/gate.json` use `stop`.

## After merge

none

## Risks and deviations

- Measured on this machine (10 cores), each in a `with-copy.mjs --git` copy on the scratch ticket branch `agent/999-probe` with one committed README line and a proof for issue 999, with `node tools/hooks/stop.mjs --harness claude`:
  - Before (`main`'s config, all 18 rows): 142 s at load average 6.0, all rows judged (red only on a formatting slip in the probe line); a second run at load average 6.6: 150 s and 151 s, the budget ran out during `test`, and the stop went through without a verdict on `test` and the 14 rows after it (the cut-off rule of #209).
  - After (this branch, 17 rows): 22 s at load average 4.3, every row judged, stop allowed.
  - With a broken test added (a failing `tools/coverage/probe-broken.test.mjs`, gitignored, so the branch and its proofs are unchanged): after the change the stop hook allowed the stop in 21 s; `node tools/gate/launch.mjs` (what pre-push runs) took 170 s and ended `gate: RED (test)` with `1 failed | 5855 passed`. With `main`'s config the same broken test was not judged at all at load 6.6 (cut off), and at load 6.0 it turned the stop red.
- No other gate was running during the measurements, so the times are from an otherwise busy but gate-free machine (load average 4 to 7). Under the loads of #209 (9 to 40) the 17 static rows should still fit in the 150 s budget, but that is not measured here.
- `docs/architecture/gate.md` still says "this repo's stop hooks run it without `--phase` (#246)"; that stays true (`stop.skip` is applied as a selection, not a phase) and the file is outside this ticket's Scope.
- Stage 0 readers: `tools/gate/run.mjs` (also CI's `gate` job and the owner's `--phase static --root` check) does not read `.aletha/gate.json`; `tools/gate/launch.mjs` passes it to the bundle's `gate run`, which validates `stop.skip` against the rows and still runs every row; `tools/ticket/commands/ship-gate.test.mjs`, `tools/hooks/stop.test.mjs` and `tools/lib/bundle-callers.test.mjs` read only `checks`, `budgetSeconds` or the row commands and pass unchanged.

## Untested until merge

- `gate-exec` on the Linux runner: P2 needs `jq`, which the Ubuntu runner image ships; not run there because Actions starts no jobs until 2026-12-01.
