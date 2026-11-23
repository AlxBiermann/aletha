---
covers:
  - "packages/core/src/metrics.ts"
  - "packages/core/src/metrics.test.ts"
  - "packages/cli/src/metrics/changes*"
  - "packages/cli/src/metrics/git.ts"
  - "packages/cli/src/metrics/index.ts"
  - "fixtures/metrics/history/**"
last_verified: 2026-11-23
status: verified
---

# metrics changes

## Sub-features

- `trellis metrics changes [--ref <ref>] [--format text|csv]` reads the first-parent history of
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
- `evidence` is `yes` when a `.trellis/evidence/<N>/evidence.json` the commit added or modified
  passes the product's bundle parser with its folder listing at that commit and every run exited
  as expected; `invalid` when bundles changed but none passes; `no` when none changed.
  `evidence_issues` lists the passing `N`; `media_evidence` is `yes` for a passing bundle with a
  `screenshot` or `video` artifact.
- `text` prints one line per change, the totals line
  `<n> changes, <e> with evidence, <m> with media evidence, <r> reverted, <u> unresolved reverts`
  (all but the last count `kind` `change` only) and a `not measured:` line naming the columns that
  need the GitHub API or have no data source.
- `csv` prints the contract header
  `merged_at,commit,pr,kind,evidence,evidence_issues,media_evidence,reverted_by,started_at,opened_at,lead_time_hours,ci_runs,ci_flaky_runs,ci_minutes,tokens`
  and one RFC 4180 row per change (LF line ends, a field quoted only when it holds a comma, a
  quote or a line break); the last seven columns stay empty: not measured.
- Refusals, exit 1 with nothing on stdout: outside a git repository, a shallow clone
  (`metrics changes: this repository is a shallow clone; …`, naming `git fetch --unshallow`), a
  partial clone (`metrics changes: this repository is a partial clone; …`), an unknown ref
  (`metrics changes: unknown ref "<ref>"; …`, also any ref starting with `-`), an unknown
  `--format` (commander names the option and the value).

## How to get to it (user POV)

In any full clone, `trellis metrics changes` prints the merged changes of `main` and the totals;
`trellis metrics changes --format csv > changes.csv` gives the table for a spreadsheet;
`--ref origin/main` or a tag reads another branch. During development the command is
`node packages/cli/src/bin.ts metrics changes …`. `trellis metrics --help` lists it with its
siblings `summary` and `fetch` (the only one that goes online: `metrics-fetch.md`).

## Driving it with the CLI harness

Run `node .agents/skills/verify-trellis/scripts/drive.mjs metrics-changes`. It makes an empty
temp repo and commits, with fixed dates and identity, a root; `feat: a (#1)` with the passing
bundle `fixtures/metrics/history/1/` (two runs, one expecting exit 1); `feat: b (#2)` with the
bundle `fixtures/metrics/history/2/` whose run failed; `feat: c (#3)` without a bundle; a branch
with `fixtures/metrics/history/4/` (a `screenshot` artifact) merged as
`Merge pull request #4 from acme/d`; a `git revert` of `feat: c`; a GitHub-style
`Revert "feat: b (#2)" (#6)` with `Reverts acme/widgets#2`; its revert `(#7)` with
`Reverts acme/widgets#6`; and `Revert "feat: z"`, which names nothing. It asserts the whole text
output (`4 changes, 2 with evidence, 1 with media evidence, 1 reverted, 1 unresolved reverts`),
the whole CSV, `--ref <merge commit>` (0 reverted), the refusal of a `--depth 1` clone and of an
unknown ref.

## Gotchas

- The command reads git only. Lead time, CI runs, flaky runs, CI minutes and the PR's opening
  time need the GitHub API (a squash merge leaves no branch commits on `main`); `tokens` has no
  data source. Their columns stay empty and the text output says so.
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
