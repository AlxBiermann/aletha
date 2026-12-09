## Summary

Asked: `aletha init` on a uv, Poetry or pip repository should hold Python code to the ratchet's thresholds with ruff, through a small per-build-tool table that the Go, Java, Rust and PHP presets add rows to. Now `init` on such a root writes `.aletha/ratchet/ruff.toml` and a `ratchet` row that runs ruff from the repository's own environment into SARIF and judges it in baseline mode, next to ESLint when the root also has `package.json`. The next steps say how to add ruff as a development dependency before the baseline command.

## Changes

- New table `LINT_PRESET_ROWS` (`packages/core/src/lint-preset-rows.ts`): uv, Poetry and pip share the step `ruff` (`uv run --no-sync ruff`, `poetry run ruff`, `python -I -m ruff`, each `check --config .aletha/ratchet/ruff.toml --ignore-noqa --output-format sarif --output-file {reports}ruff.sarif --exit-zero .`), phase `static`, admission `pyproject.toml` and the lockfile (`requirements.txt` for pip). Other build tools have no row yet.
- `.aletha/ratchet/ruff.toml` selects only `C901` (complexity 10), `PLR0913` (4 parameters), `PLR1702` (depth 3, a preview rule, with `explicit-preview-rules`) and `PLR0915` (60 statements), and sets `respect-gitignore = false`, so a line in an unprotected `.gitignore` or `.ignore` cannot hide a tracked Python file. Ruff has no file-length rule and counts statements, not lines; `docs/architecture/init-gate.md` says both gaps and which folder names ruff's default `exclude` still skips (`.venv`, `dist`, `_build`, …).
- `init` and `aletha update` render the config also on a root without `package.json`, record it in `.aletha/installed.json`, and pass the step into the one `ratchet` row; rival Python lockfiles get no step. Without `package.json` the row admits new rules only on `.aletha/ratchet`, `pyproject.toml` and the lockfile, no longer also on npm files.
- The baseline next step exists on a Python root and names a pinned install: `uv add --dev ruff`, `poetry add --group dev ruff`, or for pip a line `ruff==<version>` in `requirements.txt`, then `python -I -m pip install -r requirements.txt`. The `ratchet` row's fix names the same install, so a repository that gets the preset through `aletha update` sees it on the red row; the gate step names `ratchet` red.
- The written `AGENTS.md` names the `update` and `admit` commands with the ruff step and the paths whose change admits a new rule (`.aletha/ratchet/`, `pyproject.toml`, the lockfile). Without this, its `update` command on a root with ESLint and ruff would run ESLint alone.
- `fixtures/sarif/ruff/` holds logs ruff 0.17.6 wrote with the preset's config for a probe file; a test judges them through `aletha ratchet`.

## After merge

none

## Risks and deviations

- Proof criterion P3 changed in the open: ruff 0.16 and later write the rule's name as the SARIF `ruleId`, not its code, so the counts are `ruff/complex-structure`, `ruff/too-many-arguments`, `ruff/too-many-nested-blocks` and `ruff/too-many-statements` (ruff 0.8 to 0.15 wrote `C901` and so on; checked locally). A repository that upgrades ruff across 0.16 sees the four rules as new; `admit` takes them in on the change that moves the lockfile.
- Two changes to the ticket's command, written into the issue: `{reports}ruff.sarif` instead of `{reports}/ruff.sarif` (`{reports}` already ends with a slash, #799), and `--ignore-noqa`, so a `# noqa` or `# ruff: ignore[…]` comment cannot hide a finding, as `noInlineConfig` does for ESLint.
- Scope grew by four files, added to the issue: `packages/cli/src/init/setup/agents-text.ts` (the `AGENTS.md` commands above), `docs/architecture/ratchet.md` (one sentence said the CLI passes no SARIF step yet), and, after the review, `packages/core/src/init-sarif-step.ts` and `packages/core/src/init-gate.ts` (#799's files: a step's optional `install` named in the row's fix, and no npm admission paths without ESLint).
- `respect-gitignore = false` means an untracked Python file outside the skipped folders (generated code, a scratch file) is counted on the machine that has it. The config skips ruff's default folders plus those the ESLint ratchet config skips (`build`, `out`, `coverage`, …, and `.aletha`), so the `build/lib` an in-tree `pip install .` leaves is not counted.
- The fixture logs were laid out by Prettier after ruff wrote them; their JSON is unchanged.

## Untested until merge

- Whether the pull-request workflow's static judge (`aletha/judge`) finds ruff where the `ratchet` row runs it was not run here: its install of the repository's dependencies decides that, and it is a separate ticket under #683. If ruff is missing there, the row is red with its fix ("a SARIF step (ruff) failed or wrote no log"), never green.
