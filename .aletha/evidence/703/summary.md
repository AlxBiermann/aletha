## Summary

The ticket asked that the first `.aletha/gate.json` written by `aletha init` gets a default check row for each detected build tool, and that the planner can plan a gate without the ESLint ratchet. Now `aletha init` on a root with `package.json` and a build manifest (for example `pom.xml` with `mvnw`) writes a row such as `maven-verify` running `./mvnw -B verify`, after the package-script rows and before `ratchet`. A root without `package.json` is still refused, as before.

## Changes

- `initialGateConfig` takes the build tools' rows as `buildChecks` (`{ id, run }` each) and puts them, phase `exec`, after the script rows and before `ratchet`.
- Without `eslint` the planned gate has no `ratchet` row; callers that pass `eslint` get the same gate as before.
- A build row is refused with an `InitGateError` naming the key (`buildChecks.<index>.id` or `.run`) when its `id` or `run` is blank or more than one line, when its `id` is not kebab-case (the same rule `parseGateConfig` applies, now exported from `gate-config.ts` as `CHECK_ID`), or when its `id` repeats another row's.
- Each build tool's default row is `maven-verify`, `gradle-check`, `cargo-test`, `pytest`, `phpunit` or `go-test`. A wrapper at the root (`mvnw`, `gradlew`) or `Cargo.lock` changes the run command. The rows live in the new `packages/core/src/build-tool-rows.ts`, keyed by the names of `BUILD_TOOLS`; `init-detect.ts` was at its size limit.
- A root with `package.json` and both `uv.lock` and `poetry.lock` next to `pyproject.toml` is still set up. Neither tool gets a row, and `init` prints a next step naming `uv.lock (uv)` and `poetry.lock (poetry)`: delete the stale one, then add the remaining tool's test row.
- `docs/architecture/init-gate.md`, `docs/architecture/init.md` and the feature maps `init-detect`, `init` and `gate-run` describe it. The `init` driver now checks the mixed fixture's gate rows, including the rival lockfiles.

## After merge

none

## Risks and deviations

- Files added to the ticket's Scope during review: `packages/core/src/build-tool-rows.ts`, `packages/core/src/gate-config.ts`, `packages/cli/src/init/setup/steps.ts` and `.agents/skills/verify-aletha/features/gate-run.md`, the map that covers `gate-config.ts`.
- `packages/cli/src/init/setup/inputs.ts` is in Scope but did not change: `planGateConfig` reads the rows from the detection it already gets.

## Untested until merge

none
