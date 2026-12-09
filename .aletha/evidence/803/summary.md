## Summary

The workflow `aletha gate workflow` prints (and `aletha init` will write) installs a uv or Poetry project's dependencies into an environment under the runner's temp directory, outside `pr/`, but its gate step did not know where. A static check that runs `uv run --no-sync ruff` or `poetry run ruff` in `pr/`, like the coming Python lint preset (#683), would have found no tools. Now the gate step gets the same settings as an `env:` block, so such a check reaches the tools the install put there. Repositories without uv or Poetry get the same file as before, byte for byte.

## Changes

- A uv root's gate step gets `env: UV_PROJECT_ENVIRONMENT: ${{ runner.temp }}/aletha-uv-venv`, the directory its `uv sync` writes.
- A Poetry root's gate step gets the three `POETRY_VIRTUALENVS_*` settings its install uses (`true`, `false`, `${{ runner.temp }}/aletha-poetry-venvs`).
- The install command and the gate step take these values from one constant each in `packages/core/src/gate-workflow.ts`, so they cannot drift apart.
- Roots without uv or Poetry (pip, Maven, Gradle, Cargo, Composer, Go, none) render the gate step without `env:`; no gate step ever holds a token.
- `docs/architecture/gate-workflow.md` says what the gate step's `env:` holds, that the publishing step stays the only step with a token, and what was tried: with these values `uv run --no-sync` (uv 0.13.7) and `poetry run` (Poetry 2.5.2) in `pr/` ran `ruff` from the install's environment and left `pr/` clean (no `.venv`, no `poetry.toml`), also next to a committed `pr/.venv` or a `poetry.toml` with `in-project = true`.
- Scope gained `packages/cli/src/gate/workflow.test.ts`: its check that no `judge` step besides setup-php has an `env` now expects the gate step's `env` to be exactly the uv and Poetry settings.

## After merge

none

## Risks and deviations

- The gate step's `POETRY_VIRTUALENVS_CREATE: true` means a `poetry run` in a static row creates an empty environment under `$RUNNER_TEMP` if the install did not run; that is outside `pr/` and finds no tool, the same as no environment.

## Untested until merge

- Nothing runs on GitHub Actions here: that Actions expands `${{ runner.temp }}` in a step's `env:` to the same directory as `$RUNNER_TEMP` in the install's shell is taken from GitHub's documentation of the `runner` context, not run.
