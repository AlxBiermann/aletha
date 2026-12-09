## Summary

Local mode keeps a repository's Aletha files in its local folder (`~/.aletha/<repo>/`), not in
the repository. Until now `aletha gate run` only looked for `.aletha/gate.json` in the working
directory, so a repository in local mode had no gate. Now `aletha gate run`, started anywhere in
such a repository, uses the local folder's gate config and checks the repository's files. A
repository with its own `.aletha/` folder, and every run with `--root` or `--config`, behaves
exactly as before.

## Changes

- `aletha gate run` without `--root` and `--config` in a repository in local mode: the local folder
  judges (its gate config and policy), the checks run in the repository's top folder, and they get
  `ALETHA_GATE_JUDGE` (local folder) and `ALETHA_GATE_ROOT` (repository).
- `--fix` works in local mode; it stays refused with an explicit `--root`.
- The built-in rows `corrections`, `skills` and `feature-map` check the local folder's correction
  queue, skills and feature maps, and name those files by their full path.
- `aletha map lint` gets `--root <dir>`: lint the feature maps under another folder.
- `aletha map drift` refuses local mode with one line that says why (the maps are not in git), so
  a `map-drift` row in a local gate config is red with that line.
- A relative `ALETHA_HOME` is refused by `gate run` with one line before anything runs.

## After merge

none

## Risks and deviations

- The ticket names no driver change for `map lint --root` and the `map drift` refusal (only
  `gate-run.mjs` is in Scope); both are covered by the new tests in
  `packages/cli/src/map/local.test.ts`, and the `map-lint` and `map-drift` feature maps describe
  them.
- In local mode the `skills` row runs `skills lint` without `--root` (its local-mode default from
  #927, which reads the local folder and prints absolute paths) rather than
  `skills lint --root <local folder>`, which would print paths that look like the repository's.
- `gate run` without `--config` now asks git once for the work tree's top folder, to find out
  whether the repository is in local mode.

## Untested until merge

none
