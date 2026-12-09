## Summary

A Python repository that configures mypy with `mypy.ini` or `.mypy.ini` at its root now gets a `mypy` row in the first `.aletha/gate.json` that `aletha init` writes (and `aletha update` renders), right after its build tool's `pytest` row. The row runs mypy from the project's own environment (uv, Poetry or pip), and when it is red its `fix` says how to install mypy at a pinned version. This adds the second per-build-tool table, `packages/core/src/config-rows.ts`, which the import-linter, depguard, cargo-deny, Psalm and deptrac tickets add their rows to.

## Changes

- `init` on a uv root with `mypy.ini` or `.mypy.ini` writes `{"id":"mypy","run":"uv run --no-sync mypy --no-incremental ."}`; Poetry gets `poetry run mypy --no-incremental .`, pip gets `python -I -m mypy --no-incremental .`. All are phase `exec`.
- The row's `fix` names the pinned install: `uv add --dev mypy` (pinned in `uv.lock`) then `uv sync`, `poetry add --group dev mypy`, or a `mypy==<version>` line in `requirements.txt`.
- `--no-incremental` makes mypy ignore its cache. Checked by hand: when a file's size and time matched a cache entry, mypy took the file as already checked and missed a new type error.
- A root that configures mypy only in `pyproject.toml` (`[tool.mypy]`) or `setup.cfg`, a root without a Python build tool, and a root with rival Python lockfiles get no row. `docs/architecture/init-gate.md` explains how to add the row by hand.
- A build row in `initialGateConfig` can now carry a one-line `fix` (`packages/core/src/init-gate.ts`, added to the ticket's Scope openly). A blank or multi-line `fix` is refused as `buildChecks.<index>.fix`.

## After merge

none

## Risks and deviations

- The row is pass or fail, with no baseline, because mypy writes no SARIF. If a repository already has type errors, the row is red from the start. A new `# type: ignore` or `# mypy: ignore-errors` comment in a source file hides errors and the row stays green, because source files are not protected. mypy's config files (`mypy.ini`, `.mypy.ini`, `pyproject.toml`, `setup.cfg`) are protected by the policy `init` writes.
- The commands differ from the ticket's first draft (`uv run mypy .`). `--no-sync` keeps the gate from building the project or rewriting `uv.lock`, the same as the ruff step does. `--no-incremental` closes the cache hole above. The issue's Goal and Scope were edited to match; the proof criteria are unchanged.
- The rows are phase `exec`, so the PR workflow's static judge does not run them. The local gate and the pre-push gate do.
- If `mypy.ini` cannot be parsed, mypy does not stop: it prints the parse error and falls back to the next config file (`.mypy.ini`, then `[tool.mypy]` in `pyproject.toml`, then `setup.cfg`). All of these files are protected.
- `mypy .` overrides the `files`, `packages` and `modules` settings in the config. A repository that limits mypy to `src`, has two `conftest.py` files in folders without `__init__.py`, or keeps a `venv/` folder at the root gets a red row from the start. The fix is an `exclude` in the protected config, or a `run` edited by hand in `.aletha/gate.json`.
- The scope now also includes `packages/core/src/init-gate.test.ts` (refusal tests for `fix`) and `.agents/skills/verify-aletha/drivers/update.mjs` (an `update` case for the `mypy` row), added after review.

## Untested until merge

- I ran the row by hand against a real mypy 2.4.1 on macOS, in a `uv init` project with `uv add --dev mypy` and `aletha gate run --only mypy`. The results: green on clean code; red on a type error; green when `# type: ignore` was added (the limit above); red with the `fix` when `.venv` was missing; red with `There are no .py[i] files` when the project had no Python files. `python -I -m mypy` was checked in a venv the same way. The Poetry command was not run, because Poetry is not installed here. The proofs check the written rows and do not install mypy.
