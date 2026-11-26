## Summary

`aletha ratchet` counted violations per file and rule, so a function or file that was already over a threshold could keep growing while its count stayed 1. The baseline can now also hold the measured value of every violation of the five ESLint threshold rules (`complexity`, `max-depth`, `max-params`, `max-lines-per-function`, `max-lines`), and `ratchet check` is red when one of them grows. A baseline in the old form (schema 1, counts only) stays valid and is judged as before, with a notice that names the command that writes the values. This repository's own `.aletha/baseline.json` and the vendored bundle are not changed: its gate holds counts only until the step under "After merge" is done.

## Changes

- A baseline of schema 2 holds, next to `counts`, the key `values`: per file and rule the numbers from ESLint's messages, sorted descending, one per count. `ratchet update --init` writes this form.
- `ratchet check` fails with a line such as `src/a.js: complexity value 14 > 13 allowed`, the ESLint message under it and a `fix:` line when a measured value is above its recorded one, also when the count did not change.
- `ratchet update` lowers recorded values (`lowered: src/a.js: complexity value 13 → 12`) and refuses a grown one as it refuses a grown count. A value below its record is reported in the existing `count(s) below it` clause until the baseline is lowered.
- `ratchet update --measure` turns a schema 1 baseline into schema 2. Without the flag a schema 1 baseline stays schema 1, and `check` on it prints a notice that names the flag before `ratchet ok:`.
- A message of one of the five rules whose number cannot be read is refused (`ratchet: cannot read the measured value of complexity in src/a.js:3: "Function 'run' is too complex."`), so a changed ESLint text cannot pass unmeasured.
- `ratchet check --base` with a ref also compares values when both baselines are schema 2, and refuses a schema 1 baseline over a schema 2 base, because the values would be dropped.
- A baseline whose `values` do not fit its `counts` is refused with the key path: a rule outside the five, a list that is not sorted descending, a list whose length differs from the count (a value without a count included), a threshold rule with a count and no values.
- The two patterns with which `tools/gate/checks/ratchet.mjs` reads the output (`OK`, `SLACK`) keep matching; a test holds them as literals and asserts them on the new output.

## After merge

- Nothing is needed for the merge itself. This repository's gate keeps judging by counts.
- After the next promote that carries this change (#469 or #401), write this repository's values once, from the repository root: `out="$(mktemp -d)/eslint.json"`, then `ALETHA_ESLINT_PLUGIN="$PWD/tools/vendor/eslint-plugin.mjs" node_modules/.bin/eslint --config eslint.config.ratchet.js --format json --output-file "$out" packages tools` (it exits 1 because violations exist), then `node tools/vendor/aletha.mjs ratchet update --eslint-json "$out" --baseline .aletha/baseline.json --measure`, then `pnpm exec prettier --write .aletha/baseline.json`, and commit `.aletha/baseline.json` in a PR. Do not run it before that promote: the bundle the gate runs today reads schema 1 only, and a schema 2 file would turn `main` red.

## Risks and deviations

- `--init` now writes schema 2 (the ticket asks for it). A project that runs an older `aletha` against a baseline created by a newer one gets `baseline invalid` at the key `schema`. Existing schema 1 baselines are not touched by `check` or by `update` without `--measure`.
- The ticket says `update --measure` on a schema 2 file "says that the file already holds values and exits 0"; the assignment also asks that `update --measure` on a tree where a value grew is refused. Both hold: on a schema 2 file the run prints `already holds measured values (schema 2)` and goes on as a plain `update`, which exits 0 unless a count or value grew.
- The failure summary keeps its wording and gets `, 1 measured value(s) above the baseline` at the end only when a value grew; the summary of `update` gets `, 1 measured value(s) lowered` only when one was lowered. Output for baselines without values is unchanged apart from the schema 1 notice.
- `--measure` together with `--admit-new-rules` is a usage error (not in the ticket): one run either admits rules or writes the values.
- Existing tests used the rule id `max-lines` with invented message texts; such a message is now refused as unreadable, so those tests use `max-statements` (a rule that is only counted).
- `packages/core/src/repo-signals.test.ts` was added to the ticket's Scope after #485 (PR #490) merged: its `ratchet-baseline` test used a schema 2 baseline as the example of one that breaks the schema, which this change makes valid. The signal itself is unchanged and right: it reads the baseline through `parseBaseline`, so a valid schema 1 or schema 2 baseline counts and a broken one of either schema does not. The test's invalid examples are now an unknown schema number, a value without a count, a threshold count without values and `values` in a schema 1 file; a schema 2 and a schema 1 baseline each have a positive case.
- The test on this repository's committed baseline checks that the product parses it and re-serializes the same data, not that it is schema 1, so it keeps passing after the step under "After merge"; proof P9 pins schema 1 for this PR.
- `check` in `packages/cli/src/ratchet/ratchet.ts` went from complexity 12 to 11 and is still the file's one counted violation, so this repository's baseline is unchanged.
- `@typescript-eslint/max-params` is a different rule id and stays counted only; this repository does not use it.
- Inside one file and rule the values are compared by position in the sorted list, which is what lets a renamed function keep its place: two functions of 13 and 11 may become 11 and 13. For the same reason, when the largest violation of a file is removed, a smaller one of the same rule in that file can grow up to the removed value in the same change (a file with complexities 30 and 11 may become one function of 30); `check` then reports a count below the baseline and `update` records the new list. The ticket specifies this comparison.
- `update` writes each list of values on one line; Prettier wraps a list longer than 100 characters, so a baseline with dozens of violations of one rule in one file needs `prettier --write` after `update`. The longest list this repository would get has 9 values.

## Untested until merge

- The tests and proofs ran on macOS only; no Linux runner ran them (no Actions minutes until 2026-12-01).
- The by-hand step under "After merge" was not run: it needs the promoted bundle, which this PR does not build.
