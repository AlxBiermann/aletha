## Summary

The ticket asked that a Python repository's `judge` job sets up Python (and uv or Poetry) and
installs its dependencies without building anything. `aletha gate workflow --root` and
`aletha init` now give a uv root a pinned `astral-sh/setup-uv` step and a locked `uv sync` that
builds nothing, and a Poetry or pip root one pinned `actions/setup-python` step with Poetry's or
pip's binary-only install. Three checks against the action and tool sources changed the commands
the ticket named; the issue was edited in the open (see Risks and deviations).

## Changes

- uv root: `astral-sh/setup-uv` v10.4.2 with `working-directory: pr`, `enable-cache: false` and `add-problem-matchers: false`, then `UV_PROJECT_ENVIRONMENT="$RUNNER_TEMP/aletha-uv-venv" uv sync --locked --no-install-workspace --no-build` in `pr/`.
- Poetry and pip roots: one `actions/setup-python` v7.1.0 step, with `python-version-file: pr/.python-version` when the root has that file, else `python-version: 3.x`.
- Poetry root: `pipx install poetry==2.5.2 && POETRY_VIRTUALENVS_CREATE=true POETRY_VIRTUALENVS_IN_PROJECT=false POETRY_VIRTUALENVS_PATH="$RUNNER_TEMP/aletha-poetry-venvs" POETRY_INSTALLER_ONLY_BINARY=:all: POETRY_INSTALLER_NO_BINARY=:none: poetry install --no-root --no-directory --no-interaction`.
- pip root: `python -I -m pip install --only-binary :all: -r requirements.txt` with `requirements.txt`; no install for a `pyproject.toml` alone.
- A root with `package.json`, `uv.lock` and `poetry.lock` gets neither Python toolchain, from `gate workflow --root` or `aletha init`, just as it gets neither gate row.
- `docs/architecture/gate-workflow.md` explains the rows, why nothing is built, the Poetry pin, and the Python files a repository must protect. The feature map `gate-workflow` and its driver now cover a uv root, a Poetry root and two pip roots; `docs/architecture/init.md` and the `init` map say rival lockfiles' tools get no toolchain.

## After merge

none

## Risks and deviations

- **uv: `--no-install-workspace`, not `--no-install-project`.** Tried with uv 0.13.7: `uv sync --locked --no-install-project --no-build` ran a workspace member's `setup.py`, because uv builds workspace members even under `--no-build`. `--no-install-workspace` leaves all members out. Path, editable and Git dependencies are refused, and an outdated `uv.lock` is refused without being rewritten. P3's pattern changed to match; ship records this with `--criteria-changed`.
- **Python version from `.python-version` only.** setup-python v7.1.0 does not fail on a `.tool-versions` with no python line, or on a `pyproject.toml` with no range it can convert. Instead it falls back to the runner's system Python, and on Ubuntu 24.04 `pip install` there is refused (externally managed). So the row follows the #708 rule: `.python-version`, else `3.x`. A project whose `requires-python` leaves out the newest Python pins its version in `.python-version`. P2's claim text changed to match.
- **Poetry: `POETRY_INSTALLER_NO_BINARY=:none:` and `--no-directory` added.** Read in Poetry 2.5.2's `chooser.py` and tried: if a `poetry.toml` in the tree lists a package under `installer.no-binary`, Poetry builds that package's sdist even with `only-binary :all:`. Without `--no-directory`, Poetry builds path dependencies from the pull request's tree. Poetry 2.5.2 is on PyPI and is the newest release. `installer.only-binary` is a real setting that the environment overrides. An outdated `poetry.lock` fails the install instead of being rewritten.
- **What still gets built.** Poetry builds Git and URL dependencies that `poetry.lock` names, whatever its policy. pip builds what `requirements.txt` names as a path, an editable (`-e .`), a VCS URL or a `--no-binary` line, even with `--only-binary :all:` (tried with pip 26.3; such a build also writes `*.egg-info` into `pr/`). Neither tool can switch this off. The doc says so, and the files that name these dependencies are protected.
- **No environment in `pr/`.** uv and Poetry reuse an existing `pr/.venv` and start its `bin/python`, so a pull request that commits one would run code in `judge` (the reviewer reproduced this with uv 0.13.7 and Poetry 2.5.2). Both environments now live in `$RUNNER_TEMP`: `UV_PROJECT_ENVIRONMENT` for uv, and for Poetry `POETRY_VIRTUALENVS_CREATE=true`, `POETRY_VIRTUALENVS_IN_PROJECT=false` and `POETRY_VIRTUALENVS_PATH`, which outrank a `poetry.toml`. With a planted `.venv`, both installs then ignored it and succeeded. These variables belong to the install step only. The gate step's static phase runs no Python row (`pytest` is `exec`). A static check a repository adds itself that calls `uv run` uses `pr/.venv`, as it would without this file.
- **pip runs isolated (`-I`).** `python -m pip` in `pr/` puts `pr/` first on `sys.path`, so a `pip.py` the pull request adds would run instead of pip (the reviewer reproduced this, and so did I). With `-I` it does not. Tried: a root holding `json.py`, `sitecustomize.py`, `pip.py`, `typing.py` and similar files, plus a planted `.venv`, triggered none of them under the new uv, Poetry, `pipx install` and `python -I -m pip` commands.
- **Rival lockfiles.** Detection lists both tools for a root with `package.json`, `uv.lock` and `poetry.lock`. The stale lockfile's install would then fail `judge` before the gate, and the check runs would stay pending. Those tools are now left out, here and in `init`'s workflow, as `init` already leaves out their gate rows (#703). This change touches `packages/cli/src/gate/workflow.ts`, `packages/cli/src/init/setup/plan.ts`, `packages/cli/src/init/setup/run.test.ts`, `docs/architecture/init.md` and the `init` map. They were added to the issue's Scope during review, and `init` was driven again.
- **A project with dynamic dependencies fails the uv install.** If the project's own metadata is dynamic (`dynamic = ["dependencies"]` filled in by `setup.py`), `uv sync --locked --no-install-workspace --no-build` exits 2 instead of building it. It must declare its dependencies statically. A dynamic `version` alone works.
- **Tokens, caches, problem matchers.** setup-uv's `github-token` and setup-python's `token` are used only to download releases, and neither action writes them anywhere a later step reads. setup-python caches only when its `cache` input is set, and setup-uv's cache is off. setup-uv's Python problem matcher is off (`add-problem-matchers: false`, an input at the pin). setup-python registers one with no input to turn it off; the doc says so. The pip install writes into setup-python's interpreter, not into `pr/`.
- **Protected paths.** `packages/core/src/init-policy.ts` protects `.python-version`, `pyproject.toml`, `uv.lock`, `poetry.lock` and `requirements*.txt`. It does not protect `uv.toml` or `poetry.toml`, which these rows obey. Follow-up #730 adds them; it was not added here because it is outside this ticket's Scope.

## Untested until merge

Nothing here runs on GitHub Actions. The three commands ran locally on copies of the fixtures with uv 0.13.7, Poetry 2.5.2 and pip 26.3. The actions' behaviour comes from reading their source at the pinned commits, not from a workflow run.
