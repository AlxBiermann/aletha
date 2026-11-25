## Summary

The product gate (`trellis gate run`) can now run one half of its checks, as Stage 0 already does for CI: the `static` checks, which only read the repository, or the `exec` checks, which run its code (like tests). A check in `.trellis/gate.json` says which it is with `"phase": "static"` or `"phase": "exec"`; a check that says nothing counts as `exec`, so a check nobody classified never runs in the job that judges a pull request without executing its code. This is the second step towards this repo's CI judging with the product instead of the Stage 0 scripts (#25). Without `--phase` everything runs exactly as before, also in the stop hook.

## Changes

- A `run` check in `.trellis/gate.json` takes an optional `phase`, `static` or `exec`; any other value is refused naming the key, for example `checks.1.phase: must be one of static, exec`.
- A check without `phase` counts as `exec`; built-in checks (`use`) are always `static` and refuse a `phase` key.
- `trellis gate run --phase static` (or `exec`) runs only the checks of that phase, in file order; combined with `--only` it runs the checks both select.
- A selection that leaves no check is refused before anything runs, for example `--phase static with --only selects no check (executes is exec, undeclared is exec)`, also without `--only`, so a judging job that ran nothing cannot pass.
- An unknown phase is refused: `unknown phase "later"; valid: static, exec`.
- With `--changed` and the time budget, only the selected checks count: skipping by changed files and the budget apply to them alone.

## After merge

none

## Risks and deviations

- I tightened the ticket before `start`: a phase that selects no check is refused even without `--only`, the combinations with `--changed` and the budget are stated, and a proof (P8) shows the comparison test with Stage 0 covers a phase run. I removed `.trellis/baseline.json` from Scope because it holds no entry for the files this ticket changes and `start` refused its overlap with #190.
- Decided without asking: without `--only`, an empty selection is refused in the product's own words (`--phase exec selects no check (feature-map is static)`); Stage 0 would print its `--only` sentence with an empty list there, a case its fixed list of checks never reaches.
- Nothing in this repo's gate uses the new flag yet; `trellis hook stop` passes no phase and is unchanged.

## Untested until merge

none
