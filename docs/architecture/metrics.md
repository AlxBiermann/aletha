# Metrics

K-2 (#22). Every K-2 number is aggregated from one table: one row per merged change, read from
git alone by `aletha metrics changes [--ref <ref>] [--github <file>] [--format text|csv]` (core:
`packages/core/src/metrics.ts`, its text output `metrics-changes-text.ts`, pure; git reads:
`packages/cli/src/metrics/`). It works offline
and in any full clone. `aletha metrics summary` (below) aggregates it into daily rows;
`aletha metrics fetch` ([GitHub snapshot](metrics-github-snapshot.md)) writes the GitHub snapshot that `--github` reads (flake rate,
lead time and CI minutes: [Flake rate](metrics-flake-rate.md), [Lead time](metrics-lead-time.md), [CI minutes](metrics-ci-minutes.md)). The workflow `metrics` runs them once a day on `main` and keeps
the CSVs as artifacts ([Daily metrics run](metrics-daily-run.md)).

- **Merged change**: every first-parent commit of `--ref` (default `main`) except the root, in
  merge order. A squash merge and a merge commit are both one first-parent commit whose diff
  against its first parent is the whole PR; a rebase merge counts each rebased commit. `pr`: the
  number of a subject ending in `(#<n>)` or starting with `Merge pull request #<n> from`, else
  empty. `kind`: `revert` when `isRevertCommit` holds (subject `Revert "…"` or a body line
  `This reverts commit <sha>`), else `change`. `merged_at`: the committer date in UTC
  (`YYYY-MM-DDTHH:MM:SSZ`); GitHub sets it to the merge time.
- **Revert target**, first rule that resolves: a body line `This reverts commit <sha>` naming an
  earlier first-parent commit (full SHA or unique prefix); a body line `Reverts <owner>/<repo>#<n>`
  (GitHub's Revert button), the latest earlier change with `pr` `<n>`; a subject `Revert "<s>"`
  (with an optional ` (#<n>)`), the latest earlier commit whose subject is exactly `<s>`. A revert
  none of these resolves is an **unresolved revert**. `reverted_by`: the earliest revert that
  targets the commit and is not itself reverted, so a revert of the revert re-lands it.
- **Evidence**: the bundles `.aletha/evidence/<N>/evidence.json` the commit adds or modifies
  against its first parent. `yes` when at least one, read at that commit, passes
  `parseEvidenceBundle` with its folder listing and every run's `exitCode` equals its
  `expectExit`; `invalid` when bundles changed but none passes; `no` when none changed.
  `evidence_issues`: the passing `N`, ascending, space-separated. `media_evidence`: `yes` when a
  passing bundle has a run artifact of kind `screenshot` or `video`. History is read under every
  root of `EVIDENCE_ROOTS` (`core/src/evidence.ts`: the current root first, then former ones), each
  bundle validated against the root it sits under: one bundle per ticket per commit (the first root
  wins), and a bundle the commit only moved from another root (same entries, same record apart
  from the `transcript` paths) is not the commit's evidence.
- **Totals** (text output): changes, with evidence, with media evidence and reverted count `kind`
  `change` only; unresolved reverts count reverts.
- **Tokens** ([Usage](usage.md), #636): from the usage files (`usage.jsonl`, up to 16 MiB each)
  of the passing bundles the commit adds or modifies, read at the commit. Per file each session's
  last line counts (the file is only appended to); `tokens` is
  `input + output + cacheRead + cacheWrite` over every model of every session, `tokens_by_model`
  the same per model as `<model>=<tokens>` joined by `;` (models in the order the sessions first
  appear, each session's in the order of its last line), `cost_usd` the reported costs summed
  and rounded half up to four decimals, empty when one model of one session reported none. A
  change without a usage file, or whose only one is invalid or larger, has all three empty. The
  text adds `tokens=<n>` to a change line that has tokens, and after the totals a line
  `tokens: <k> of <n> changes, <sum> tokens, <cost> USD` (or why the cost or every token count is
  missing). A usage file holds every session of its ticket so far, so a later commit that
  modifies the same bundle (a second PR for the ticket, a re-land) counts those sessions again.
- **Advisory calls** (#1125): in the same usage files, the ticket on each call must match the
  containing folder, not the PR. The first `kind: change` that contributes a valid call owns its
  ID for this report, in first-parent order (ascending ticket order within a commit). The PR
  column stays empty when the subject has none. Neither timestamps nor models identify calls.
  An identical import, including one in a cumulative file or a re-land, adds nothing. A new ID
  counts even with identical usage. A wrong ticket, malformed line or conflicting reuse of an ID
  voids the whole importing file, not earlier charges; none of that file's new IDs is reserved.
  Reverts keep the session rule but do not claim calls. Files outside passing changed bundles,
  including local cache files, never participate.
  Each measured call adds reported input plus output to `tokens` and the actual model's bucket;
  new models follow the session models in first-call order. Two reported zeros count as zero.
  Unknown usage after dispatch adds no count: text flags the known sum as incomplete, or says
  not measured when nothing is known (empty token cells). No advisory call supplies a price,
  including a local call, so any newly attributed call leaves `cost_usd` empty and prevents a
  USD total. A replay alone does not affect a later change's cost. With only replays, text
  reports that the calls were already counted; the token and cost cells stay empty.
- **Rounds** ([Break rate](break-rate.md), #864): from the rounds files (`rounds.jsonl`, up to
  16 MiB each) of the passing bundles the commit adds or modifies, read at the commit, summed
  over every line of every file. `stop_red_rounds`: the stop lines with verdict `red` or
  `handoff`; `test_red_runs`: the lines of either source (stop or pre-push) whose `red` holds the
  check id `test`, the id `aletha init` gives the test suite (the stop hook of this repo skips it,
  so these come from `gate run --record pre-push`); `handoff`: the stop lines with verdict
  `handoff`. A change without a rounds file, or whose only one is invalid (`parseRoundsFile`
  refuses it: one bad line voids the whole file), empty or larger, has all three empty, never
  zero; a file holding only green stops gives zeros. The text adds `red_rounds=<n> test_red=<n>`
  to a change line that has rounds, and after the tokens line
  `rounds: <k> of <n> changes, <r> red stop rounds, <t> red test runs, <h> hand-overs` (`kind`
  `change` only), or `not measured: rounds (no change has a valid rounds file in a passing bundle)`.
  A rounds file holds every round of its ticket so far, so a later commit that modifies the same
  bundle counts those rounds again, as for session tokens.

CSV contract (RFC 4180: comma separator, LF line ends, a field quoted only when it holds a comma, a
quote or a line break; header first, rows in merge order). Columns are never renamed, reordered
or removed, only appended; an empty cell means "not measured", never zero:

    merged_at,commit,pr,kind,evidence,evidence_issues,media_evidence,reverted_by,started_at,opened_at,lead_time_hours,ci_runs,ci_flaky_runs,ci_minutes,tokens,tokens_by_model,cost_usd,stop_red_rounds,test_red_runs,handoff

Git cannot fill `started_at`, `opened_at`, `lead_time_hours`, `ci_runs`, `ci_flaky_runs` and
`ci_minutes`: they need the GitHub API (a squash merge leaves no branch commits on `main`; CI runs
exist only there). They stay empty, and the text output ends with a `not measured:` line saying
so. With `--github <file>` a snapshot fills `ci_runs` and
`ci_flaky_runs` ([Flake rate](metrics-flake-rate.md)), `started_at`, `opened_at`, `lead_time_hours` ([Lead time](metrics-lead-time.md))
and `ci_minutes` ([CI minutes](metrics-ci-minutes.md)); the text then ends with the lead-time and
CI-minutes totals. Without it the output is as without a snapshot.

Safety and determinism: the command runs only reading git commands (`rev-parse`, `config`, one
`log`, then per changed bundle one `ls-tree` and one `cat-file blob`, and for a passing bundle
one more `cat-file blob` for each of its usage and rounds files) with the pager, replace
objects, signature display, external diff, textconv, fsmonitor and lazy fetch
(`GIT_NO_LAZY_FETCH=1`) off, so it stays offline and no config of the repository it reads can
start a program. Dates are UTC, independent of locale and time zone. A shallow clone is refused
(its history is cut off, so every count would be wrong), and so is a partial clone (reading a
bundle would fetch missing objects from its remote), an unknown ref and a directory outside a git
repository.

## Daily summary

`aletha metrics summary [--ref <ref>] [--until <YYYY-MM-DD>] [--window <days>] [--days <n>] [--min-sample <n>] [--github <file>] [--format text|csv|json] [--schema <n>]`
(core: `packages/core/src/metrics-summary.ts`, pure; reader: `readSummary` from
`packages/cli/src/metrics/index.ts`, the one function the command and `aletha level` (K-1, #23)
call, so both see the same numbers). Defaults: ref `main`, until today in UTC, window 30, days 1,
min-sample 1, format text.

- **Rows**: one per UTC day from `until − days + 1` to `until`, oldest first; every day has its
  row, also one without merges. The row for day `D` covers the merged changes whose `merged_at`
  lies from `D − window + 1` 00:00:00Z to `D` 23:59:59Z, both included; a change merged after
  `D` never counts for `D`.
- **Counts**: `changes` (`kind` `change`) in the window; `reverted`, those of them that stand
  reverted at the end of `D`: a revert of it merged on or before `D` that is not itself reverted
  by then (so a revert after `D` does not count for `D`, and a re-land after `D` does not undo
  it; `reverted_by` of the change table shows only the final state); `reverts_unresolved`,
  unresolved reverts merged in the window; `evidence_changes` and `media_evidence_changes`,
  changes with evidence `yes` and media evidence `yes`.
- **Rates**: `revert_rate`, `evidence_share`, `media_evidence_share` are the count over
  `changes`, rounded half up to four decimals from the exact fraction (computed in whole numbers).
  A rate whose denominator is below `--min-sample` is empty, never `0`; with the default 1 that
  is a window without changes. Later rates (`flake_rate`) apply the same minimum to their own
  denominator, and the lead-time percentiles to `lead_time_n`.
- **Options**: checked before git is read, each refusal naming the option: `--until` a real date
  from 1970-01-01 on; `--window` and `--days` whole numbers from 1 to 3660; `--min-sample` a whole
  number from 1 to 9007199254740991 (`Number.MAX_SAFE_INTEGER`); `--format` one of the three;
  `--schema` a schema below, written without a leading zero, with `--format json` only:
  `--schema 7: supported 1, 2, 3, 4, 5, 6; omit --schema for the latest (6)` and
  `--schema applies to --format json only`. Then the refusals of `metrics changes`.
- **Formats**, all rendered from the same computed rows: `csv` under the contract header below
  (rules as above; rates with exactly four decimals); `json`
  `{"schema": <n>, "ref": "<full sha>", "min_sample": <n>, "rows": [...]}` with two-space indent,
  each row keyed by the columns of its schema (below) in CSV order, numbers as numbers, `null` for
  an empty cell; `text`, a block per day with each rate and its fraction, the reason of an empty
  rate, and one `not measured:` line per empty group.
- **JSON schemas** (`SUMMARY_SCHEMAS`): each schema's rows hold the leading CSV columns up to the
  one named here, with the same values in every schema. Schema 1: `date` through
  `tokens_per_change` (19 columns). Schema 2: through `cost_per_change_usd`, adding
  `token_changes` and `cost_per_change_usd` (21, #645). Schema 3: through
  `red_rounds_per_change`, adding `rounds_changes`, `break_changes`, `break_rate` and
  `red_rounds_per_change` (25, #868). Schema 4: through `baseline_violations`, adding that
  column (26, #885). Schema 5: through `trust_rate`, adding the three trust columns (29, #1211).
  Schema 6: through `enforce_days_p50`, adding the two correction columns (31, #1212). Without `--schema` the JSON is the latest schema; a strict reader
  (Delos, #650) pins the one it knows with `--schema <n>`, as the daily run pins `--schema 6`.
  Each addition to the CSV contract gets a new schema number in `SUMMARY_SCHEMAS`; a test in
  `metrics-summary.test.ts` fails until it has one. The CSV header has no schema.

CSV contract of the summary; columns are never renamed, reordered or removed, only appended:

    date,window_days,changes,reverted,reverts_unresolved,revert_rate,evidence_changes,evidence_share,media_evidence_changes,media_evidence_share,ci_runs,ci_flaky_runs,flake_rate,lead_time_n,lead_time_p50_hours,lead_time_p90_hours,ci_minutes,ci_minutes_per_change,tokens_per_change,token_changes,cost_per_change_usd,rounds_changes,break_changes,break_rate,red_rounds_per_change,baseline_violations,trust_changes,trust_sample,trust_rate,classes_enforced,enforce_days_p50

The groups from `ci_runs` to `ci_minutes_per_change` are empty until a GitHub snapshot fills
them: flake rate (`ci_runs`, `ci_flaky_runs`, `flake_rate`; [Flake rate](metrics-flake-rate.md)),
lead time (`lead_time_n`, `lead_time_p50_hours`, `lead_time_p90_hours`;
[Lead time](metrics-lead-time.md)) and CI minutes (`ci_minutes`, `ci_minutes_per_change`;
[CI minutes](metrics-ci-minutes.md)), each filled with `--github`. The token columns come from
git (#636): `token_changes`, the window's changes with tokens; `tokens_per_change`, their token
sum over their number, rounded to a whole number; `cost_per_change_usd`, their cost over their
number with four decimals, empty when one of them has no cost. Both per-change columns are empty
below `--min-sample` changes with tokens; the text reads
`tokens per change <n>, cost per change <c> USD (<k> of <n> changes)`, the reason when empty, or
`not measured: tokens (no change in the window has a valid usage file in a passing bundle)`.
Advisory IDs are attributed **before** selecting windows, even when the first import predates all
requested days. A change with only unknown calls is not in `token_changes`; a known count, even
zero, qualifies once. Text flags incomplete windows, including below the minimum sample. Any
newly attributed call in the window, even one with unknown usage alongside priced changes, makes
`cost_per_change_usd` unavailable (empty CSV, JSON `null`). No columns or schema numbers change.
The break-rate columns come from git too ([Break rate](break-rate.md), #868), from the rounds
of the window's changes (`kind` `change`, "Rounds" above): `rounds_changes`, the changes whose
`stop_red_rounds` cell is filled; `break_changes`, those of them with `test_red_runs` ≥ 1, the
numerator next to its rate as `reverted` and `ci_flaky_runs` are; `break_rate`,
`break_changes` over `rounds_changes`, four decimals half up from the exact fraction;
`red_rounds_per_change`, their `stop_red_rounds` sum over `rounds_changes`, two decimals half up,
also computed in whole numbers. All four are empty (never `0`) when no change has rounds data,
and both rates below `--min-sample` changes with it. A red `test` run can be a flake, so
`break_rate` is read next to `flake_rate`, never alone: the text prints it right after the
flake-rate line, as
`break rate <r> (<k> of <n> changes with a red test run), red stop rounds per change <x>`, the
reason when empty (`break rate -, red stop rounds per change - (<n> of <changes> changes with
rounds data: below the minimum sample of <m> changes)`), or
`not measured: break rate (no change in the window has a valid rounds file in a passing bundle)`.

`baseline_violations` sums all counts across files and rules in `.aletha/baseline.json` (baseline
schema 1 or 2) at the last first-parent commit of `--ref` with a committer date through `D`
23:59:59Z. It carries forward on quiet days, independent of `--window` and `--min-sample`.
An empty `counts` gives `0`. No such commit, a missing or removed file, a file over 16 MiB or
an invalid baseline gives an empty cell, not the last readable value. After the tokens line,
text prints `baseline violations <n>` or
`not measured: baseline violations (no readable .aletha/baseline.json at the last change on or before <D>)`.

The trust columns ([Trust quota](#trust-quota), #1211) need a `--github` snapshot with reviews, the
correction columns ([Days to a check](#days-to-a-check), #1212) come from git.

A ticket that fills a group
sets its columns in `summaryRows`, its decimals in `SUMMARY_DECIMALS`, and its text line in place
of the `not measured:` line (`SNAPSHOT_LINES` in `metrics-summary-text.ts` for a group a snapshot
fills).

### Trust quota

The PRD's North Star: the share of merged pull requests that went through without a review of their
diff and were not reverted within 14 days (`packages/core/src/metrics-trust.ts`, pure). It is not
the revert rate turned round: a change a person read in full is no trust, however well it holds.

- **Sample** (`trust_sample`): the window's changes (`kind` `change`) that are at least 14 days old
  on the row's day and have a pull request in the snapshot (matched as for the lead time). A younger
  change can still be reverted in time, so it is in neither number; nor is a direct push. A 30-day
  window therefore judges its first 16 days.
- **Numerator** (`trust_changes`): those of them
  - without an approval of kind `diff` by a person before the merge. An approval is of kind
    `evidence` when its first line is `<!-- aletha:evidence-review -->` (`EVIDENCE_REVIEW_MARKER`):
    the reviewer says they looked at the proofs and not the diff. Every other approval is `diff`. A
    bot's approval says nothing about a person and is not kept;
  - not merged by a person without any approval: that is a review nobody recorded, not trust. A
    merge by a bot without one counts, since that is auto-merge. A deleted account counts as a person;
  - without a standing revert merged up to and including day 14 after the merge day. A revert on day
    15 does not count here (it does in `revert_rate`), and a revert that was itself reverted by the
    row's day does not either.
- **Rate** (`trust_rate`): the numerator over the sample, four decimals, empty below `--min-sample`
  pull requests. The three cells are empty, never `0`, without a snapshot, for a window it does not
  cover and for one written before reviews were fetched.
- **Limits**: the marker is the reviewer's word, not a proof, and a comment without an approval is
  not seen. An approval of kind `diff` counts whoever gave it and on whichever head, also when the
  snapshot says that the reviewer may not write or that the head is older (#1259): the quota asks
  whether a person read the diff, not whether the approval was good enough to merge, and a count
  that is too high here only makes the quota lower. No level criterion reads the columns.

### Days to a check

The PRD's goal "corrections become structure" measures the median time from the second equal
correction to the check in CI, at most 7 days (`packages/core/src/metrics-corrections.ts`, pure).
It is read from the first-parent history of `.aletha/corrections.jsonl`, offline.

- **Start**: the `date` of the class's second distinct occurrence (`occurrenceOf`: several entries
  about one issue or pull request are one), entries taken by date.
- **End**: the committer date of the first first-parent commit in which an entry of the class names
  a check, a `gate:`, `ci:` or `hook:` word in its `rule` (`namesEnforcer`, as `aletha level` reads
  it). A check that was there before the second occurrence gives 0 days.
- **Columns**: `classes_enforced`, the classes whose check landed in the window, and
  `enforce_days_p50`, the nearest-rank median of their days, one decimal. Both are empty without
  such a class. `--min-sample` does not apply: a window holds few classes, and the count stands
  beside the median.
- **Not measured**: a class with one occurrence, the reserved classes, and a day whose last version of
  the queue is missing, above 16 MiB or invalid (as for `baseline_violations`).
- **Not hidden**: the text names the classes without a check whose second occurrence is more than 7
  days ago, those without any rule as waiting and those with a rule that is prose apart, so the
  median cannot look good by leaving work undone.

## Post-merge sample order (K-3)

`orderPostMergeSample({ draw, size, bundles, audits })` (core:
`packages/core/src/post-merge-sample.ts`, pure, #1112) is K-3's ordering of the post-merge review
sample: not a queue, a sampling policy, a UI or a command. The caller keeps its eligibility rule
and its uniform draw; the operation returns `{ sample, order }`, where `order` is every change of
`draw` once and `sample` its first `size` (a non-negative integer, else a `RangeError`). Nothing
is excluded, approved, merged or reverted, and no review requirement, gate or protection changes.
[`aletha cockpit sample`](cockpit-pages.md#post-merge-sample) is the caller that draws.

- **Inputs**: `draw`, merged changes as `metrics changes` identifies them (`commit`, `pr`,
  `evidence_issues` of a `ChangeRow`), in draw order. `audits`, reports exactly as
  `auditEvidence` (#1110) returns them: `issue`, `digest` and the unrounded per-proof
  `results`; their `commit` and `calls` are not read. `bundles`, one per passing bundle of a
  drawn change as read at its merged commit: `{ commit, issue, digest, proofs }`, the `digest` and
  proof ids `prepareEvidenceAudit` gives with `HEAD` at that commit, which sends nothing. No
  input is changed; nothing is read, fetched or asked again.
- **Binding**: a score counts for a change only through a bundle of its `evidence_issues` whose
  merged bytes are the audited bytes: same issue, same #1109 digest (record and transcripts,
  path, size and content), a proof id of that record. A PR number, issue, change key or the
  commit an audit read is not enough; a squash that keeps the bytes keeps the scores, a changed
  transcript loses them. A bundle named twice with other bytes or proofs, and a proof scored
  twice with different values, count as none.
- **Support**: the lowest probability over every proof of every bound bundle of the change,
  compared unrounded, never a mean, band, display value or proof count. A skipped proof, a
  malformed audit, result or bundle (also one that is no object or lacks its array) and a
  probability that is not a finite number from 0 to 1 count as none, so they neither raise nor
  lower a change and do not hide another proof's low score.
- **Order**: the scored changes take the slots the scored changes held, by increasing support,
  equal supports in draw order; an unscored change keeps its slot. The sample is taken after
  ordering, so a weak change moves ahead of every scored change with higher support, and into the
  sample when one of them held a slot of the prefix; a prefix of unscored changes stays as drawn.
- **Fallback**: without one usable score (no audit, every proof skipped, the audit switched off
  or nothing bound) `order` is the draw itself and `sample` its prefix.

`packages/core/src/post-merge-sample.test.ts` pins the cases on `changeRows` data;
`packages/cli/src/evidence/post-merge-sample.test.ts` feeds the audit of a scratch history,
replayed in memory, through squash merges and `aletha metrics changes` into the order.
