# Lead time

`--github <file>` on `metrics changes` and `metrics summary` (core:
`packages/core/src/metrics-lead-time.ts`, pure). PRD: "Durchlaufzeit", from the start of the work
on a change to its merge.

- **Start**: the author date of the first commit of the change's PR (`firstCommitAt` of the
  snapshot), or the PR's `createdAt` when that is earlier: a first commit dated after the PR
  opened means its history was rewritten after opening (a force-push), and the work existed when
  it opened. In this repository the first commit is the one `ticket.mjs start` makes
  (`chore(evidence): #<N> freeze proof criteria`), so the start of the ticket. Git alone cannot
  give it: a squash merge leaves no branch commit on `main`.
- **Changes**: a change (`kind` `change`; reverts count for neither table) with a snapshot PR
  matched as for the flake rate (`pullOfChange`; no `since` rule: the PR's own dates are all it
  needs). `opened_at` is the PR's `createdAt`, `started_at` the start, and `lead_time_hours`
  `merged_at − started_at`: whole seconds (a fraction of a second is dropped), then hours rounded
  half up to one decimal in whole numbers (`⌊(s + 180) / 360⌋ / 10`), so every platform prints the
  same digits. Empty without a PR or a `firstCommitAt`; a negative value (a start after the
  change's `merged_at`: a PR matched by number to an older commit, or clock skew) is left empty
  and counted as skipped. Text appends `lead_time_hours=<h>` (`-` when empty) and the line
  `lead time: <m> of <n> changes; <p> without a snapshot PR, <f> without a first commit, <s> skipped (started after the merge)`.
- **Summary**: `lead_time_n` counts the changes of the window (by the UTC day of `merged_at`, as
  every other column) that have a lead time; `lead_time_p50_hours` and `lead_time_p90_hours` are
  nearest-rank percentiles of their lead times: the value at rank ⌈p·n/100⌉ (at least 1) of the
  values sorted ascending, never an interpolation, so p50 of two values is the lower one and p50
  of four the second; one decimal. Both are empty when `lead_time_n` is below `--min-sample`
  (always for 0). A window the snapshot does not cover (`ciGap`) leaves all three empty, and the
  text says `not measured: lead time (the snapshot starts <since>)` or `(the snapshot ends <day>)`.
  Text prints `lead time p50 16.2 h, p90 21.5 h (2 of 3 changes)` (changes with a lead time of
  all changes) or `-` with why.
- **Known limits**: the author date is set by the client and survives rebases, so a branch built
  on an old commit looks older than it is; the time a ticket waits in the backlog is not lead
  time. Measured from the API on 2026-11-22 (orientation): first commit to merge over 71 PRs p50
  0.8 h, p90 8.8 h; PR opened to merged p50 0.3 h, p90 8.3 h (`ship` opens the PR at the end, so
  the owner's merge wait makes up most of p90).
