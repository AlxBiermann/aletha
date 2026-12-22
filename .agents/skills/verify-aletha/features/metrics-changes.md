---
covers:
  - "packages/core/src/metrics.ts"
  - "packages/core/src/metrics-changes-text.ts"
  - "packages/core/src/metrics.test.ts"
  - "packages/core/src/metrics-tokens*"
  - "packages/core/src/metrics-rounds*"
  - "packages/core/src/metrics-ci*"
  - "packages/core/src/metrics-lead-time*"
  - "packages/cli/src/metrics/changes*"
  - "packages/cli/src/testing/metrics-history.ts"
  - "packages/cli/src/metrics/snapshot.ts"
  - "packages/cli/src/metrics/git.ts"
  - "packages/cli/src/metrics/index.ts"
  - "fixtures/metrics/history/**"
  - "fixtures/metrics/github/**"
  - "fixtures/metrics/usage/**"
  - "fixtures/metrics/rounds/**"
last_verified: 2026-12-22
status: verified
---

# metrics changes

## Sub-features

- `aletha metrics changes [--ref <ref>] [--github <file>] [--format text|csv]` reads the first-parent history of
  `--ref` (default `main`) from git alone, offline. Every first-parent commit but the root is a
  merged change, oldest first in merge order. A squash merge and a merge commit are both one
  first-parent commit whose diff against its first parent is the whole PR.
- `pr` comes from a subject ending in `(#<n>)` or starting with `Merge pull request #<n> from`;
  `kind` is `revert` for a subject starting `Revert "` or a body line `This reverts commit <sha>`.
  `merged_at` is the committer date in UTC, `YYYY-MM-DDTHH:MM:SSZ`.
- A revert's target is the first rule that resolves: a body line `This reverts commit <sha>`
  naming an earlier first-parent commit by full SHA or unique prefix; a body line
  `Reverts <owner>/<repo>#<n>` naming the latest earlier change with that PR; a subject
  `Revert "<s>"` matched to the latest earlier commit with exactly that subject. None: an
  unresolved revert. `reverted_by` is the earliest revert of a commit that is not itself
  reverted, so a revert of the revert re-lands the change.
- `evidence` is `yes` when a `.aletha/evidence/<N>/evidence.json` the commit added or modified
  passes the product's bundle parser with its folder listing at that commit and every run exited
  as expected; `invalid` when bundles changed but none passes; `no` when none changed.
  `evidence_issues` lists the passing `N`; `media_evidence` is `yes` for a passing bundle with a
  `screenshot` or `video` artifact. A bundle counts under every root of `EVIDENCE_ROOTS`
  (`packages/core/src/evidence.ts`, the current root first), validated against its own root; one
  per ticket per commit, the first root winning.
