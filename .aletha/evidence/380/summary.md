## Summary

The ticket asked that the gate's ratchet judge this repo's test files with the `test` preset of our own ESLint plugin, the way #171 brought in the `node` preset. Test files now get only that preset's two rules, `trellis/no-flake-workarounds` and `trellis/no-imperative-timers`, from the promoted bundle `tools/vendor/eslint-plugin.mjs`, never from the plugin sources. For an agent this means: a new `it.skip`, `xit`, retry, runner sleep or `setTimeout` in a test file turns the gate red, with the file, the line and the rule's fix. The five timers that test files already have are admitted into `.trellis/baseline.json`, as the ticket's default says; no test was rewritten here.

## Changes

- `eslint.config.ratchet.js` no longer ignores vitest's test files (`packages/*/src/**/*.test.ts`, `tools/**/*.test.mjs`). The entry with the size and complexity thresholds and the `node` preset ignores them, and a new entry applies only `configs.test`'s rules to them: no thresholds, no `no-comments`. Test files now fall under the ratchet's `noInlineConfig` too, so an `eslint-disable` comment in one turns the ratchet red (none exists today).
- Measured on today's `main` (`4f15a26`, 113 test files; the ticket measured 111): no `trellis/no-flake-workarounds` report (the five `skipIf` calls have computed conditions, which the rule leaves alone by design) and five `trellis/no-imperative-timers` reports in three files, the same counts as the ticket.
- `node tools/gate/checks/ratchet.mjs update` printed `admitted: trellis/no-imperative-timers 5 count(s) in 3 file(s)`. The five admitted places: `packages/cli/src/correct/propose.test.ts` lines 383 and 392 (`setTimeout` polls), `packages/cli/src/gate/run.test.ts` lines 131 and 141 (`setTimeout` polls), `tools/identity/token-file.test.mjs` line 132 (`setImmediate`).
- This PR is the admission, and your merge of the protected `eslint.config.ratchet.js` is the approval: the baseline only grows together with a config change that you merge. It is the first real case of #283 (a PR that turns on a rule with existing violations admits them, judged by a `main` whose `ratchet.mjs` already passes `--admit-new-rules`); #283 stays open.
- `AGENTS.md`: the ratchet row now reads "No new size, complexity or `node` preset violation per file, no new `test` preset violation per test file; baseline only shrinks".
- `docs/architecture/ratchet.md` (file set, a bullet "The `test` preset (#380)" with the counts, the admission limits), `docs/architecture/eslint-plugin.md` and the feature maps `eslint-test-preset`, `eslint-plugin-bundle` and `ratchet` say that the ratchet applies the `test` preset to test files. Only the maps' text changed; `eslint-test-preset` and `eslint-plugin-bundle` were driven again and pass.

## After merge

- Decide on the four timers in `packages/`. Ticket #407 (Backlog) replaces them with a wait on the condition and lowers the baseline. To have it worked: `gh issue edit 407 --remove-label status:backlog --add-label status:ready`. To keep them admitted: nothing to do.

## Risks and deviations

- Admitted instead of fixed, the ticket's default while you have not decided. The `setImmediate` in `tools/identity/token-file.test.mjs` is under the protected `tools/` and is not part of #407.
- `trellis/no-flake-workarounds` has no count in the baseline, so it stays a new rule: a later PR that changes `eslint.config.ratchet.js` again could admit skips that arrive with it. Such a PR waits for you anyway.
- The ticket's Docs paragraph named `docs/architecture.md`; after #291 it was changed to `docs/architecture/ratchet.md` and `docs/architecture/eslint-plugin.md` before start, and the feature map `eslint-plugin-bundle` was added to Scope (its sentence said #380 would apply the preset). The review found the same stale description in the feature map `ratchet`; it was added to Scope and fixed. The index `docs/architecture.md` still lists the sections of `ratchet.md` without "The `test` preset": the index changes only when a section file is added or renamed.
- The header comment of `tools/gate/checks/ratchet.mjs` still names only the thresholds and the `node` preset, and a test name in `tools/gate/checks/ratchet.test.mjs` still says test files are skipped. Both are under the protected `tools/`, outside this ticket: #408 (Backlog) fixes them and adds a rejecting test.
- When a new skip or timer is found, the gate's generic `fix:` line still talks about splitting functions; the rule's own fix text sits above it. #310 tracks that line.

## Untested until merge

- The `gate` job on GitHub judging this PR with `main`'s `tools/` and bundle and passing `--admit-new-rules` (no Actions minutes until 2026-12-01). This branch changes nothing under `tools/`, so the local runs used the same judge code as `main`.
