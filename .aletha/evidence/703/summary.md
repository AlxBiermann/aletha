## Summary

The ticket asked that the first `.aletha/gate.json` written by `aletha init` gets a default check row for each detected build tool, and that the planner can plan a gate without the ESLint ratchet. Now `aletha init` on a root with `package.json` and a build manifest (for example `pom.xml` with `mvnw`) writes a row such as `maven-verify` running `./mvnw -B verify`, after the package-script rows and before `ratchet`. A root without `package.json` is still refused, as before.

## Changes

- `initialGateConfig` takes the build tools' rows as `buildChecks` (`{ id, run }` each) and puts them, phase `exec`, after the script rows and before `ratchet`.
- Without `eslint` the planned gate has no `ratchet` row; callers that pass `eslint` get the same gate as before.
- A build row whose `id` or `run` is blank or more than one line, or whose `id` repeats another row's, is refused with an `InitGateError` naming the key (`buildChecks.<index>.id` or `.run`).
- The `BUILD_TOOLS` table holds each tool's default row: `maven-verify`, `gradle-check`, `cargo-test`, `pytest`, `phpunit`, `go-test`. A wrapper at the root (`mvnw`, `gradlew`) or `Cargo.lock` changes the run command.
- `aletha init` writes these rows into the planned `.aletha/gate.json`. No build tool gets a ratchet row; that is left to the stack packs (#683 to #687).
- `docs/architecture/init-gate.md`, `docs/architecture/init.md` and the feature maps `init-detect` and `init` describe the rows. The `init` driver now checks the mixed fixture's gate rows.

## After merge

none

## Risks and deviations

- A root with `package.json` plus both `uv.lock` and `poetry.lock` next to `pyproject.toml` was set up before. Now `init` refuses it: both tools get a `pytest` row, and the planner refuses the repeated id (`init: .aletha/gate.json: buildChecks.<index>.id: "pytest" repeats the id of another row`, nothing written). The fix is to delete the stale lockfile, and `docs/architecture/init.md` says so. The line names the key, as the ticket asks, but it does not name the lockfiles.
- `packages/core/src/init-detect.ts` now has exactly 400 counted lines, the ratchet's `max-lines` limit. The next addition there must move code out of the file first.
- `packages/cli/src/init/setup/inputs.ts` is in Scope but did not change: `planGateConfig` reads the rows from the detection it already gets.

## Untested until merge

none
