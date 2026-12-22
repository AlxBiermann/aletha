---
covers:
  - "packages/core/src/metrics-hotspots*"
  - "packages/cli/src/metrics/hotspots*"
  - "packages/cli/src/metrics/baseline.ts"
  - "packages/cli/src/metrics/index.ts"
  - "packages/cli/src/metrics/git.ts"
last_verified: 2026-12-22
status: verified
---

# metrics hotspots

## Sub-features

- `aletha metrics hotspots [--ref <ref>] [--until <YYYY-MM-DD>] [--window <days>] [--format text|csv]`
  (defaults: `main`, today in UTC, 30, `text`) reads git alone, offline, with the safety rules of
  `metrics changes` (`packages/cli/src/metrics/git.ts`): which files the merged changes of a window
  keep landing in. Hotspots reads no bundle, so the bundle reader of `git.ts` (with its usage
  and rounds files, #636 and #864) does not run for it.
- The changes of the window are the first-parent commits of `--ref` but the root, reverts
  included, whose committer day in UTC lies from `until − window + 1` to `until`, both included:
  the window of `metrics summary`, with its day arithmetic (`addDays` in
  `packages/core/src/metrics-summary.ts`).
- One row per path a change of the window added or modified that is a regular file in the tree of
  `--ref` (`readTreeFiles`), except paths under a root of `EVIDENCE_ROOTS`: every PR adds its
  bundle there. A changed path that is no regular file at `--ref` (deleted, renamed, now a
  symlink) gives no row; the text counts those paths.
- `changes`: the changes of the window that added or modified the path; with squash merges one
  change is one ticket's session, so this is also the agent density of the file. `bytes`: the size
  of the blob at `--ref`. `violations`: the sum of the file's counts in `.aletha/baseline.json`
  read from the tree of `--ref` (`parseBaseline`), `0` for a file it does not list, empty when the
  tree has no baseline, it does not parse, or it is larger than 16 MiB. The bounded reader
  (`packages/cli/src/metrics/baseline.ts`) is shared with `metrics summary` (#885).
- `findings`: the blocker and major findings (`MUST_RESOLVE`) against the path in the review
  records the changes of the window merged (`reviewRecordIssue`, under every root of
  `EVIDENCE_ROOTS`; one per issue, at its latest path), read from the tree of `--ref` within
  `TREE_TEXT_BOUNDS` (the bounds of `aletha level`, in `git.ts`) and parsed with
  `parseReviewRecord`; `0` for a row without one. A record the same commit removes under another
  root was moved, not merged (`--no-renames` shows a move as an addition): it follows the move when
  the window merged it before and is left out otherwise. A record the tree no longer has, one over
  the bounds and one that does not parse are skipped. Empty on every row when the window merged
  no review record, or none of them could be read.
- Order: `changes` descending, then `bytes` descending, then `path` by code unit; `findings` does
  not change it.
- `csv`: header `path,changes,bytes,violations,findings`, then every row; columns are never
  renamed, reordered or removed, only appended.
- `text`: `hotspots: <first> to <until> (<w> days) at <sha7>: <c> changes, <f> files` (`1 day` for
  a one-day window), the first 20 rows as
  `<path> changes=<n> bytes=<n> violations=<n> findings=<n>` (`-` for an empty cell; a path with a
  control character as a JSON string), then, each only when it applies,
  `<m> more files (--format csv lists all)`,
  `<g> changed paths are no longer a regular file in the tree`,
  `review records: <m> of <n> read`,
  `not measured: violations (no readable .aletha/baseline.json at <sha7>)` and either
  `not measured: findings (no review record merged in the window)` or
  `not measured: findings (no review record of the window could be read)`. A window without
  changes prints the first line and the first `not measured: findings` line and exits 0.
- Refusals, exit 1 with nothing on stdout, `--until` and `--window` checked before git is read with
  the messages of `metrics summary`: `--until` not a real date from 1970-01-01 on, `--window` not a
  whole number from 1 to 3660, an unknown `--format` (commander's message); then the refusals of
  `metrics changes` with the prefix `metrics hotspots:` (outside a git repository, shallow or
  partial clone, unknown ref).

## How to get to it (user POV)

In any full clone, `aletha metrics hotspots` prints the 20 files the last 30 days of `main`
touched most, with their size, their baseline violations and the blocker and major review
findings against them; `--format csv > hotspots.csv` lists every file for a spreadsheet, and
`--until 2026-11-30 --window 7` pins another week. During development the command is
`node packages/cli/src/bin.ts metrics hotspots …`. On this repo on 2026-12-03 it put
`docs/architecture.md` first with 97 of 253 changes, even after #238 split it; over all its
history (`--window 3660 --format csv`), `tools/hooks/command-guard.mjs` has the most findings,
25, and 13 violations. There is no score and no gate: what to do about a hotspot is a ticket.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs metrics-hotspots`. It reads no fixture:
in an empty temp repo it commits, with fixed dates and identity, a root on 11-01 with a schema-1
`.aletha/baseline.json` that gives `src/hot.js` two violations; `src/old.js` at 11-03 23:59:59Z
(the day before the window); `src/hot.js` and `src/tmp.js` at 11-04 00:00:00Z (the first day);
`src/hot.js` with an evidence bundle and a review record (a major and a nit against
`src/hot.js`) on 11-05; `src/cold.js` with `src/tmp.js` deleted and a review record (a major
against `src/hot.js`) on 11-06; `src/hot.js` and a review record that breaks the schema at
11-10 23:59:59Z (the last day); `src/cold.js` and a review record with a major against it at
11-11 00:00:00Z (the day after); and on a branch `broken` a baseline that is no JSON. With
`--until 2026-11-10 --window 7` it asserts the whole text
(`src/hot.js changes=3 bytes=6 violations=2 findings=2`, `src/cold.js` with one change, the
bytes of 11-11 and no finding, one path gone, `review records: 2 of 3 read`) and the whole CSV;
with `--ref broken` the empty violations and the `not measured:` line; a two-day window without
changes (the `not measured: findings` line); and the refusals of `--window 0` and an unknown ref.

## Gotchas

- `--until` defaults to today in UTC, so the output changes with the clock: proofs pin it.
- `packages/cli/src/metrics/index.ts` registers `hotspots` next to its siblings: a change there
  for another command (`metrics summary --schema`, #883) leaves `hotspots` as it was; drive it
  again to see.
- `bytes` and `violations` are read at `--ref`, not at `--until`: a file changed after the window
  shows its size of today, and a file deleted since gives no row (the text counts it).
- A schema-2 baseline needs measured values for every count, so a hand-written one with counts
  alone does not parse and leaves violations unmeasured; tests write schema 1.
- The history of this repo starts on 2026-11-17, so on 2026-12-03 the default 30-day window
  equals `--window 3660`. The rename of the evidence root on 2026-11-25 moved 142 review records
  in one commit; `--until 2026-11-25 --window 1` counts only the records merged that day, not the
  moved ones.
- #1229 only added exports to `packages/cli/src/metrics/index.ts` for `cockpit sample`.
- `packages/cli/src/metrics/index.ts` also exports `runFetch` for the button in `aletha cockpit serve`, so
  a change there drifts this map too.
- `aletha ratchet packets` (#1231, map `ratchet-packets.md`) orders its packets by the same change
  counts, without the reviews, over the last 30 days of `HEAD`.
