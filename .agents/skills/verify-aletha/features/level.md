---
covers:
  - "packages/cli/src/level/**"
  - "packages/core/src/level*"
  - "packages/core/src/repo-signals*"
  - "packages/core/src/policy.ts"
  - "packages/cli/src/metrics/summary.ts"
  - "fixtures/level/**"
last_verified: 2026-12-22
status: verified
---

# level

## Sub-features

- `aletha level [--ref <ref>] [--until <YYYY-MM-DD>] [--window <days>] [--min-sample <n>] [--github <file>] [--format text|json]`
  prints the maturity levels 0 to 4 of `docs/architecture/maturity-levels.md` for one day: a
  line with the day, its window and the number of changes, then per level a line
  (`level 2 Proven: 1 of 3 criteria met`, with `; unlocks …` where the level unlocks something)
  and exactly one line per criterion, then `reached:` and the demotion rule, then what each
  repository signal does not show. Defaults: ref `main`, until today in UTC, window the level
  table's `windowDays` (30), min-sample the table's `minSample` (20).
- Four criteria read a column of `aletha metrics summary` for the same `--ref`, `--until`,
  `--window`, `--min-sample` and `--github`: the command calls the same reader (`readSummary`)
  for the one row of `--until` and never parses its output, so the JSON schema of
  `metrics summary --format json --schema <n>` (#883) does not reach it. Their lines:
  `[met] first PR with evidence merged: evidence_changes 2 (needs >= 1)`,
  `[open] evidence share ≥ 90 %: evidence_share 0.0500 (needs >= 0.9)`, and
  `[not measured] flake rate < 2 %: flake_rate is empty (needs < 0.02)` while the row has no CI
  attempts (no `--github`, or a window the snapshot does not cover).
- Five criteria read a repository signal (`docs/architecture/level-signals.md`), each `>= 1`:
  `verified-features` (the verify skill ran end to end), `ratchet-baseline` (presets in baseline
  mode), `stop-hooks` (stop gate active), `gate-workflows` (required checks active),
  `enforced-classes` (≥ 1 correction class enforced as a check). Their lines carry the signal's
  value and its one line of detail, which names what was found or the first thing missing:
  `[met] stop gate active: stop-hooks 1 (needs >= 1): the stop command is wired for claude (.claude/settings.json)`.
- Required checks (#648): with `--github`, `gate-workflows` is judged on the checks the snapshot says
  the default branch requires, whatever reports them:
  `[met] required checks active: gate-workflows 1 (needs >= 1): main requires "Delos" (ruleset), says the GitHub snapshot`.
  None required is `[open]` with value 0 also beside a workflow file:
  `a required status check is missing: … says the GitHub snapshot; a gate workflow is there: …` (or
  `a gate workflow is missing too: …`). Without a snapshot, with one that holds no required checks,
  or when GitHub hid a source from the token and the rest requires none, the workflow files decide
  and the detail starts `judged by the workflow files alone, <why>: …`. The limit line under the
  levels follows whichever decided.
- Level in force (#1209): under `reached:` stands `in force: <n> (<why>)`, by the policy in the tree
  of the judged commit: the lower of the confirmed level (key `level` of `.aletha/policy.json`) and
  the reached one, raised by an override `level:<n>` up to and including its last day, or
  `none (no level is confirmed in .aletha/policy.json)`. Required checks nobody read (no snapshot,
  one without them, a source GitHub hid) do not count here although `reached:` counts them by the
  workflow files: at most level 0 is in force without an override, and
  `unread: the required checks, so they do not count for the level in force: <why>` follows. When the
  level that counts is above the confirmed one, `proposed: level <n>` follows with the policy key to
  add, but not while the demotion rule is triggered. A policy that is no JSON or
  breaks the schema puts none in force and names its first problem; exit 0 as ever.
- `--format json` (#649) prints the evaluation behind the text as one document, `schema` 2
  (`levelJsonSchema` in `packages/core/src/level-json.ts`; shape in
  `docs/architecture/maturity-levels.md`): the snapshot's line in `githubSnapshot`, the values of
  the row, `inForce` (level, reason, confirmation, override, proposal, why the required checks are unread), `signalLimits` for the signals that were read. Conformance cases for other readers:
  `fixtures/level/json/`. `--format xml` is a usage error.
- The signals are read from the tree of the commit `--ref` resolves to, through git objects
  (`git ls-tree -r`, `git cat-file blob`): never from the working directory. A file that is
  deleted, edited or added without a commit changes nothing; an older `--ref` is judged by the
  files it had. Symlinks and submodule entries are not listed; a file above 1 MiB is not read,
  and no more than 2000 files and 32 MiB in all (a file left out reads
  `its text was not read`). The bounds are `TREE_TEXT_BOUNDS` in
  `packages/cli/src/metrics/git.ts` since #611, which `metrics hotspots` reads its review records
  with too.
- A signal says that files are there, not that a setting is on. After the demotion line (and the
  `empty columns:` line) the command prints
  `repository signals are files at the judged commit; not shown:` and one line per signal with
  what it does not show: for `gate-workflows`, that a ruleset requires the check runs; for
  `stop-hooks`, that a harness loads the hook; for `verified-features`, which revision of the app
  the run drove; for `ratchet-baseline`, which rules the ESLint config applies and which tool
  writes the SARIF file; for `enforced-classes`, that the named check exists.
- `ratchet-baseline` counts a gate row whose `ratchet check` reads `--eslint-json` or `--sarif`
  in the same simple command; the root `eslint.config.ratchet.*` is needed only where the row
  reads `--eslint-json`, so a ratchet that reads only SARIF reaches it without any ESLint config.
- Minimum sample: a criterion on a rate is judged only when the rate rests on at least 20 of
  what it counts: changes for `evidence_share` and `revert_rate`, CI attempts (`ci_runs`) for
  `flake_rate`. Below that the line reads
  `[open] evidence share ≥ 90 %: sample too small: changes 3 (needs >= 20)` and the criterion is
  never met, also when the rate is perfect or empty. A demotion trigger below the sample does not
  hold and reads `revert_rate sample too small`. Counts such as `evidence_changes` have no sample.
- `--min-sample <n>` above 20 raises that rule (`needs >= 21`); a lower value does not lower it:
  `--min-sample 1` prints the same levels as the default.
- `reached:` names the highest level met together with every level below it, or
  `none (level 0 is open)`. `demotion to level 2:` is `triggered` with the trigger that holds
  (`revert_rate 0.0500 > 0.02`) or `not triggered`, each with the value of both triggers,
  `not measured` or `sample too small`. Level 4 has no criteria and is never reached.
- With `--github` the output starts with the snapshot's line
  (`github snapshot: acme/widgets from 2026-11-01, fetched 2026-11-05T12:00:00Z`, plus
  `; not compared: no GitHub origin remote`) and a blank line, as the text of `metrics summary`
  does. When a column criterion is `not measured`, the line
  ``empty columns: `aletha metrics summary` with the same options says why`` follows the demotion
  line.
- Exit 0 whatever the levels say: the command displays and decides nothing. The CSV export is
  `metrics summary --format csv`.
- Refusals are the reader's, unchanged on stderr with nothing on stdout, exit 1; the lines start
  with `metrics summary:` and name the option `level` shares: an `--until` that is no real date,
  a `--window` not from 1 to 3660, a `--min-sample` below 1; then a `--github` file that is
  missing, not JSON, breaks the snapshot schema (key path first) or is of another repository
  than `origin`; then outside a git repository, a shallow or partial clone, an unknown ref.
  `--days` does not exist here: commander refuses it as an unknown option.
- Read-only and offline: the reading git commands of `packages/cli/src/metrics/git.ts` and the
  `--github` file; it runs nothing from the repository.

## How to get to it (user POV)

In any full clone, `aletha level` prints where `main` stands today over the last 30 days. After
`aletha metrics fetch --since 2026-11-01`, add `--github .aletha/.cache/metrics/github.json` for
the flake rate, with a `--window` that starts on or after the snapshot's first day.
`--until 2026-11-25 --ref` with a full SHA pins the output so it does not change with the clock,
the branch or the working directory. During development the command is
`node packages/cli/src/bin.ts level`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs level`. It makes a temp repo (fixed
dates and identity) with a root commit and `feat: a (#1)` on 11-02, which holds the bundle of
`fixtures/metrics/history/1/` and every file the signals read: the files of `fixtures/level/repo/`
(the skill `verify-app` with one `verified` feature, `.aletha/baseline.json`, `.aletha/gate.json`
with a `ratchet check` row, the stop hook `planStopHook` plans for Claude Code, a queue with one
class whose rule is `gate:lint`), the feature's run record, whose three sha256 the driver
computes (its rule for the map's text, the map without its `status` and `last_verified` lines,
is a copy of the product's `verifyRecordMapText`: the driver imports nothing from `packages/`),
`eslint.config.ratchet.mjs` (written by the driver: a fixture may not carry that name)
and the workflow `aletha gate workflow --cli "npx aletha"` prints. It asserts the whole output
of:

- `--until 2026-11-06` on that commit: all five signals met with their details,
  `reached: level 1 Guarded`, level 2 open with `sample too small: changes 1 (needs >= 20)`, the
  five lines of what the signals do not show;
- the same while the working directory has the run record deleted and `.claude/settings.json`
  overwritten, uncommitted: the same output;
- after `chore: drop the run record (#2)` is committed: `verified-features 0` naming the map
  without a record, `reached: none (level 0 is open)`;
- `--ref <first commit>` after that: the first output again;
- after 18 more changes on 11-04 and the revert of the last on 11-05 (20 changes): the rates are
  judged, `evidence_share 0.0500` and `revert_rate 0.0500` open,
  `demotion to level 2: triggered (revert_rate 0.0500 > 0.02; flake_rate not measured)`;
- `--min-sample 1`: the same output; `--min-sample 21`:
  `sample too small: changes 20 (needs >= 21)` and the rule not triggered;
- `--until 2026-11-08 --window 1` (0 changes): `evidence_changes 0` open, both rates
  `sample too small: changes 0 (needs >= 20)`;
- with a copy of `fixtures/metrics/github/snapshot.json` (since 11-01, fetched 11-05),
  `--until 2026-11-02 --window 2 --github github.json`: the snapshot line first,
  `flake rate < 2 %: sample too small: ci_runs 7 (needs >= 20)`, and the same without `--window`
  (the 30-day window starts before the snapshot: `flake_rate is empty`);
- after `chore: the ratchet reads ruff's SARIF (#21)` on 11-08, which deletes
  `eslint.config.ratchet.mjs` and makes the `ratchet` row read only `--sarif`,
  `--until 2026-11-08 --window 1`: `ratchet-baseline 1` with
  `runs ratchet check with --sarif`, level 1 still met;
- after `chore: the ratchet reads ESLint's report (#22)`, the same row reading only
  `--eslint-json` and still no config: `ratchet-baseline 0` naming the missing
  `eslint.config.ratchet.js, eslint.config.ratchet.mjs, eslint.config.ratchet.cjs`, level 1
  `2 of 3 criteria met`;
- with copies of `fixtures/metrics/github/required-delos.json` and `required-none.json`: the
  required-checks line of each (met naming `Delos`; open naming the missing half beside the workflow
  file), the snapshot's limit line, and `--format json` holding the same snapshot line, status,
  value and detail;
- on a branch from the first commit, where level 1 is reached, with the snapshot
  `required-delos.json`: a confirmation that is only in the
  working directory (`in force: none`, `proposed: level 1` with the policy key); the same merged
  (`in force: 1 (confirmed by alex on 2026-11-03)`), and without the snapshot (`in force: 0`, with
  the `unread:` line); level 2 confirmed with an override `level:3`
  until 11-06, on that day (`in force: 3`, naming who, until when and why) and on 11-07
  (`in force: 1`, level 2 `is not covered: level 1 is reached`); each with the same in the JSON;
- the refusals of `--until 2026-02-30`, `--format xml` and `--github missing.json`.

## Gotchas

- An override beats a triggered demotion for as long as it lasts: read `demotion.triggered` beside
  `inForce.level` where a demotion must stop something at once. `aletha factory merge` and `watch` do, through
  `levelNow` in `packages/cli/src/level/level.ts`: the numbers of the snapshot's last whole day, the policy's
  dates and the reverts of today.
- A `[met]` on a signal means the files are in the judged commit. Whether a harness runs the hook or the named check exists is not read, and whether GitHub requires the checks only
  from a `--github` snapshot; the lines under the
  levels say so for every run that read signals.
- A signal recognises only the form the product writes (`aletha init`, `aletha gate workflow`,
  `aletha verify drive --record`); the tests build that form with `initialGateConfig`, whose
  script rows come from `scripts: { names, run }` (#704).
  This repository reaches no level: its `ratchet` row runs the
  judge's script `tools/gate/checks/ratchet.mjs check` (no `ratchet check` in its run; Stage 0's
  runner, which the row ran before, is gone since #404), its stop hooks and workflow call Stage 0
  tools under `tools/`, and its feature maps have no run record
  (`verified-features 0`, `ratchet-baseline 0`, `stop-hooks 0`, `gate-workflows 0`).
- The signals are those of the commit `--ref` names, also with an earlier `--until`: `--until`
  moves the window of the metrics, not the tree.
- A fresh repository with every file reaches level 1 and stays there until its window holds 20
  changes: `sample too small` is `open`, not `not measured`, and is not an error.
- `--until` defaults to today in UTC, so the output changes with the clock: proofs pin `--until`
  and `--ref` to a full SHA.
- The default 30-day window usually starts before a fresh snapshot's `since`: the flake rate is
  then `is empty`, not zero. `aletha metrics summary --min-sample 20` with the same options says
  why a column is empty.
- A refusal says `metrics summary:`, not `level:`: the reader's lines are printed unchanged.
- Every value is counted in the window, `evidence_changes` included: "first PR with evidence
  merged" is open for a window without such a change, whatever came before it.
- No criterion and no demotion trigger reads the token columns of `metrics summary`
  (`tokens_per_change`, `token_changes`, `cost_per_change_usd`, #636): the level table's schema
  refuses each with `no level criterion reads token cost (#256)`.
- The break-rate columns (`rounds_changes`, `break_changes`, `break_rate`, `red_rounds_per_change`,
  #868) and the day-end `baseline_violations` (#885) are columns a criterion could read, but no
  criterion of the confirmed table does. `readSummary` returns them; `aletha level` is unchanged.
- `--window` changes the period every value is counted in, not the criterion's text: with
  `--window 5` the line still reads `revert rate ≤ 2 % over 30 days`. Only the first output line
  shows the window used; the level table's period is the default.
- The run record's hashes were taken over the files of the working directory, the signal's over
  the blobs of the commit: in a checkout that rewrites line ends (`core.autocrlf`) or runs a
  clean filter, `aletha verify lint` passes and `verified-features` is 0.
- The demotion rule can be triggered while no level is reached; it caps a reached level above 2.
- No fixture file may be named `eslint.config.*` (a protected name at any depth): the driver
  writes `eslint.config.ratchet.mjs` into the temp repo at run time.
- #1229 took the measured value of a criterion (`criterionReading`) and of a trigger
  (`triggerReading`) out of `levelText`, and exports `judgeLevels`, so that the overview of
  `cockpit page` shows the same words. The output of `aletha level` is unchanged.
