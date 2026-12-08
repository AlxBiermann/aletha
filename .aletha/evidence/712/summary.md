## Summary

You asked that `aletha init` write the pull-request workflow with the toolchain of the build tools it detects. It now does. The workflow it writes to `.github/workflows/aletha.yml` sets up Java for Maven or Gradle and Rust for Cargo, and fetches the Cargo crates, exactly as `aletha gate workflow --root .` prints it. Without a GitHub workflow, the printed `gate workflow` next step adds `--root .` when the root has build tools. A repository with only JavaScript gets the same file as before, byte for byte.

## Changes

- `init` passes the detected build tools (rival ones included) and the names at the root to the workflow renderer. This works with and without `package.json`.
- On a root with `package.json` and `pom.xml`, the judging job runs `actions/setup-node`, then `actions/setup-java`, then the npm installs.
- On a Cargo root without `package.json`, the workflow sets up Rust and runs `cargo fetch --locked` (when `Cargo.lock` is there). It has no npm install. A second run keeps the file.
- The `gate workflow` next step ends in `--root .` when the root has build tools, so running it prints the same text `init` would have written.
- `docs/architecture/init.md`, the `init` feature map and its driver now describe this. The driver checks a Cargo root (with `Cargo.lock`) against `gate workflow --root .`.

## After merge

none

## Risks and deviations

- `packages/cli/src/init/setup/run.ts` was not in the ticket's Scope. It needed a one-line change to pass the root's entry names to the inputs, so I added it to the issue's Scope.
- The driver's Cargo copy now has a `Cargo.lock`, so its expected gate row is now `cargo test --locked`.

## Untested until merge

none
