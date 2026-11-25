---
covers:
  - "packages/cli/src/level/**"
  - "packages/core/src/level*"
  - "packages/cli/src/metrics/summary.ts"
last_verified: 2026-11-25
status: verified
---

# level

## Sub-features

- `aletha level [--ref <ref>] [--until <YYYY-MM-DD>] [--window <days>] [--min-sample <n>] [--github <file>]`
  prints the maturity levels 0 to 4 of `docs/architecture/maturity-levels.md` for one day: a
  line with the day, its window and the number of changes, then per level a line
  (`level 2 Proven: 1 of 3 criteria met`, with `; unlocks …` where the level unlocks something)
  and exactly one line per criterion, then `reached:` and the demotion rule. Defaults: ref
  `main`, until today in UTC, window the level table's `windowDays` (30), min-sample 1.
- A criterion line starts with its status, then the criterion's text and the measured value with
  the threshold: `[met] first PR with evidence merged: evidence_changes 2 (needs >= 1)`,
  `[open] evidence share ≥ 90 %: evidence_share 0.6667 (needs >= 0.9)`. A measured criterion
  whose column is empty in the row is
  `[not measured] flake rate < 2 %: flake_rate is empty (needs < 0.02)`; a criterion without a
  measurement is `[not measured] stop gate active: no measurement defined`.
- The numbers are those of `aletha metrics summary` for the same `--ref`, `--until`, `--window`,
  `--min-sample` and `--github`: the command calls the same reader (`readSummary`) for the one
  row of `--until` and never parses its output, so both commands print the same values.
- Four criteria are measured: `evidence_changes`, `evidence_share`, `revert_rate`, and
  `flake_rate`, which needs `--github` with a snapshot of `aletha metrics fetch` that covers the
  window. Five have no measurement and are never met: the verify skill ran end to end, presets
  in baseline mode, stop gate active, required checks active, ≥ 1 correction class enforced as a
  check.
- `reached:` names the highest level met together with every level below it, or
  `none (level 0 is open)`. `demotion to level 2:` is `triggered` with the trigger that holds
  (`revert_rate 0.3333 > 0.02`) or `not triggered`, each with the value of both triggers or
  `not measured`.
- With `--github` the output starts with the snapshot's line
  (`github snapshot: acme/widgets from 2026-11-01, fetched 2026-11-05T12:00:00Z`, plus
  `; not compared: no GitHub origin remote`) and a blank line, as the text of `metrics summary`
  does. When a measured column is empty, the last line is
  ``empty columns: `aletha metrics summary` with the same options says why``.
- Exit 0 whatever the levels say: the command displays and decides nothing. Text is the only
  format; the CSV export is `metrics summary --format csv`.
- Refusals are the reader's, unchanged on stderr with nothing on stdout, exit 1; the lines start
  with `metrics summary:` and name the option `level` shares: an `--until` that is no real date,
  a `--window` not from 1 to 3660, a `--min-sample` below 1; then a `--github` file that is
  missing, not JSON, breaks the snapshot schema (key path first) or is of another repository
  than `origin`; then outside a git repository, a shallow or partial clone, an unknown ref.
  `--days` and `--format` do not exist here: commander refuses them as unknown options.
- Read-only and offline: the reading git commands of `packages/cli/src/metrics/git.ts` and the
  `--github` file; it runs nothing from the repository.

## How to get to it (user POV)

In any full clone, `aletha level` prints where `main` stands today over the last 30 days. After
`aletha metrics fetch --since 2026-11-01`, add `--github .aletha/.cache/metrics/github.json` for
the flake rate, with a `--window` that starts on or after the snapshot's first day.
`--until 2026-11-25 --ref` with a full SHA pins the output so it does not change with the clock or
the branch. During development the command is `node packages/cli/src/bin.ts level`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs level`. It makes an empty temp repo with
the history of the `metrics-summary` driver (fixed dates and identity): a root; `feat: a (#1)` on
11-02 and `feat: b (#4)` on 11-03 with the bundles of `fixtures/metrics/history/`; `feat: c (#3)`
at 11-03 23:59:59Z without a bundle; its revert at 11-05 00:00:00Z; an unresolved
`Revert "feat: z"` on 11-06; the re-land of c on 11-07. It asserts the whole output of
`--until 2026-11-06` (3 changes; `evidence_changes 2` met, `evidence_share 0.6667` open,
`revert_rate 0.3333` open, the demotion rule triggered by it, exit 0), of `--until 2026-11-07`
(`revert_rate 0.0000` met, not triggered), of `--until 2026-11-08 --window 1` (0 changes:
`evidence_changes 0` open, both rates `is empty`), then with a copy of
`fixtures/metrics/github/snapshot.json` (since 11-01, fetched 11-05) of
`--until 2026-11-02 --window 2 --github github.json` (the snapshot line first; `flake_rate 0.2857`
open and the rule triggered by it) and of the same without `--window` (the 30-day window starts
before the snapshot: `flake_rate is empty`), and the refusals of `--until 2026-02-30` and of
`--github missing.json`.

## Gotchas

- No level is reached today, for any repository: level 0 holds a criterion without a
  measurement (the verify skill ran end to end), and so do levels 1 and 2. Git and a
  `metrics fetch` snapshot do not hold those five facts, and the command invents no measurement;
  which signal stands for each is an open owner question on #23. Until then `reached:` is
  `none (level 0 is open)` also when every measured criterion is met.
- `--until` defaults to today in UTC, so the output changes with the clock: proofs pin `--until`
  and `--ref` to a full SHA.
- The default 30-day window usually starts before a fresh snapshot's `since`: the flake rate is
  then `is empty`, not zero. `aletha metrics summary` with the same options says why a column is
  empty.
- A refusal says `metrics summary:`, not `level:`: the reader's lines are printed unchanged.
- Every value is counted in the window, `evidence_changes` included: "first PR with evidence
  merged" is open for a window without such a change, whatever came before it.
- `--window` changes the period every value is counted in, not the criterion's text: with
  `--window 5` the line still reads `revert rate ≤ 2 % over 30 days`. Only the first output line
  shows the window used; the level table's period is the default.
- The demotion rule can be triggered while no level is reached; it caps a reached level above 2,
  which no repository has today.
