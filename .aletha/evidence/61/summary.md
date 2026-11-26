## Summary

Three fixes to Stage 0's `tools/evidence.mjs`, folded from #61, #91 and #414. The CI steps `Re-run evidence` and `Proof criteria coverage` now fail when their command exits 0 without its result line, as the gate steps already do. `node tools/evidence.mjs run` refuses a repeated `--expect-output` (or `--expect-exit`) instead of silently keeping the last one. A proof command no longer sees any GitHub token variable, `GIT_CONFIG_PARAMETERS`, `SSH_AUTH_SOCK` or the owner's `gh` login, in Stage 0 and in the product alike.

## Changes

- `node tools/evidence.mjs rerun --check` ends with `evidence: <n> proofs pass, <m> fail` on a ticket branch; off one it keeps `evidence: not an agent/<N>-… branch, nothing to re-run`. The product's `aletha evidence rerun --check` prints the same count line, because a shared test pins both to the same output.
- `.github/workflows/gate.yml`: both steps tee the output and fail with `::error::… exited 0 without its result line` unless the last line matches the pattern the step holds in `line='…'`. `ticket.mjs coverage` already ended with a stable line and is unchanged; its test and the evidence test read the pattern from `gate.yml` and check their lines against it.
- `node tools/evidence.mjs run … --expect-output A --expect-output B -- …` exits 1 with a usage error that says to join the patterns with `[\s\S]*`; the usage text, the `work-ticket` skill and `docs/architecture/evidence.md` say so.
- Both `proofEnv`s (`tools/evidence.mjs`, `packages/cli/src/evidence/proof.ts`) drop every name matching the launcher's `TOKEN_VAR` (`/^(GH|GITHUB)_\w*TOKEN$/`), `GIT_CONFIG_PARAMETERS` and `SSH_AUTH_SOCK`, and set `GH_CONFIG_DIR=/dev/null/aletha-gh-config`. Both tests read one table of cases, `fixtures/evidence/proof-env-cases.json`.
- `.aletha/baseline.json` lowered: the split of the flag parsing removed the one complexity violation of `tools/evidence.mjs`.

## After merge

none

## Risks and deviations

- `gh` inside a proof now refuses to start (`failed to read configuration: … not a directory`), also for offline calls such as `gh --version`. No committed proof of a current branch calls the real `gh`; proofs must not reach GitHub anyway.
- Scope changed before `start`: `tools/ticket/commands/coverage.mjs` and `tools/lib/evidence-bundle.mjs` dropped (no change needed), the product's `packages/cli/src/evidence/index.ts`, `evidence.test.ts` and `rerun-cases.test.ts` added (the shared test pins Stage 0's and the product's `rerun --check` output to each other). P3 got its exact command; P7's `GIT_CONFIG_PARAMETERS=x` was replaced by a valid value, because `x` makes git itself fail before any proof runs.
- The product's `aletha evidence run` still keeps the last of a repeated `--expect-output` without a word (`packages/cli/src/evidence/args.ts`); this ticket is Stage 0 only.
- Two `node tools/evidence.mjs run` calls at the same time still lose a run: `run` reads `evidence.json`, runs the proof and writes the whole file back, not atomically and without a lock, so the later writer drops the earlier one's run. This change does not touch how the bundle is written.

## Untested until merge

- The two changed CI steps run only on GitHub Actions (bash, `RUNNER_TEMP`, `tee`); P3 runs the `Re-run evidence` step's script locally against an empty `tools/evidence.mjs`, and `tools/ci/workflows.test.mjs` parses the workflow, but no Actions run has executed them.
