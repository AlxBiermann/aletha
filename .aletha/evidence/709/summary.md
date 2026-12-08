## Summary

The ticket asked the generated pull-request workflow to set up the Rust toolchain of a Cargo repository and fetch its crates. With `aletha gate workflow --root <dir>`, a root with `Cargo.toml` now gets one pinned `actions-rust-lang/setup-rust-toolchain` step right after Node 24. The step installs the toolchain that `rust-toolchain.toml` or `rust-toolchain` in the pull request names, else stable. When the root has `Cargo.lock`, a `cargo fetch --locked` step in `pr/` then downloads the crates; without one there is no fetch. The publishing job stays byte for byte the same.

## Changes

- The `cargo` row of `TOOLCHAINS` in `packages/core/src/gate-workflow.ts`: `actions-rust-lang/setup-rust-toolchain@a188e68… # v2.0.1` with `rust-src-dir: pr` and `cache: false`, and no `toolchain` input, so the action reads the toolchain file in `pr/`.
- Install step `Install pr/ (cargo)` in `pr/`: `cargo fetch --locked`, only when the root has `Cargo.lock`. It comes before the Go step when a root has both.
- New fixture `fixtures/gate-workflow/cargo` (`Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml`). The `gate-workflow` driver and feature map now drive it and the Cargo root without `Cargo.lock`. Its "no build tool" case now uses `init/detect/harnesses`, since Cargo has a row now.
- `docs/architecture/gate-workflow.md` names the row and the pin. It lists the action's defaults that reach later steps (`CARGO_BUILD_WARNINGS=deny`, other `CARGO_*` variables, the problem matchers). It adds `rust-toolchain.toml`, `rust-toolchain` and `.cargo/config.toml` to what a repository must protect. The defaults of `aletha init` already hold them.

## After merge

none

## Risks and deviations

- `cargo fetch` compiles nothing, so no `build.rs` and no proc macro runs. It does start `rustc` to learn the host. So it runs the toolchain the toolchain file names and the `build.rustc`/`build.rustc-wrapper` of `pr/.cargo/config.toml`. Tried locally with cargo 1.96: a `rustc-wrapper` script ran on `cargo fetch` and a `build.rs` did not. A `rust-toolchain.toml` with an absolute `path` makes binaries in the pull request's own checkout the toolchain. On the runner that path is predictable. These files must therefore be protected paths. The doc says so, and `aletha init` protects `**/rust-toolchain*` and `**/.cargo/**` by default.
- The action's defaults are kept as the ticket asks. `build-warnings: deny` sets `CARGO_BUILD_WARNINGS=deny` for every later step of `judge`, the gate among them. From cargo 1.97, where `build.warnings` is stable, a `cargo` command a static check starts then fails on a warning. The `cargo`/`rustfmt` problem matchers annotate the pull request from later steps' output. Both are documented, not turned off.
- The CLI test's "no toolchain row yet" case used `init/detect/cargo`. It now asserts that root gets the toolchain. The no-row case stays in the core test (`uv`, `composer`).
- Proof criteria P1 and P3 changed after start (review finding). Without `Cargo.lock`, `cargo fetch` would write `pr/Cargo.lock`, so the gate would judge a tree the pull request does not hold. The evidence check counts that untracked file, so evidence could turn stale or red in CI only. Such a root now gets no fetch. P3 asserts that the toolchain step is followed directly by the gate step.
- The Go row (#707, merged) has the same issue. Tried with Go 1.24.4: `go mod download` on a `go.mod` without `go.sum` wrote `pr/go.sum`, also with `GOFLAGS=-mod=readonly`. That row is not changed here.

## Untested until merge

- Nothing ran on GitHub Actions. The file is checked as data. What `actions-rust-lang/setup-rust-toolchain` does with `rust-src-dir`, `cache: false` and no `toolchain` comes from its `action.yml` at the pinned commit.
