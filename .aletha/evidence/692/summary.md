## Summary

`aletha init` writes a first `.aletha/policy.json` whose protected paths covered only JavaScript and
TypeScript. In a repository with a Java, Rust, Python, PHP or Go part, an agent could change that
part's build file, lockfile or linter config without the code owner. From now on, the policy `init`
plans also protects the manifests, lockfiles and lint and compiler config of Maven, Gradle, Cargo,
Python, Composer and Go, at the root and in every subfolder.

## Changes

- `INITIAL_PROTECTED_PATHS` gains 59 patterns: Maven and Gradle build files, wrappers and
  lockfiles, and what Gradle keeps in `gradle/` (version catalog, dependency verification, script
  plugins, init scripts); Cargo's manifest, lockfile and config, the Rust toolchain, clippy and
  cargo-deny; Python manifests and lockfiles (pip, pip-tools, uv, Poetry, PDM, Pipenv), ruff,
  flake8, pylint, mypy, pyright and import-linter; Composer, PHPStan, Psalm, PHP_CodeSniffer and
  deptrac; Go modules, workspaces and golangci-lint.
- Test-runner and formatter config of these languages stay with the agent (`phpunit.xml`,
  `pytest.ini`, `tox.ini`, `conftest.py`, `rustfmt.toml`), as vitest's and Prettier's do for
  JavaScript.
- `docs/architecture/init-policy.md` lists the new patterns and the rule that picks them.

## After merge

none

## Risks and deviations

- The ticket's goal named `gradle/**`. The change names what Gradle keeps there by convention
  instead (wrapper, version catalog, dependency verification, script plugins, init scripts), so a
  source package named `gradle` (`src/main/java/com/acme/gradle/…`) stays with the agent. The test
  pins both sides.
- Beyond the goal's list, after the review: Gradle's lockfiles, pip-tools inputs and the
  `requirements/` folder, flake8 and pylint config. Not on the list yet, left to the stack packs:
  Gradle build logic in `buildSrc/` and `build-logic/`, and Java's linter config (#685).
- Matching ignores case, so `**/requirements*.txt` also protects a prose file such as
  `docs/Requirements.txt`: one more human merge, never a weaker gate.
- Only repositories that run `aletha init` from now on get the longer list; existing ones keep
  theirs until `aletha update` (#581) exists or they add the patterns themselves. This repository
  holds none of these files, so its own policy does not change.

## Untested until merge

none
