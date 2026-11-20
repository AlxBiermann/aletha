## Summary

You decided that agents may change the driver code of product features without your review. Until
now every feature's driver lived in the protected `drive.mjs`, so each new CLI command waited for
you. Each feature now has its own driver file under `.agents/skills/verify-trellis/drivers/`, which
is an agent path, and `drive.mjs` became a protected runner that loads a driver by its name. After
this PR, a ticket that adds a CLI command touches only agent paths and merges after the bot
approval; this PR itself changes protected files once and needs your merge.

## Changes

- The eight existing drivers moved into one file each (`correct`, `evidence`, `gate-codeowners`, `gate-protected-paths`, `map-drift`, `map-lint`, `policy-check`, `ratchet`); every one prints byte for byte what it printed before (proof P8 compares against `main`).
- `drive.mjs <feature>` runs exactly `drivers/<feature>.mjs`. A bad name, a missing, symlinked or malformed driver is refused with exit 1 and the reason, before any driver code runs.
- The runner alone decides the result: it prints `drive <feature>: ok` only after the driver finished, turns any error or an early exit of the driver into exit 1, and removes the driver's temp folders.
- `drive.mjs doctor` also reports a driver without a feature map, a feature map without a driver, stray files in `drivers/` and missing fixtures.
- The policy lists `.agents/skills/verify-trellis/drivers/*.mjs` as an agent path, and `.github/CODEOWNERS` was regenerated with that one new unowned line. Nothing else newly merges without you; `drive.mjs`, other skills' folders and nested files stay with you.
- The skill, `AGENTS.md` and `docs/architecture.md` explain the driver contract and why a driver adds no new risk: it runs only in proof commands (locally and in the `gate-exec` job, without a token), never in the `gate` job that decides the merge, exactly like a test file under `packages/`.

## After merge

none

## Risks and deviations

- I narrowed the new agent path from the ticket's first draft (`.agents/skills/*/drivers/**`) to `.agents/skills/verify-trellis/drivers/*.mjs`: exactly the files the runner can load. The ticket was tightened before work started.
- A driver is code running inside the runner, so a careless or deliberate driver could still print the `ok` line itself; the reviewer has to catch that, as with tests. The architecture document says so.
- `drive.mjs` no longer starts with a top-level `await`: a driver importing the runner while the runner waits for that driver would hang (I reproduced that).
- Shared helpers for drivers still live in the protected `drive.mjs`; a new helper that several drivers need goes through you.
- `drive.mjs` keeps exporting the helpers #107 planned to un-export, because the driver files import them now.

## Untested until merge

- The `protected-paths` job judges this PR with `main`'s policy, so it lists the new driver files as needing you; the new agent path takes effect for the PR after this one.
