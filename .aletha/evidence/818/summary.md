## Summary

Use `fixtures/verify-generated/python-web/verify-reference-app/` to check the Python reference app in Chromium. The ticket asked for what the installed generator writes for a FastAPI app when a fresh agent follows it without earlier skills. All four features, `counter`, `todos`, `dark-mode` and the `health` route, have recorded passes. The generator now has a reference for uv-managed Python web apps, and on any web app it reads a list row without text as `""` instead of skipping it.

## Changes

- Copied only the fixture's tracked files into a fresh Git repository outside this checkout, installed it with `uv sync --frozen --no-install-workspace --no-build` and ran `aletha verify install` with this checkout's CLI. Then a fresh agent followed the generator and saw only that copy.
- The first cold run with the old generator left `/api/health` out as "an API rather than the web page". Its `doctor` also reported a missing `uv` as an outdated environment.
- Added `references/python.md` to the generator, and `SKILL.md` sends a root with a `pyproject.toml` there before the install runs. It covers the uv install with its flags and a `doctor` that finds `uv` and reads the exit of `--check`. It launches `.venv/bin/python` instead of a syncing `uv run`, and uses uvicorn's ready line on port 0. It also treats a route the server answers itself as a feature driven with `open` and a snapshot.
- Review showed the second run's `todos` driver passed with the app's empty-todo guard removed. Its row pattern came from `references/web.md` and skipped a list row without text. `web.md` now reads such a row as `""`.
- Generated the skill again from step one in a third clean copy and recorded all four features there. The committed folder matches that run's commit byte for byte across all 15 files. Its `todos` fails with the guard removed, and its `health` fails with the route removed.
- Added the new reference to the shared `GENERATOR_FILES` list. Updated the `verify-install` and `update` maps (seven generator files, `13 current`), "References by rule" in `docs/architecture/verify-skill.md`, and added a "Generated verify skill: Python" bullet to `docs/architecture/reference-fixtures.md`.

## After merge

none

## Risks and deviations

- Added three shared files to the ticket Scope: `packages/cli/src/testing/index.ts` for the `GENERATOR_FILES` entry, the `update` map for its count, and `docs/architecture/verify-skill.md` for the reference rule. No baseline changed.
- Review round 2 found two template limits outside what the cold runs measured. The `web.md` row pattern still skips a row with a state, a name or only children, and `python.md`'s launch advice for Poetry or PDM is untested. Both are filed as #1172 instead of a fourth regeneration.
- Each cold agent ran as `omp -p` started inside its scratch copy, with `aletha` available on PATH as a wrapper and the same brief. It was told to stay in that folder. Run 1 wrote one backup to `/tmp` and deleted it, and its output was not committed. Run 3 moved one `dist-info` folder only within its copy's `.venv` while testing `doctor`.
- `python.md` was measured on one FastAPI app with uv and uvicorn. For a `pyproject.toml` without `uv.lock`, it tells the agent to use that tool's own install and check; no cold run has tried that case.
- The browser drives run only locally. CI checks the run records and the stale-record refusal without installing the fixture. The installed run of the committed skill is in the issue's latest App comment: all four features pass, while `todos` without the guard, `health` without the route and `doctor` without `uv` each exit 1.
- The `health` driver cannot see the status code or content type. It compares the one JSON line Chromium shows, and the map's `Gotchas` says so.

## Untested until merge

none
