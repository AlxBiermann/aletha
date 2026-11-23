## Summary

`trellis gate run` can now judge another checkout with the config of the checkout it is started from: `trellis gate run --root <dir>` runs every check, the `--changed` file list and the built-in map checks in `<dir>`, while `.trellis/gate.json` (or `--config`) is always read from the caller's own directory. A pull request therefore cannot pick the checks that judge it by shipping its own permissive `.trellis/gate.json`. Every check also gets two environment variables, `TRELLIS_GATE_ROOT` (the judged tree) and `TRELLIS_GATE_JUDGE` (the caller's directory), so a check can run the judge's own scripts against the judged tree. Nothing in this repo's gate or CI uses the flag yet; #247 switches CI to it.

## Changes

- New flag `trellis gate run --root <dir>`: checks run in `<dir>`, `--changed` lists the changed files of `<dir>`'s repository, and `trellis/map-lint` and `trellis/map-drift` read `<dir>`'s maps and history.
- The config is read from the caller's working directory only, never from `<dir>`; `--only`, `--phase` and the budget select from it as before.
- A `<dir>` that does not exist or is a file is refused before anything runs: `gate: --root <dir> is not a directory`, quoting the argument as given.
- Every check gets `TRELLIS_GATE_ROOT` and `TRELLIS_GATE_JUDGE` (absolute paths; without `--root` both are the working directory); values of the same name already in the environment are replaced.
- `trellis hook stop` reads `stop.next` through the same config reader as `gate run`, so the two cannot disagree about which file is the config; its behaviour is unchanged.
- The `gate-run` feature map and driver, and `docs/architecture.md` ("Gate architecture"), describe the split.

## After merge

none

## Risks and deviations

- With `--root`, the `--changed` refusals about the base (a ref that does not resolve, no merge base) end in `in --root <dir>`, so a judging job sees which checkout needs the fetch (not asked for in the ticket; the texts without `--root` are unchanged).
- `TRELLIS_GATE_ROOT` and `TRELLIS_GATE_JUDGE` are absolute but not resolved through symlinks; a check comparing them with `pwd -P` should resolve both sides.
- An empty `--root ""` is refused with `gate: --root needs a directory` (not asked for in the ticket).
- Stage 0 refuses a root that is not a directory with its absolute path added; the product quotes only the argument, as the ticket asks, so the two messages differ on purpose.
- The ticket was tightened before start: added the proof that a judged tree's own config is never read, the proof that inherited variables are overridden, the shared config reader for the stop hook, and the feature maps whose covered files change.

## Untested until merge

none
