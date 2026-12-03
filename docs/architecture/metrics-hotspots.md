# Hotspots

`aletha metrics hotspots` (core: `packages/core/src/metrics-hotspots.ts`, pure; git reads:
`packages/cli/src/metrics/hotspots.ts` through `git.ts`). PRD K-2. `metrics changes` says which
change was reverted and how long it took, not which files the work keeps landing in. In this repo
`docs/architecture.md` was touched by 97 of the first 250 merged changes before #238 split it, and
no number showed it. Hotspot analysis (change frequency next to size and complexity: Tornhill,
"Your Code as a Crime Scene") shows that before the merge conflicts do. No score and no gate: the
command prints counts; what to do about a hotspot is a ticket.

- **Window**: the first-parent commits of `--ref` but the root, reverts included, whose committer
  day in UTC lies from `until − window + 1` to `until`, both included: the window of
  `metrics summary`, checked by its `summarySpec` with its messages (`--until` a real date from
  1970-01-01 on, `--window` 1 to 3660, defaults today and 30) before git is read, and moved by its
  `addDays`.
- **Rows**: one per path a change of the window added or modified (`LoggedCommit.changedPaths`)
  that is a regular file (mode 100644 or 100755) in the tree of `--ref` (`readTreeFiles`). Paths
  under a root of `EVIDENCE_ROOTS` are left out: every PR adds its bundle there, so they would top
  every list and say nothing. A changed path that is no regular file at `--ref` gives no row; the
  text counts those paths.
- **Columns**: `changes` counts the changes of the window that added or modified the path. With
  squash merges one change is one ticket's session, so this is also the agent density of the
  file. `bytes` is the size of the blob at `--ref`: what an agent reads to edit it. `violations`
  sums the file's counts in `.aletha/baseline.json` read from the tree of `--ref` (`parseBaseline`,
  one blob of at most 16 MiB, read with `git cat-file blob`); `0` for a file the baseline does
  not list; empty, "not measured", when the tree has no baseline or it does not parse.
- **Findings**: Tornhill's claim is that unhealthy code draws defects, and this repo records its
  review defects per file. `findings` counts the findings whose severity is in `MUST_RESOLVE`
  (blocker, major: a reviewer correcting the author's work) and whose `file` equals the row's
  path, in the review records the changes of the window merged (`reviewRecordIssue` names the
  path under every root of `EVIDENCE_ROOTS`), one per issue at its latest path. `--no-renames`
  shows a moved file as an addition, so a record the same commit removes under another root was
  moved, not merged: it follows the move when the window merged it before, and is left out
  otherwise; the rename of the evidence root (#471) would else pull every older review into the
  window. The records are read from the tree of `--ref`, once and only the window's, within
  `TREE_TEXT_BOUNDS` (`git.ts`, the bounds `aletha level` reads its signals with), and parsed
  with `parseReviewRecord`. A record the tree no longer has, one over the bounds and one that does
  not parse are skipped and counted as not read. `0` for a row without a finding; empty on every
  row when the window merged no review record or none of them could be read, since an empty cell
  means "not measured" and never zero. The column does not change the order.
- **Order**: `changes` descending, then `bytes` descending, then `path` ascending by code unit.
- **CSV**: header `path,changes,bytes,violations,findings`, then every row (`formatCsv`). A
  contract like the other metrics CSVs: columns are never renamed, reordered or removed, only
  appended.
- **Text**: `hotspots: <first day> to <until> (<window> days) at <sha7>: <c> changes, <f> files`
  (`1 day` for a one-day window, as `metrics summary` writes it), the first 20 rows as
  `<path> changes=<n> bytes=<n> violations=<n> findings=<n>` (`-` for an empty cell; a path with
  a control character as a JSON string, so it cannot break or forge a line), then, each only when
  it applies, `<m> more files (--format csv lists all)`,
  `<g> changed paths are no longer a regular file in the tree`,
  `review records: <m> of <n> read`,
  `not measured: violations (no readable .aletha/baseline.json at <sha7>)` and
  `not measured: findings (no review record merged in the window)` (or, when records were merged
  but none could be read, `not measured: findings (no review record of the window could be read)`).
  A window without changes prints the first line with `0 changes, 0 files` and the first
  `not measured: findings` line, and exits 0.
- **Refusals**, exit 1 with nothing on stdout: an invalid `--until` or `--window`, an unknown
  `--format`, then those of `metrics changes` under the name `metrics hotspots` (outside a git
  repository, shallow clone, partial clone, unknown ref). Offline; runs nothing from the
  repository.

`bytes`, `violations` and `findings` describe `--ref`, not `--until`: a past window is measured
against today's tree. Feature map `metrics-hotspots`.
