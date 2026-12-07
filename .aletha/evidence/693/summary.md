## Summary

`aletha verify lint` refuses a generated `verify-<app>` skill that holds a file a protected path
would catch, because every PR touching that skill would then wait for a human. Since #692 the
policy `aletha init` writes also protects the build files of Maven, Gradle, Cargo, Python,
Composer and Go, so the lint now refuses those names in a skill too, at any depth and in any case.

## Changes

- Manifests, lockfiles and toolchain files (`pom.xml`, `build.gradle(.kts)`,
  `settings.gradle(.kts)`, `gradle.properties`, Gradle lockfiles, `Cargo.toml`, `Cargo.lock`,
  `rust-toolchain(.toml)`, `pyproject.toml`, `setup.py`, `setup.cfg`, `requirements*.txt`,
  `requirements*.in`, `uv.lock`, `poetry.lock`, `pdm.lock`, `Pipfile`, `Pipfile.lock`,
  `composer.json`, `composer.lock`, `go.mod`, `go.sum`, `go.work`, `go.work.sum`) are refused with
  the fix "the skill runs with the repo's own dependencies".
- The npm, Yarn and Bun lockfiles and Yarn's config (`package-lock.json`, `npm-shrinkwrap.json`,
  `yarn.lock`, `.yarnrc.yml`, `bun.lock`, `bun.lockb`) are refused the same way; the policy
  already protected them, the lint had missed them.
- Lint and compiler config (`clippy.toml`, `deny.toml`, `ruff.toml`, `.flake8`, `pylintrc`,
  `mypy.ini`, `pyrightconfig.json`, `.importlinter`, `phpstan*.neon*`, `psalm*.xml*`,
  `*phpcs.xml*`, `deptrac*.yaml`, `.golangci.*`, with their dotted variants) are refused with the
  fix "the skill is plain .mjs under the repo's own config".
- Folders and wrapper scripts of those builds (`.cargo/`, `gradle/`, `requirements/`, `mvnw`,
  `gradlew`) and names that only resemble them (`references/cargo.md`) stay allowed.
- The `verify-lint` feature's drive gained a case with `pyproject.toml`, `Cargo.lock` and
  `.golangci.yml`; both maps covering `verify-skill.ts` were driven again.

## After merge

none

## Risks and deviations

- Beyond the ticket's list, after the review: the npm, Yarn and Bun lockfiles, Yarn's config and
  `rust-toolchain(.toml)`, so the lint now refuses every file name `INITIAL_PROTECTED_PATHS`
  protects, as the comment above `FORBIDDEN_NAMES` says.
- The name list is a second copy of the file names in `INITIAL_PROTECTED_PATHS`, as the JS names
  already were: a name added there later needs adding here too.
- Criterion P2 names `features/composer.md` as an example; the test uses
  `references/composer.md`, because a `.md` under `features/` is a feature map and the lint asks
  for its driver. The name rule is the same at any depth.

## Untested until merge

none
