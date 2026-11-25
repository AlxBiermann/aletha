## Summary

The ticket asked for the command of K-1: `aletha level` now prints every maturity level with its criteria, each with its status (`met`, `open`, `not measured`) and the measured value, then the reached level and the demotion rule. It reads the same numbers as `aletha metrics summary` for the same options, through the same reader, so the two cannot disagree. The command prints `reached: none (level 0 is open)` for every repository, this one too: five of the nine criteria have no measurement yet, one of them in level 0, and this ticket invents none. At `06c3696` on 2026-11-25 this repository shows 157 of 158 changes with evidence (`evidence_share 0.9937`, met), `revert_rate 0.0000` (met), the flake rate empty without a snapshot, and no level reached.

## Changes

- New command `aletha level [--ref] [--until] [--window] [--min-sample] [--github]`; defaults: ref `main`, until today in UTC, window the level table's 30 days, min-sample 1. Text output only.
- It exits 0 whenever it printed the levels, whatever they say; it decides nothing.
- With `--github` (a snapshot of `aletha metrics fetch`) the output starts with the snapshot's line and the flake rate is filled when the window lies inside the snapshot.
- A refusal is the one `metrics summary` gives for the same option, unchanged on stderr (the line starts with `metrics summary:`), nothing on stdout, exit 1: an impossible `--until`, a bad `--window` or `--min-sample`, a missing, invalid or foreign snapshot, an unknown ref, a shallow clone, no repository.
- `packages/cli/src/metrics/index.ts` exports `readSummary` and `MetricsFailure` again (removed by #445 while nothing read them); the three metrics feature maps say so and were driven again.
- New driver and feature map `level` in the `verify-aletha` skill; new paragraph `aletha level` in `docs/architecture/maturity-levels.md`, which states that no level is reached today.

## After merge

- See this repository's levels: `node packages/cli/src/bin.ts level` in the checkout on `main`.
- To make a level reachable, decide on #23 which signal measures each of the five criteria (the verify skill ran end to end; presets in baseline mode; stop gate active; required checks active; ≥ 1 correction class enforced as a check). That is a later change of the table's data, not part of this PR.

## Risks and deviations

- No level can be reached with this command until the five criteria get a measurement; the output says `[not measured] …: no measurement defined` for each.
- The ticket places the `program.ts` lines "between `hook` and `map`"; `init` (#475) landed there since, so the lines sit between `init` and `map`, in alphabetical order.
- The only names the level module needs from the metrics module are `readSummary` and `MetricsFailure`; no type is re-exported, because `dead-code` rejects an export nothing reads.
- A refusal says `metrics summary:` although the user typed `aletha level`, as the ticket specifies; the line names the option both commands share.
- The default 30-day window usually starts before a fresh snapshot's first day, so the flake rate is empty unless `--window` is shortened; the last output line points to `metrics summary` for the reason.
- The `level` feature map also covers `packages/core/src/level*` and `packages/cli/src/metrics/summary.ts`: a later change to them needs the `level` feature driven again.
- P6 is captured with the pattern `--until must be a real date`, stricter than the ticket's `--until`.

## Untested until merge

- P1 to P4 read this repository's real history at a full SHA: they need the Linux runner's checkout to hold the full history (a shallow clone is refused). They ran only on this machine.
