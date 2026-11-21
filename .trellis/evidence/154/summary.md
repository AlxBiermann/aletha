## Summary

You decided that agents may change the driver code of product features without your review. Until
now every feature's driver lived in the protected `drive.mjs`, so each new CLI command waited for
you. Each feature now has its own driver file under `.agents/skills/verify-trellis/drivers/`, which
is an agent path, and `drive.mjs` became a protected runner that loads a driver by its name. After
this PR, a ticket that adds a CLI command touches only agent paths and merges after the bot
approval; this PR itself changes protected files once and needs your merge.

## Changes

- The eight existing drivers moved into one file each (`correct`, `evidence`, `gate-codeowners`, `gate-protected-paths`, `map-drift`, `map-lint`, `policy-check`, `ratchet`); every one prints byte for byte what it printed before (proof P8 compares against `main`).
- `drive.mjs <feature>` runs exactly `drivers/<feature>.mjs`. A bad name or a missing or symlinked driver is refused with exit 1 and the reason before any driver code is loaded; a driver without the expected exports is refused before its `drive()` runs.
- The runner alone decides the result: the exit code stays 1 from before the driver is loaded until the verdict, `drive <feature>: ok` appears only after the driver finished, and an error, an early exit, or a promise that never settles (while loading or while driving) ends in exit 1. The runner removes the driver's temp folders whenever the process ends on its own; a driver that keeps a timer or server open runs until it is stopped, and `drive.mjs cleanup` removes what such a run left.
- `drive.mjs doctor` also reports a driver without a feature map, a feature map without a driver, stray files in `drivers/` and missing fixtures. `drive.mjs list` exits 1 when there is no driver.
- The policy lists `.agents/skills/verify-trellis/drivers/*.mjs` as an agent path, and `.github/CODEOWNERS` was regenerated with that one new unowned line. Nothing else newly merges without you; `drive.mjs`, other skills' folders and nested files stay with you.
- The skill, `AGENTS.md` and `docs/architecture.md` explain the driver contract and why a driver adds no new risk: it runs only in proof commands (locally and in the `gate-exec` job, without a token), never in the `gate` job that decides the merge, exactly like a test file under `packages/`.

## After merge

none

## Risks and deviations

- A driver is code running inside the runner, so a careless or deliberate driver could still print the `ok` line itself or check less than its feature map promises; the reviewer has to catch that, as with tests. The architecture document says so, and #180 adds the matching item to the review checklist.
- `drive.mjs doctor` now loads every driver to check its exports, so it runs their top-level code, like a test run does. The skill says so; #180 also corrects the review checklist, which still calls `doctor` read-only.
- `drive.mjs` now starts its work without a top-level `await`, so that drivers can load the runner's helpers (with a top-level `await` the run deadlocks and exits 13 with no output, which I reproduced).
- Shared helpers for drivers still live in the protected `drive.mjs`; a new helper that several drivers need goes through you.
- `drive.mjs` keeps exporting the helpers #107 planned to un-export, because the driver files import them now.
- The review found that a driver ending the process while it was being loaded made the runner exit 0; that is fixed and covered by two added proofs (P15, P16), so the proof list changed after the start.

## Untested until merge

- The `protected-paths` job judges this PR with `main`'s policy, so it lists the new driver files as needing you; the new agent path takes effect for the PR after this one.
