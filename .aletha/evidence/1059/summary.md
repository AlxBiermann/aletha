## Summary

A tracked consumer repository can now write the one baseline its owner reviewed for a config or pin upgrade. After committing just the approved edits and proposal deletion, run `aletha ratchet update --apply-upgrade refs/remotes/origin/main` with fresh lint reports from all phases, then commit `.aletha/baseline.json`. The command runs no linters, installs nothing and does not change Git state.

## Changes

- The writer uses the same protected approval and committed tree checks as `ratchet check --reviewed-upgrade`. A branch cannot supply its own approval.
- Counts and sorted measurements must match the complete reviewed result. The command lists the reason, additions, extra measurements and reductions, and preserves cleared rules.
- A successful write replaces only the default baseline in one rename. A scratch collision fails without touching the other file. A clean committed rerun checks the reports again and leaves the target untouched.
- The ratchet drive now writes the reviewed target, checks both phases and rejects replay and later growth. Ordinary admission rules, generated gates and `aletha update` stay unchanged.

## After merge

none

## Risks and deviations

- Missing clean tools and stale clean reports look the same as no findings. Before merge each trusted phase must regenerate its own reports and run its own check. The writer does not choose allowed paths or phases.
- The merged check kept its scratch setup inline. Added `packages/cli/src/ratchet/reviewed-upgrade.test.ts` to Scope for extraction, then moved the scoped helper to `packages/cli/src/testing/ratchet-upgrade-fixture.ts` through `packages/cli/src/testing/index.ts` because the gate treats helpers under `ratchet/` as production code. All existing assertions remain.

## Untested until merge

none
