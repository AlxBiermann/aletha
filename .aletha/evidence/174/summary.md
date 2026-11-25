## Summary

The ticket asked that a repo using Trellis can list Trellis's own feature-map checks in its gate config without spelling out how to call them. A check in `.trellis/gate.json` can now say `"use": "trellis/map-lint"` or `"use": "trellis/map-drift"` instead of a `run` command, and `trellis gate run` runs `trellis map lint` or `trellis map drift` for it, with the same verdict and the same output as when you run those commands yourself. Nothing changes for how this repo is gated: `pnpm gate` still runs the Stage 0 script until #25.

## Changes

- A check has exactly one of `run` and `use`. A check with neither, with both, with an unknown `use` (the refusal lists `trellis/map-drift, trellis/map-lint`), with `files` or `changed` next to `use`, or with an option meant for the other built-in is refused with its key path, for example `checks.0.use: not allowed together with run`.
- Two options: `dir` for `trellis/map-lint` (the folder `trellis map lint` would take; default: every `verify-*` skill's `features/` folder) and `base` for `trellis/map-drift` (the ref to compare with). The drift base is `--base` of a `--changed` run if given, else the check's `base`, else `refs/remotes/origin/main`.
- A built-in check runs as a separate process of the same Trellis program that runs the gate (never a `trellis` found on `PATH`), so the 2-minute budget can stop it like any other check and a crash in it is a red check, not a crash of the gate.
- A red built-in shows exactly what the command printed, then the fix text of this repo's Stage 0 `feature-map` or `map-drift` check (or the check's own `fix`). A run that exits 0 without the command's "ok" line is red and names the missing line, as Stage 0 does.
- With `--changed`, built-in checks always run in full and are never shown as skipped: map drift already compares with the base, and linting all maps is fast and catches a map that broke earlier.
- Tests compare the built-ins with Stage 0's `feature-map` and `map-drift` checks on the same repo, green and red, byte for byte; the `verify-trellis` driver compares each built-in with its standalone command the same way.

## After merge

none

## Risks and deviations

- Decided without asking: a command-line `--base` overrides a drift check's `base` (as `--budget` overrides `budgetSeconds`); `files` and `changed` are refused on built-in checks rather than ignored; option values may not start with `-`; `runGate` gets a `cliEntry` option (default: the running script) that #175's stop hook can pass.
- `trellis/map-drift` judges committed changes only, exactly like `trellis map drift`: an uncommitted edit to a covered file does not count until it is committed. For the stop hook (#175) that means drift shows up once the agent commits.
- The gate reports a built-in's output with errors and normal output interleaved; Stage 0 looks for the "ok" line in normal output only. The real commands print the "ok" line only on success, so the verdicts agree.

## Untested until merge

none
