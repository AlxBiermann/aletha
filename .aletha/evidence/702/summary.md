## Summary

Asked: `aletha init detect` should recognise the build tools of non-JS ecosystems by the names of
a root's entries, and stop refusing a root without `package.json` that holds one of them. Now
`init detect` prints a sixth line, `build tools:`, listing Maven, Gradle, Cargo, uv, Poetry, pip,
Composer and Go with the file each rests on. A root without `package.json` prints
`stack: none (no package.json)` instead of a guessed `npm`. `aletha init` itself still sets up only
roots with `package.json`: on a Cargo-only root it prints the six lines and refuses, writing
nothing.

## Changes

- `init detect` prints `build tools: …` after `typescript`, by name with their files in brackets,
  or `build tools: none`; the tools come from a new table `BUILD_TOOLS` in
  `packages/core/src/init-detect.ts`, built the same way as `PACKAGE_MANAGERS`.
- A root without `package.json` but with a build manifest is detected: `stack: none (no
  package.json)`, `package manager: none (no package.json)`, `typescript: no`.
- A root with neither `package.json` nor a build manifest is refused, and the message names every
  manifest init knows (this replaces the old `no package.json at the root` message of
  `init detect`).
- `uv.lock` next to `poetry.lock` is refused, naming both files: delete the stale one.
- `aletha init` on a root without `package.json` prints the six detection lines, then
  `init: no package.json at the root: init detects the build tools above but does not set them up
  yet; …`, exit 1, nothing written. A root with both `package.json` and a build manifest is set up
  as before.
- New fixtures under `fixtures/init/detect/` (`cargo`, `mixed`, `two-python-locks`, `no-manifest`),
  docs in `docs/architecture/init.md` and the feature maps `init-detect` and `init` with their
  drivers.

## After merge

none

## Risks and deviations

- `README.md` was not in the ticket's Scope; its sentence saying that `init detect` prints five
  lines would have been wrong, so it now names six, `build tools:` among them.
- The `uv.lock`/`poetry.lock` refusal counts only next to a `pyproject.toml`, like the Python rows
  themselves; without `pyproject.toml` the lockfiles show no tool.
- Several build tools print sorted by name (`gradle, maven`), as the ticket's example and the
  `harness` line do; the table is still checked in its own order (it decides `pip` after `uv` and
  `poetry`).

## Untested until merge

none
