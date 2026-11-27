## Summary

The gate check `ratchet` now tells an agent how to fix what it found: a size or complexity violation is fixed by splitting the function or file, a plugin rule such as `aletha/no-imperative-timers` by the `Fix:` text printed under it, and a new rule enters the baseline only through a change to `eslint.config.ratchet.js` that you merge. The comment and tests of the check now say that test files get the plugin's `test` preset and no thresholds. Thirteen tests that failed in a plain copy of the repository (no `.git`) now build the git repositories they need, and the `verify-aletha` skill says that a whole gate in a copy needs `with-copy.mjs --git`.

## Changes

- `tools/gate/run.mjs` and `.aletha/gate.json`: the `ratchet` row's `fix:` line names the fix for each kind of offender (a count or a measured value above the allowed one: split; a plugin rule: its `Fix:` text), lowering the baseline after a fix, and that a new rule enters only through a human-merged change to `eslint.config.ratchet.js`. `pnpm gate` prints this line from `.aletha/gate.json` since #385, so both files change together.
- `tools/gate/checks/ratchet.mjs`: the header comment names the `test` preset for test files, the measured values of a schema 2 baseline (#510), and that `update` lowers them too; the stale sentence that a function over a threshold can still grow (#116) is gone. No code changed.
- `tools/gate/checks/ratchet.test.mjs`: the first test checks the new fix line and no longer runs the check on this checkout; the test-file test is renamed; two new cases show a timer and an `it.skip` in test files are red through the judging checkout's plugin bundle.
- `tools/identity/container.test.mjs`: the container tests use a launcher checkout of their own (a git repository holding copies of `.aletha/policy.json` and the Dockerfile); a new case shows a launcher checkout without `.git` is refused.
- `packages/cli/src/skills/lint.test.ts`: the `repositoryRoot` case runs on its own `git init` repository.
- `.agents/skills/verify-aletha/SKILL.md`: one Helpers bullet: a plain copy is no git repository; run a whole gate, or a row or test that reads git, in a `--git` copy.

## After merge

none

## Risks and deviations

- `.aletha/gate.json` was not in the ticket's Scope: `pnpm gate` takes the `fix:` text from it, not from `run.mjs`, and `tools/gate/gate-json.test.mjs` requires the two to match. I added it to Scope after `start`.
- On top of what the ticket asked, the fix line names "a count or a measured value above the allowed one". A function that grows past its recorded value already got the bundle's own `fix: an existing violation grew: …` line and the row's "split the function or file". This only names that case; the check behaves the same.
- `node tools/gate/checks/ratchet.mjs update` still accepts only `--init`, which is enough: with the schema 2 baseline, a plain `update` also lowers the measured values (the bundle prints `lowered: … value 13 → 12`). The wrapper's `OK` and `SLACK` patterns already fit the schema 2 output: a value below the baseline is counted in `count(s) below it`. Neither needed a change.

## Untested until merge

- The tests that this PR changes have run only on macOS, plain and with `CI=true` and the GitHub tokens unset. No Linux runner has run them, because GitHub Actions is off until 2026-12-01.