- `tokens` (#636): from the usage files (`usage.jsonl`) of the passing bundles the commit added
  or modified, read at the commit; per file each session's last line counts. `tokens` is
  `input + output + cacheRead + cacheWrite` over every model of every session,
  `tokens_by_model` the same per model (`<model>=<tokens>` joined by `;`, models in the order the
  sessions first appear, each session's in the order of its last line), `cost_usd` the reported
  costs summed and rounded half up to four decimals, empty when one model of one session has
  none. No usage file, or an invalid or larger (over 16 MiB) one only: all three empty. A later
  commit that modifies the same bundle counts the file's sessions again.
- Advisory calls (#1125) must match the bundle ticket, not the PR. The first change with a
  valid import counts each ID once, even across cumulative files and re-lands. A foreign or
  conflicting call voids that file without reserving any new IDs. Measured calls add input plus
  output to the actual model, appending new models after session models. Unknown calls mark the
  text incomplete, or not measured if there are no counts. No advisory call supplies a price,
  even local: an affected change and the report total have no USD.
- `stop_red_rounds`, `test_red_runs`, `handoff` (#864): from the rounds files (`rounds.jsonl`)
  of the passing bundles the commit added or modified, read at the commit, summed over every
  line of every file: stop lines with verdict `red` or `handoff`; lines of either source whose
  `red` holds the check id `test`; stop lines with verdict `handoff`. No rounds file, or an
  invalid (one bad line voids it), empty or larger (over 16 MiB) one only: all three empty, never
  zero. A later commit that modifies the same bundle counts the file's rounds again.
- `text` prints one line per change (`tokens=<n>` appended when it has tokens,
  `red_rounds=<n> test_red=<n>` when it has rounds), the totals line
  `<n> changes, <e> with evidence, <m> with media evidence, <r> reverted, <u> unresolved reverts`
  (all but the last count `kind` `change` only), the line
  `tokens: <k> of <n> changes, <sum> tokens, <cost> USD` (`, cost not measured (…)` when a
  session has no cost; `tokens: 0 of <n> changes (none has a valid usage file in a passing bundle)`),
  the line `rounds: <k> of <n> changes, <r> red stop rounds, <t> red test runs, <h> hand-overs`
  (`not measured: rounds (no change has a valid rounds file in a passing bundle)` when none has
  rounds) and a `not measured:` line naming the columns that need the GitHub API.
- `csv` prints the contract header
  `merged_at,commit,pr,kind,evidence,evidence_issues,media_evidence,reverted_by,started_at,opened_at,lead_time_hours,ci_runs,ci_flaky_runs,ci_minutes,tokens,tokens_by_model,cost_usd,stop_red_rounds,test_red_runs,handoff`
  and one RFC 4180 row per change (LF line ends, a field quoted only when it holds a comma, a
  quote or a line break); without `--github` the six columns from `started_at` to `ci_minutes`
  stay empty: not measured.
- `--github <file>` reads a snapshot of `aletha metrics fetch` (checked before git) and fills
  `ci_runs` and `ci_flaky_runs`: the counted and flaky attempts (definitions in
  `docs/architecture/metrics-flake-rate.md`) of the runs on the branch of the change's PR, created
  from the PR's `createdAt` to its `mergedAt`. The PR is the snapshot PR whose `mergeCommit` is the
  commit, else the one whose number is `pr`; no PR, or one created before the snapshot's `since`:
  both empty. It also fills, for a change (`kind` `change`) with a snapshot PR, `opened_at` (the
  PR's `createdAt`), `started_at` (its `firstCommitAt`, or `opened_at` when that is earlier) and
  `lead_time_hours` (`merged_at − started_at`, one decimal, rounded half up from whole seconds;
  definitions in "Lead time"); empty without a first commit, and when negative (skipped). And it
  fills `ci_minutes`: the runner minutes of every job of every attempt of the change's runs (the
  same runs as `ci_runs`, but every event and workflow, `pull_request_target` included), each
  job's `completedAt − startedAt` in whole seconds, summed, rounded half up to one decimal of a
  minute; empty with `ci_runs`, and when one of those runs has no job data (unfinished, or not
  fetched before a rate limit): never a part. Text starts with
  `github snapshot: <repo> from <since>, fetched <fetchedAt>` (plus
  `; not compared: no GitHub origin remote`), appends
  `ci_runs=<n> ci_flaky_runs=<n> lead_time_hours=<h> ci_minutes=<m>` (`-` when empty) to each
  line, adds the lines
  `lead time: <m> of <n> changes; <p> without a snapshot PR, <f> without a first commit, <s> skipped (started after the merge)`
  and `ci minutes: <m> of <n> changes; <p> without their runs in the snapshot, <j> with a run without job data`
  (for a snapshot without any job data, written before fetch recorded jobs:
  ``not measured: ci_minutes (the snapshot holds no job data; write it again with `aletha metrics fetch`)``)
  after the rounds line, and ends there. Without `--github` the output is byte for byte as
  without a snapshot.
- Refusals, exit 1 with nothing on stdout: outside a git repository, a shallow clone
  (`metrics changes: this repository is a shallow clone; …`, naming `git fetch --unshallow`), a
  partial clone (`metrics changes: this repository is a partial clone; …`), an unknown ref
  (`metrics changes: unknown ref "<ref>"; …`, also any ref starting with `-`), an unknown
  `--format` (commander names the option and the value); a `--github` file that is missing
  (`cannot read --github <file>: no such file`), not JSON, or breaks the snapshot schema (one line
  per problem, key path first, `nothing computed`), or a snapshot of another repository than the
  `origin` remote on GitHub (naming both).

## How to get to it (user POV)

In any full clone, `aletha metrics changes` prints the merged changes of `main` and the totals;
`aletha metrics changes --format csv > changes.csv` gives the table for a spreadsheet;
`--ref origin/main` or a tag reads another branch. During development the command is
`node packages/cli/src/bin.ts metrics changes …`. `aletha metrics --help` lists it with its
siblings `summary`, `hotspots` (`metrics-hotspots.md`) and `fetch` (the only one that goes
online: `metrics-fetch.md`). With a
snapshot from `fetch`, `aletha metrics changes --github .aletha/.cache/metrics/github.json`
adds each change's CI attempts, when its work started, when its PR opened, its lead time and its
CI runner minutes.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs metrics-changes`. In an isolated history
it checks the full text and CSV for PR #41 with ticket 1's sessions and
`fixtures/metrics/usage/advisory.jsonl`: two calls and one replay give `9579` tokens,
`kev-1=14`, and no USD. It then makes an empty temp repo and commits, with fixed dates and
identity, a root; `feat: a (#1)` with the passing
bundle `fixtures/metrics/history/1/` (two runs, one expecting exit 1), the usage file
`fixtures/metrics/usage/usage.jsonl` (sessions `s1`, written twice, and `s2`) and the rounds file
`fixtures/metrics/rounds/rounds.jsonl` (a red stop with `lint` and `test`, a red pre-push run of
`test`, a hand-over stop, a green stop); `feat: b (#2)` with the bundle
`fixtures/metrics/history/2/` whose run failed, carrying the same rounds file; `feat: c (#3)`
without a bundle; a branch with `fixtures/metrics/history/4/` (a `screenshot` artifact) and
`fixtures/metrics/rounds/invalid.jsonl` (a pre-push line without red checks) as its rounds file,
merged as
`Merge pull request #4 from acme/d`; a `git revert` of `feat: c`; a GitHub-style
`Revert "feat: b (#2)" (#6)` with `Reverts acme/widgets#2`; its revert `(#7)` with
`Reverts acme/widgets#6`; and `Revert "feat: z"`, which names nothing. It asserts the whole text
output (`tokens=9565 red_rounds=2 test_red=2` on #1's line, nothing on #2's (failed run) and
#4's (invalid rounds file),
`4 changes, 2 with evidence, 1 with media evidence, 1 reverted, 1 unresolved reverts`,
`tokens: 1 of 4 changes, 9565 tokens, 0.2110 USD`,
`rounds: 1 of 4 changes, 2 red stop rounds, 2 red test runs, 1 hand-overs`), the whole CSV (#1:
`9565,opus=9400;haiku=15;sonnet=150,0.2110,2,2,1`: `s1`'s first line superseded; #2 and #4 with
empty round cells), `--ref <merge commit>` (0 reverted), the refusal of a `--depth 1` clone and of an
unknown ref. Then, with `--github` and a copy of `fixtures/metrics/github/snapshot.json` (PRs #1
to #4 matched by number): the whole text (`ci_runs=2 ci_flaky_runs=1` for #1, a run re-run from
failure to success, with a run before the PR opened and a `pull_request_target` failure left out;
`2`/`1` for #2, a failed run and a later passing run of the same commit; `1`/`0` for #3, a
cancelled attempt then a success; `1`/`0` for #4; `-` for the reverts; `lead_time_hours=21.5`
for #1 from its first commit, `21.0` for #2 from its opening because its first commit is dated
after it, `25.3` for #3's 25 h 15 min, `-` for #4 without a first commit, and the line
`lead time: 3 of 4 changes; …`; `ci_minutes=14.5` for #1, its `pull_request_target` job
included, `13.1` for #2's 783 s, `-` for #3, whose unfinished run has no jobs, `4.5` for #4, and
the line `ci minutes: 3 of 4 changes; …`), the whole CSV with an `origin` of `ACME/widgets`
(case-insensitive match), the snapshot line without the note, the same snapshot with every
`jobs` key removed (`ci_minutes=-` and the `not measured: ci_minutes (the snapshot holds no job data; …)`
line), and the refusals of `fixtures/metrics/github/invalid-attempts.json` naming
`runs.0.attempts`, of `fixtures/metrics/github/invalid-first-commit.json` naming
`pulls.0.firstCommitAt` and of `fixtures/metrics/github/invalid-job.json` naming
`runs.0.attempts.0.jobs.0.completedAt`. Last, in a second temp repo: `feat: d (#4)` with bundle 4
and `fixtures/metrics/rounds/green.jsonl` (green stops only), `feat: a (#1)` with bundle 1 and
`rounds.jsonl`, and `fix: a again (#5)`, which modifies bundle 1's record and appends a red stop
with `test`. It asserts the whole CSV (`0,0,0` for #4, `2,2,1` for #1, `3,3,1` for #5: the
earlier lines count again) and the whole text
(`rounds: 3 of 3 changes, 5 red stop rounds, 5 red test runs, 2 hand-overs`).

## Gotchas

- A snapshot's `review` (#1211: who merged and which approvals, as kinds) changes nothing here; only
  `metrics summary` reads it.
- `packages/cli/src/metrics/index.ts` exports the `metrics` command and what `aletha level`
  (`packages/cli/src/level/`) imports: `readSummary`, `MetricsFailure`, the two readers of a
  commit's tree in `git.ts`, `readTreeFiles` and `readTreeTexts`, and their bounds
  `TREE_TEXT_BOUNDS` (since #611, shared with `metrics hotspots`). Both `hotspots` and
  `summary` read the baseline from git; the day-end `baseline_violations` column (#885) is
  only in `summary`, not in `changes`. The log parser keeps file type changes separate from
  additions and edits, so a symlink replacing a regular file affects baseline availability
  without counting as a new evidence bundle. Another reader is exported there when a module imports it;
  `gate:dead-code` rejects an unread re-export (#114). It also registers `metrics fetch` and its
  options (`--max-calls` since #560, feature `metrics-fetch`) and `metrics summary` with its
  options (`--schema` since #883, feature `metrics-summary`); `metrics changes` is unchanged by
  them.
- The command reads git only; `--github` adds a snapshot file, read offline. Tokens come from
  usage files committed in the bundles, so a session's usage after the ticket's last commit is
  missing (`docs/architecture/usage.md`, "What reaches the merged bundle"; #640). Rounds come
  from rounds files committed the same way: a round after the ticket's last commit is missing.
  `metrics-tokens.ts` and `metrics-rounds.ts` also hold what `metrics summary` computes from these
  cells per window (`windowTokens`, `windowRounds` and their text lines, #868); `metrics changes`
  is unchanged by them.
- `ci_minutes` is runner time, not billed minutes: GitHub bills private repositories per job
  rounded up to the whole minute and weighted by the runner's OS; the jobs listing carries no
  billed figure, so billed minutes are not available from this data. The jobs of a run can run in
  parallel, so a change's runner minutes can exceed its CI wall-clock time. The push run on `main`
  after the merge is not part of the change's minutes (it is not among its runs); it counts in
  `metrics summary`'s `ci_minutes` of its day.
- Lead time starts at the author date of the PR's first commit, which the client sets and a
  rebase keeps: a branch built on an old commit looks older than it is. The time a ticket waits
  in the backlog before `start` is not lead time. `merged_at` is git's committer date, so a PR
  matched by number to a commit made before the PR's work started gives a negative value: it is
  left empty and counted as `skipped`.
- A change's CI runs are matched by its PR's branch and open time, not by the runs'
  `pull_requests` (GitHub empties it once the branch is deleted). Push runs on `main` after the
  merge are not counted for the change; a PR opened before the snapshot's `since` stays empty
  because its first runs are not in the file.
- A rebase merge puts each rebased commit on the first-parent line, so each counts as a change and
  only the one that carries the bundle has evidence.
- A revert re-adds or removes the bundle files of what it reverts: a re-land that restores a
  bundle is judged like any commit (the driver's `(#7)` re-adds the failed-run bundle: `invalid`).
- Git never starts a program from the repository being read and never goes online: signature
  display, external diff, textconv, fsmonitor, the pager, replace objects and lazy fetch
  (`GIT_NO_LAZY_FETCH=1`) are off, and bundles are read with `git cat-file blob`. `diff.relative`
  is overridden, so the command works from a subdirectory. The unit tests probe signature
  display, external diff, textconv and fsmonitor with a repository config that would run a
  script, and a partial clone whose `core.sshCommand` would run one.
- A shallow clone is refused, not read: its cut-off history would give wrong counts. In CI check
  out with `fetch-depth: 0`. A partial clone (`--filter`) is refused too: reading a bundle would
  fetch the missing blob from its remote. The driver covers the shallow clone, the unit tests the
  partial one.
- `sha7` in the text output is the first seven characters, not git's unique abbreviation, so it
  is the same in every clone.
- History keeps the evidence root of its time: after a root moves (#449, `.aletha/` to
  `.aletha/`), merges before the move still carry their bundles under the former root. Only this
  history reader takes the former roots; a commit that only moved a bundle (same folder entries,
  same record apart from the `transcript` paths) does not get it as evidence. The unit tests
  (`-t "former evidence root"`) cover this with a stand-in root `.former/evidence/`; the driver
  runs with today's single root.
- #1229 exports `readChanges` and `readSnapshot` for `cockpit sample`, and a read snapshot names its
  repository. The output of `metrics changes` is unchanged.
- `packages/cli/src/metrics/index.ts` also exports `runFetch` for the button in `aletha cockpit serve`, so
  a change there drifts this map too.
- #1231 only added the export `readHotspots` to `packages/cli/src/metrics/index.ts`, for `ratchet packets`.
