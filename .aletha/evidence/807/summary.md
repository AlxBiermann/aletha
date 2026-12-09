## Summary

A Python repository that writes its package boundaries as import-linter contracts in `.importlinter` at its root now gets an `import-linter` row in the first `.aletha/gate.json` that `aletha init` writes (and `aletha update` renders). The row comes after the build tool's `pytest` row and the `mypy` row. It runs import-linter from the project's own environment (uv, Poetry or pip). A broken contract makes the row red. Its `fix` says how to install import-linter at a pinned version, and that the import is what gets fixed: changing a contract means changing `.importlinter`, a protected file.

## Changes

- `init` on a uv root with `.importlinter` writes `{"id":"import-linter","run":"uv run --no-sync lint-imports --config .importlinter --no-cache"}`. Poetry gets `poetry run lint-imports --config .importlinter --no-cache`, and pip gets `lint-imports --config .importlinter --no-cache`. All run in phase `exec`.
- The row's `fix` names the pinned install: `uv add --dev import-linter` (pinned in `uv.lock`) then `uv sync`, `poetry add --group dev import-linter`, or an `import-linter==<version>` line in `requirements.txt`.
- `--config .importlinter` makes the row check the file that added it. Without that option, import-linter reads an `[importlinter]` section in `setup.cfg` first.
- `--no-cache` turns off import-linter's cache. I checked by hand: with a cache entry whose file size and time matched, a new import across a contract was missed, and `--no-cache` reported it.
- These roots get no row: contracts only in `pyproject.toml` (`[tool.importlinter]`) or `setup.cfg`, no Python build tool, or rival Python lockfiles. `docs/architecture/init-gate.md` explains how to add the row by hand.
- The `update` driver now adds `mypy.ini` and then `.importlinter` to a uv root that `init` already set up. Before each file is added, it checks that nothing is behind.

## After merge

none

## Risks and deviations

- The row is pass or fail, with no baseline, because import-linter writes no SARIF. A contract the code already breaks makes the row red from the start.
- The row fails closed. Each of these exits 1, checked with import-linter 2.17: a `.importlinter` without a contract, an empty, deleted or unparseable one, a root package it cannot find, and a contract naming a module that does not exist. An `ignore_imports` line turns a broken contract green, but it lives in the protected `.importlinter`.
- import-linter 2.17 warns that `--config` is deprecated (`DeprecationWarning`). The positional form it suggests is refused by 2.16 and older, which the repositories this targets may have pinned. I checked `--config` with 2.0, 2.5 and 2.17. If a later release drops the option, the row goes red with a usage error until its `run` is edited.
- The commands differ from the ticket's first draft (`uv run lint-imports`). `--no-sync` matches the `mypy` row, and `--config` and `--no-cache` are explained above. import-linter has no `python -m importlinter`. pip's `lint-imports` console script does not put the root first on `sys.path`: an `importlinter/`, `grimp/` or `rich/` folder at the root changed nothing. The issue's Goal was edited to match; the proof criteria are unchanged.
- A `contract_types` entry in the config imports the repository's code, so the row is phase `exec` and the PR workflow's static judge does not run it.
- `uv run --no-sync` checks the environment as it is. A `src/` layout project that has not been installed with `uv sync` is red (`Could not find package`).
- I added `.agents/skills/verify-aletha/drivers/update.mjs` and `.agents/skills/verify-aletha/features/update.md` to the ticket's Scope for the `update` case.

## Untested until merge

- By hand with import-linter 2.17 on macOS, in a `uv init --lib` project with `uv add --dev import-linter`, `aletha init`, then `aletha gate run --only import-linter`: green on a kept contract; red with the `fix` once the import crossed the contract. The pip `lint-imports` was checked in a plain venv the same way. I did not run the Poetry command because Poetry is not installed here. The proofs check the written rows; they do not install import-linter.
