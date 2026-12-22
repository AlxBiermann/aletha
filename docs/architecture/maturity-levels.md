# Maturity levels

Confirmed by the owner on 2026-11-25 (#23): the levels 0 to 4 and their thresholds as this table
writes them. Derived from the PRD text; the PRD's level graphic is not in this repo.

| Level | Name     | Criteria                                                                          | Unlocks                                         |
| ----- | -------- | --------------------------------------------------------------------------------- | ----------------------------------------------- |
| 0     | Verified | the verify skill ran end to end; first PR with evidence merged                    | –                                               |
| 1     | Guarded  | presets in baseline mode; stop gate and required checks active                    | –                                               |
| 2     | Proven   | evidence share ≥ 90 %; ≥ 1 correction class enforced as a check; flake rate < 2 % | –                                               |
| 3     | Parallel | revert rate ≤ 2 % over 30 days                                                    | auto-merge on a path allowlist, parallel agents |
| 4     | Factory  | –                                                                                 | signal automations, release fuzzing             |

## The table as data

The table is one object literal in `packages/core/src/level-table.ts`, checked by its own schema
(`parseLevelTable`) and returned by `levelTable()`. `evaluateLevels` in
`packages/core/src/level.ts` judges one row of `aletha metrics summary` and the repository
signals of one tree against it and `levelText` renders the result; both are pure. A different
threshold is a change of one number in that data. No check compares the data with the table
above: whoever changes one changes the other by hand.

A criterion's `measure` is one of three: `{ reads, op, threshold }`, one column of
[`metrics summary`](metrics.md), compared as the row holds it (rates are fractions rounded to
four decimals); `{ signal, op, threshold }`, one of the five [level signals](level-signals.md),
a number read from the files of the judged commit; or `null`, no measurement. The built-in
table has no `null`:

| Level | Criterion `id`              | Text                                     | Measured by                                                             |
| ----- | --------------------------- | ---------------------------------------- | ----------------------------------------------------------------------- |
| 0     | `verify-skill-ran`          | the verify skill ran end to end          | signal [`verified-features`](level-signals.md#verified-features) `>= 1` |
| 0     | `evidence-merged`           | first PR with evidence merged            | `evidence_changes >= 1`                                                 |
| 1     | `presets-baseline`          | presets in baseline mode                 | signal [`ratchet-baseline`](level-signals.md#ratchet-baseline) `>= 1`   |
| 1     | `stop-gate`                 | stop gate active                         | signal [`stop-hooks`](level-signals.md#stop-hooks) `>= 1`               |
| 1     | `required-checks`           | required checks active                   | signal [`gate-workflows`](level-signals.md#gate-workflows) `>= 1`       |
| 2     | `evidence-share`            | evidence share ≥ 90 %                    | `evidence_share >= 0.9`, sample `changes`                               |
| 2     | `correction-class-enforced` | ≥ 1 correction class enforced as a check | signal [`enforced-classes`](level-signals.md#enforced-classes) `>= 1`   |
| 2     | `flake-rate`                | flake rate < 2 %                         | `flake_rate < 0.02`, sample `ci_runs`                                   |
| 3     | `revert-rate`               | revert rate ≤ 2 % over 30 days           | `revert_rate <= 0.02`, sample `changes`                                 |

- **Period:** `windowDays` is 30, the period the table states. Every value, `evidence_changes`
  included, is counted in that window.
- **Signals:** a signal criterion is `met` or `open` by the signal's `value` and carries the
  signal's `detail`, the one line that names what was found or the first thing that is missing.
  On a signal, `met` means "the files are in the judged tree", never "the setting is on", but for
  `gate-workflows` with a GitHub snapshot, which says which checks are required (#648):
  [level-signals.md](level-signals.md) says per signal what it does not show (a ruleset that
  requires the checks, a harness that loads the hook, a check that exists). When no tree was read
  (`evaluateLevels` with `signals` `null`) every signal criterion is `not measured`. The schema
  refuses a `signal` that is none of `REPO_SIGNALS` and a `measure` with both `reads` and
  `signal`; a demotion trigger reads a column only.
- **Minimum sample:** `minSample` is 20 (the owner's decision of 2026-11-25, #23), a field of the
  table beside `windowDays`; the schema refuses a table without it and a value that is no whole
  number ≥ 1. A column that is a rate has a sample, the column that counts what it is a rate of
  (`RATE_SAMPLES` in `level-table.ts`): `changes` for `revert_rate`, `evidence_share`,
  `media_evidence_share` and `ci_minutes_per_change`; `ci_runs` for `flake_rate`; `lead_time_n`
  for `lead_time_p50_hours` and `lead_time_p90_hours`. A criterion whose sample is below
  `minSample` is `open` with the reason `sample too small`, whatever its rate is and also when
  the rate is empty: a revert rate of 0 % over three changes meets nothing. A demotion trigger
  whose sample is below `minSample` does not hold. The counts themselves (`changes`,
  `evidence_changes`, …) have no sample: one change with evidence meets `evidence_changes >= 1`.
- **Not measured:** a column criterion whose column is empty in the row although its sample is
  large enough, or whose sample column is empty (`ci_runs` without a snapshot that covers the
  window), is `not measured` and never met; so is a criterion with `measure: null` in a table
  that has one.
- **Reached level:** the highest level that is met together with every level below it. A level is
  met when all its criteria are met. What this repository reaches is under
  [`aletha level`](#aletha-level).
- **Level 4** has no criteria. A level without criteria is never met, so level 4 is not reached,
  also not when level 3 is.
- **Token cost:** no criterion and no demotion trigger reads `tokens_per_change` or
  `cost_per_change_usd`; the schema refuses them. `metrics summary` fills them from usage files
  (#636), but a level does not judge cost (#256).

## `aletha level`

`aletha level [--ref <ref>] [--until <YYYY-MM-DD>] [--window <days>] [--min-sample <n>] [--github <file>] [--format text|json]`
prints the table judged for one day: per level one line and one line per criterion with its
status (`met`, `open`, `not measured`) and the measured value, then the reached level, the
[level in force](#level-in-force) and the demotion rule, then one line per signal that says what the signal does not show. Defaults: ref
`main`, until today in UTC, window `windowDays` (30), min-sample `minSample` (20).

- **Reader of the row:** `packages/cli/src/level/level.ts` calls `readSummary`, the reader of
  [`metrics summary`](metrics.md), for the one row of `--until`. It parses no output of another
  command, so `level` and `metrics summary --min-sample 20` print the same values for the same
  options. With `--github` a snapshot of `aletha metrics fetch` fills the flake rate and decides
  "required checks active" by the checks the default branch requires, and the output starts with
  the snapshot's line.
- **Reader of the tree:** the signals are read from the tree of the commit `--ref` resolves to
  (the `sha` `readSummary` returns), never from the working directory: a file that is edited,
  deleted or added but not committed changes nothing, and an older commit is judged by the files
  it had. Two readers in `packages/cli/src/metrics/git.ts`, behind the git options that keep a
  judged repository from starting a program: `readTreeFiles` lists the regular files
  (`git ls-tree -r -z -l`; a symlink and a submodule entry are not listed, so nothing is followed
  out of the tree) and `readTreeTexts` reads the blobs of the paths `signalPaths` picks from that
  listing (`git cat-file blob`, no textconv, no filter). A path never comes from a file's content.
  A blob above 1 MiB is not read, and no more than 2000 blobs and 32 MiB in all, in the order of
  the listing: the signal of a file left out is 0 and says `its text was not read`. The hash
  handed to `repoSignals` is the sha256 of the blob's text as UTF-8, which for a valid UTF-8 file
  is the hash of the blob's bytes. `aletha verify drive --record` stored the hash of the bytes in
  the working directory: the two agree while the checkout holds the bytes git stored. In a
  checkout that rewrites files (`core.autocrlf`, an `eol=crlf` attribute, a clean filter)
  `aletha verify lint` passes on the working directory and `verified-features` is 0 on the
  commit. `--until` moves the window of the row, not the tree: the signals are always those of
  the commit `--ref` names.
- **`--min-sample`:** the row is computed with the given value, as `metrics summary` computes it,
  and the levels are judged with the larger of it and the table's `minSample`. So
  `--min-sample 50` raises the rule (`sample too small: changes 30 (needs >= 50)`), and
  `--min-sample 1` does not lower it: the row then holds a rate over three changes, and the
  criterion still reads `sample too small: changes 3 (needs >= 20)`.
- **Text:** `[met] stop gate active: stop-hooks 1 (needs >= 1): <detail>` for a signal,
  `[open] evidence share ≥ 90 %: sample too small: changes 3 (needs >= 20)` for a rate without a
  sample, `revert_rate sample too small` for such a trigger in the demotion line. Under the
  demotion line (and the `empty columns:` line when a column criterion is `not measured`) comes
  `repository signals are files at the judged commit; not shown:` and per signal the table reads
  one line with its text of `SIGNAL_LIMITS`, so that a `[met]` on a signal is read as "the files
  are there".
- **JSON** (#649): `--format json` prints the evaluation the text is rendered from, one document
  with `schema: 2`, two-space indent and a final newline: `date`, `windowDays`, `windowStart`,
  `changes`, `githubSnapshot` (the snapshot's line, or null), `levels` (each criterion with
  `measure`, `status`, `value`, `smallSample`, `detail`), `reached`, `capped`, `inForce` (`level`, `why`, `confirmed`, `override`,
  `proposed`, `requiredChecksUnread`; since schema 2, #1209), `demotion` and `signalLimits` (only
  signals that were read). Values are the row's, so text and JSON cannot disagree. `levelJsonSchema` in `packages/core/src/level-json.ts` describes it: strict, so a new
  or changed key gets a new `schema` number. `fixtures/level/json/` holds conformance cases to copy:
  valid documents (`open`, `guarded`, `capped`, `small-sample`, `not-measured`) and `invalid-*`
  ones a reader must refuse. Wording inside `text` and `detail` may change; read the ids, statuses
  and numbers. Exit codes and stderr are those of the text.
- **Offline and read-only:** git objects, and the `--github` file. It runs nothing from the
  repository.
- **Exit codes:** 0 whenever the levels were printed, whatever they say: the command displays and
  decides nothing. 1 when the reader refuses (an invalid `--until`, `--window` or
  `--min-sample`; a missing, invalid or foreign snapshot; outside a repository; a shallow or
  partial clone; an unknown ref): its lines go to stderr unchanged, starting with
  `metrics summary:` and naming the shared option, with nothing on stdout.
- **This repository reaches no level.** At `f35f907` with `--until 2026-11-25` (165 changes, 164
  with evidence) the command prints `reached: none (level 0 is open)`: `verified-features 0`
  (the feature maps of `verify-aletha` say `verified`, none has a run record),
  `ratchet-baseline 0`, `stop-hooks 0` and `gate-workflows 0` (the ratchet row, the stop hooks
  and the workflow run the Stage 0 tools under `tools/`, not the product's commands),
  `enforced-classes 5`, `evidence_share 0.9939` and `revert_rate 0.0000` both met, the flake rate
  not measured without a snapshot. Level 3's one criterion is met and level 2 lacks only the
  flake rate, but levels 0 and 1 are open, so nothing is reached. That is the measured result,
  and no signal is loosened to change it: it changes when this repository's features are driven
  with `--record` and its gate, hooks and workflow use the product's own forms
  ([self-hosting.md](self-hosting.md)). The [daily run](metrics-daily-run.md) shows the judgement of
  each day, with a GitHub snapshot, so there `required checks active` is judged by the checks `main`
  requires.
- **A repository that has the files** reaches level 1 as soon as one change with evidence is in
  the window, and is then held at level 2 by the sample: with fewer than 20 changes in the
  window `evidence share ≥ 90 %` reads `sample too small`, and without a snapshot of at least 20
  CI attempts the flake rate is open or not measured. The command's tests build such a
  repository from the output of the `init` planners (`initialGateConfig`, `ratchetEslintConfig`,
  `planStopHook`, `renderGateWorkflow`), a run record and a queue with one enforced class, and
  the `level` driver commits one into a temp repository.

## Level in force

The numbers reach a level; the tech lead confirms it (#1209). The confirmation is the optional key
`level` of `.aletha/policy.json`, a protected path, so a human merges it:

    "level": { "confirmed": 2, "confirmedBy": "<login>", "confirmedAt": "2026-12-22" }

`effectiveLevel({ evaluation, policy, on })` in `packages/core/src/level-effective.ts` is pure and
the one place that answers "which level is in force on the day `on`":

- **The lower of confirmed and reached.** The reached level is already capped by a triggered
  demotion. Nothing confirmed: none is in force, whatever is reached. A confirmation counts from
  `confirmedAt` on. A confirmed level above the reached one is named as not covered.
- **Unread required checks do not count.** Without a snapshot, with one that lacks them (a rate limit
  can leave one) or when GitHub hid a source from the token, the workflow files decide the reached
  level (#648), but a file does not show that GitHub requires the check. The level in force
  therefore leaves the criterion out, so at most level 0 is in force until the checks are read.
  `why` says so, `requiredChecksUnread` holds the reason and the text prints it as `unread: …`. An
  override still raises the level: an admin granted it.
- **Override.** An entry of `overrides` with the rule `level:<n>` raises the level to `<n>` from
  `grantedAt` to `until`, both days included; of several the highest counts, and one that would lower
  the level does nothing. It holds during a triggered demotion too: an admin granted it, for at most
  14 days. An automation that must stop on a demotion (auto-merge) therefore reads
  `demotion.triggered` beside the level. Both policy readers refuse a rule that starts with `level:`
  and names no level from 0 to 4.
- **`on` is a parameter**, for `aletha level` the day of `--until`, so an older day can be asked again.
  The answer also depends on `--window`, `--min-sample`, the `--github` snapshot and the commit
  `--ref` names, which may be an unmerged branch with a policy of its own. An automation must ask
  with the default branch, the default window and sample, and a current snapshot. The policy is the one in the tree of the judged commit, never the working
  directory's. One that is no JSON or breaks the schema puts no level in force and the line says why.
- **What it returns** (`EffectiveLevel`): `level` (null: none), `why` (one line), `confirmed`,
  `override` (the one that raised it), `proposed` (the level that counts when it is above the confirmed
  one; null while the demotion rule is triggered), `requiredChecksUnread` (why, or null). `aletha level` prints it under `reached:` as `in force: <n> (<why>)` and
  `proposed: level <n>` with the lines to add; `--format json` holds it as `inForce`. The command
  still decides nothing and exits 0.

## The overview page

`aletha cockpit page --out <file> [--github <file>] [--on <date>] [--ref <ref>]` writes the levels and
the numbers as one HTML file (K-1, K-2). `renderCockpitOverview` in
`packages/core/src/cockpit-overview.ts` renders what `judgeLevels` and `readSummary` return, with the
words of `criterionReading` and the decimals of `metrics summary`, so page and commands cannot
disagree. It uses the table's window and smallest sample. Per number it shows the last value and a
line over 30 days with a table of the same values; the volume of pull requests stands apart as
context and no goal. How the pages are made safe and accessible:
[Cockpit pages](cockpit-pages.md#pages).

## Promotion, demotion, override

- **Promotion:** Aletha proposes it once all criteria hold over the stated period; the tech lead
  confirms, in the policy ([level in force](#level-in-force)).
- **Demotion:** back to level 2 when the revert rate over 30 days exceeds the threshold or the flake
  rate rises above 2 %. Auto-merge switches off immediately. In the data this is `demotion`:
  `to: 2` and the triggers `revert_rate > 0.02` and `flake_rate > 0.02`; one trigger that holds is
  enough, a trigger whose column is empty or whose sample is below `minSample` does not hold (one
  revert among three changes demotes nobody), and a triggered rule caps the reached level at 2. A
  flake rate of exactly 2 % leaves the criterion `flake rate < 2 %` open without triggering the
  rule. `aletha factory watch` (K-4) acts on it: it disarms every armed pull request and opens one issue
  with the cause. While that issue is open nothing merges by itself, also when the numbers are good
  again: closing it is a person's decision ([factory.md](factory.md), "The watch"). `aletha factory
merge` reads the same rule before every merge, and there a demotion beats every override.
- **Override:** admins only, recorded in the audit log, expires after 14 days. This repo records an
  override as an entry of `overrides` in `.aletha/policy.json`: `rule` (what it overrides),
  `grantedBy`, `grantedAt`, `until`, `reason` and `see` (where the procedure that replaces the rule
  is written). The rule `level:<n>` puts a maturity level in force ([level in force](#level-in-force)). Both policy readers (`parsePolicy` in `core/src/policy.ts` and Stage 0's
  `tools/lib/policy.mjs`, pinned together by `fixtures/policy/cases/`) refuse an entry without
  `until`, one that ends on or before `grantedAt`, and one that ends more than 14 days after it. No
  check fails once `until` has passed: a verdict that depends on the date would turn the same
  commit red with the calendar; a ticket removes the entry. `autoMerge.override` predates the list,
  stands in for level 3 and does not expire ([This repo vs. the product](this-repo.md)).
- **Scope:** the level applies per repo. Protected paths stay with humans at every level.
