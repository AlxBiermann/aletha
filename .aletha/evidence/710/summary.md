## Summary

The ticket asked that a Python repository's `judge` job sets up Python (and uv or Poetry) and
installs its dependencies without building anything. `aletha gate workflow --root` and
`aletha init` now give a uv root a pinned `astral-sh/setup-uv` step and a locked `uv sync` that
builds nothing, and a Poetry or pip root one pinned `actions/setup-python` step with Poetry's or
pip's binary-only install. Three checks against the action and tool sources changed the commands
the ticket named; the issue was edited in the open (see Risks and deviations).

## Changes

- uv root: `astral-sh/setup-uv` v10.4.2 with `working-directory: pr` and `enable-cache: false`, then `uv sync --locked --no-install-workspace --no-build` in `pr/`.
- Poetry and pip roots: one `actions/setup-python` v7.1.0 step, with `python-version-file: pr/.python-version` when the root has that file, else `python-version: 3.x`.
- Poetry root: `pipx install poetry==2.5.2 && POETRY_INSTALLER_ONLY_BINARY=:all: POETRY_INSTALLER_NO_BINARY=:none: poetry install --no-root --no-directory --no-interaction`.
- pip root: `python -m pip install --only-binary :all: -r requirements.txt` with `requirements.txt`; no install for a `pyproject.toml` alone.
- `docs/architecture/gate-workflow.md` explains the rows, why nothing is built, the Poetry pin, and the Python files a repository must protect. The feature map `gate-workflow` and its driver now cover a uv root and two pip roots.

## After merge

none

## Risks and deviations

- **uv: `--no-install-workspace`, not `--no-install-project`.** Tried with uv 0.13.7: `uv sync --locked --no-install-project --no-build` ran a workspace member's `setup.py`, because uv builds workspace members even under `--no-build`. `--no-install-workspace` leaves all members out. Path, editable and Git dependencies are refused, and an outdated `uv.lock` is refused without being rewritten. P3's pattern changed to match; ship records this with `--criteria-changed`.
- **Python version from `.python-version` only.** setup-python v7.1.0 does not fail on a `.tool-versions` with no python line, or on a `pyproject.toml` with no range it can convert. Instead it falls back to the runner's system Python, and on Ubuntu 24.04 `pip install` there is refused (externally managed). So the row follows the #708 rule: `.python-version`, else `3.x`. A project whose `requires-python` leaves out the newest Python pins its version in `.python-version`. P2's claim text changed to match.
- **Poetry: `POETRY_INSTALLER_NO_BINARY=:none:` and `--no-directory` added.** Read in Poetry 2.5.2's `chooser.py` and tried: if a `poetry.toml` in the tree lists a package under `installer.no-binary`, Poetry builds that package's sdist even with `only-binary :all:`. Without `--no-directory`, Poetry builds path dependencies from the pull request's tree. Poetry 2.5.2 is on PyPI and is the newest release. `installer.only-binary` is a real setting that the environment overrides. An outdated `poetry.lock` fails the install instead of being rewritten.
- **What still gets built.** Poetry builds Git and URL dependencies that `poetry.lock` names, whatever its policy. pip builds what `requirements.txt` names as a path, an editable (`-e .`), a VCS URL or a `--no-binary` line, even with `--only-binary :all:` (tried with pip 26.3; such a build also writes `*.egg-info` into `pr/`). Neither tool can switch this off. The doc says so, and the files that name these dependencies are protected.
- **Tokens, caches, `pr/`.** setup-uv's `github-token` and setup-python's `token` are used only to download releases, and neither action writes them anywhere a later step reads. setup-python caches only when its `cache` input is set. setup-uv's cache is off. Neither venv counts as a change: uv's `pr/.venv` and Poetry's in-project venv each hold a `.gitignore` of `*`. The pip install writes into setup-python's interpreter, not into `pr/`.
- **Protected paths.** `packages/core/src/init-policy.ts` protects `.python-version`, `pyproject.toml`, `uv.lock`, `poetry.lock` and `requirements*.txt`. It does not protect `uv.toml` or `poetry.toml`, which these rows obey. Follow-up #730 adds them; it was not added here because it is outside this ticket's Scope.
- With `package.json`, a root that has both `uv.lock` and `poetry.lock` gets both rows, because detection lists both. The rival-lockfile test changed to expect this.

## Untested until merge

Nothing here runs on GitHub Actions. The three commands ran locally on copies of the fixtures with uv 0.13.7, Poetry 2.5.2 and pip 26.3. The actions' behaviour comes from reading their source at the pinned commits, not from a workflow run.
