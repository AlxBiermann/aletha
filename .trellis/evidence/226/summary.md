## Summary

Most tickets ended on a proof that ran the whole `pnpm gate`, so CI ran the test suite twice in
the `gate-exec` job (median 168 of 345 s) and `ship` ran it up to three times locally. Now
`node tools/evidence.mjs run` refuses a proof that runs the test suite on the checkout and names
the replacement; tickets end on `pnpm gate --phase static` and prove their own tests by path. What
you no longer see in a PR's Evidence section is a transcript of the whole test suite: the suite is
proven by the required check `gate-exec` (its exec gate step) alone, and the Evidence section shows
the static gate and the ticket's own tests.

## Changes

- `evidence.mjs run` refuses, before running anything and writing nothing, a proof that runs the gate's `test` check on this checkout (`pnpm gate` or `node tools/gate/run.mjs` with neither `--phase` nor `--only`, `--phase exec`, or an `--only` list with `test`) or vitest without a file filter, and names what to capture instead.
- Not refused: `pnpm gate --phase static`, an `--only` list without `test`, a gate with `--root`, a pnpm call with `-C`, `--dir`, `--filter` or `-r` (another directory or package), anything inside a `with-copy.mjs` command, tests run by path, and any proof that expects a non-zero exit.
- `rerun` and `rerun --check` do not apply the rule: proofs captured before this merges keep passing in `ship`, `gate` and `gate-exec`.
- The ticket template, the `groom-ticket` and `work-ticket` skills, the `main-red` issue CI files and one `AGENTS.md` rule row say: no proof runs the test suite; the last proof is `pnpm gate --phase static`.
- `docs/architecture.md` ("`gate-exec` time") explains why the static-gate proof is still worth having: the judging job `gate` runs `main`'s versions of the static checks, so the proof is the only place CI runs the branch's own.

## After merge

none

## Risks and deviations

- Open tickets that still name `pnpm gate` in a criterion are not edited in bulk: their agent captures the replacement the refusal names. That is no criteria change, because `coverage` compares proof ids and the frozen criteria text, not commands; the agent says so in its own summary.
- Beyond the ticket's first draft I tightened it before `start` to also refuse vitest run without a file filter (`pnpm exec vitest run --config vitest.config.ts`, also with only `-t "<name>"`). The rule knows the vitest flags that take a value, so it never refuses a command that names a path. Redirections (`2>&1`, `> out.txt`), launcher options (`pnpm -s`, `node --no-warnings`) and wrappers (`timeout`, `nice`, `env`, `time`) do not hide a suite run.
- Known limits: a command inside `bash -c '…'`, a double-quoted `"$(…)"`, backticks or a script file is not inspected; the lines of a heredoc body are read as commands, so a heredoc that writes `pnpm gate` into a file is refused. `pnpm -C . gate` counts as another directory and is accepted. The goal text of the ticket says `$(…)`: an unquoted `$(…)` is inspected. `pnpm test` is not refused: this repo has no `test` script, so it fails before any test runs.
- Until #229 merges, the judging job `gate` does not apply the rule: a bundle captured with older tools, or edited by hand, still makes `gate-exec` run the suite twice.

## Untested until merge

The new wording of the `main-red` issue only shows when `main` goes red. A unit test rebuilds that issue body from `gate.yml` and checks that it passes ticket lint.
