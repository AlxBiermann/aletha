## Summary

Ticket #390 asked for three more built-in gate checks, so that the rows `corrections`, `skills` and `codeowners` of `.trellis/gate.json` can later run product commands instead of Stage 0's `tools/gate/run.mjs`. A gate config can now say `"use": "trellis/corrections"`, `"use": "trellis/skills"` or `"use": "trellis/codeowners"`. The CLI that runs the gate then runs `correct check`, `skills lint` or `gate codeowners --check` on the judged tree, and the check is green only when the command prints its success line. This repository's own `.trellis/gate.json` is not changed: the swaps are #396, #397 and #398, after the promote in #391.

## Changes

- Three new entries in `BUILTINS` (`packages/core/src/gate-config.ts`), with their result lines and default fix texts. The fixes for `corrections` and `skills` are Stage 0's texts; the fix for `codeowners` is `trellis gate codeowners --policy .trellis/policy.json > .github/CODEOWNERS`.
- Each one judges the tree the checks run in (the `--root` tree, if given). `correct check` gets that tree's queue as `--file`. `gate codeowners` reads that tree's `CODEOWNERS` and that tree's `.trellis/policy.json`, as Stage 0 does.
- When one of them is red, the report shows the command's output once. The runner drops `skills lint`'s count line and `gate codeowners`' own `  fix:` line, because the report's `✖`, `fix:` and `gate:` lines already say the same (`packages/cli/src/gate/run-exec.ts`).
- `autofix`, `files`, `changed` and `phase` are refused on these rows, as on every built-in. An unknown `use` now lists all five built-ins.
- Tests show that each one runs as `process.execPath` plus the running CLI entry, also under `--root`, and never a `trellis` or `node` from `PATH` or from the judged tree. Further tests cover exit 0 without the result line (red), `--root` judging only the judged tree, `codeowners` reading the judged tree's policy, and reports equal to Stage 0's except for the `codeowners: ` prefix and the fix line.
- New fixture `fixtures/gate/builtins-self-host.json`. The `gate-run` driver and feature map now drive and describe the three built-ins, and `docs/architecture/gate-runner.md` describes them.

## After merge

none

## Risks and deviations

- The ticket's table named `correct check`; the built-in runs `correct check --file .trellis/corrections.jsonl` so that it reads the judged tree's queue and not the queue at the git root around it. I changed the ticket before `start`.
- Scope gained `packages/cli/src/gate/run-exec.ts` before `start`, for leaving out the command's own count line and fix line.
- `trellis/skills` runs `skills lint` without a directory. A missing `.agents/skills` still passes, as in Stage 0, but the command reads the skills of the git root around the judged tree. In CI the judged tree is always its own checkout. A plain folder inside another repository would have that repository's skills linted instead; that is follow-up #435.
- `trellis/codeowners` still follows a symlinked `CODEOWNERS`, which Stage 0 refuses; that is #139.
- `trellis/skills` differs from Stage 0 in the six cases listed in `fixtures/skills/cases/README.md`. It is more lenient on folded and literal block-scalar descriptions, stricter on a ` #` comment after a plain value and on a duplicate key, and words a missing frontmatter and broken YAML differently. None of this repository's five skills uses these forms, and both checks pass on them today.

## Untested until merge

- The proofs and tests have only run on macOS. The Linux runner (`gate-exec`) has not run them, because Actions starts no jobs until 2026-12-01.
