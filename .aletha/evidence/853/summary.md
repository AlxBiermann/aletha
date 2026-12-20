## Summary

The ticket asked for the complete Cargo route in the `fixtures` workflow before the Rust fixture (#846) lands, so that adding `fixtures/reference/rust-web/` cannot stop discovery for the other fixtures. After this PR, `discover` lists a folder with `Cargo.toml`, `Cargo.lock` and `rust-toolchain.toml` as a Cargo fixture. It refuses an incomplete, mixed or symlinked one, and one whose toolchain is not pinned with clippy. `fixtures (<name>)` builds it with `cargo build --locked` on the toolchain its `rust-toolchain.toml` pins, then runs its smoke. `audit (<name>)` checks its lockfile with a checksum-pinned cargo-audit. JavaScript and Python fixtures run the same steps as before.

## Changes

- `discover` checks out the three Cargo project files and lists the folder with `"tool": "cargo"`. It refuses a missing or extra project file, a folder, symlink or submodule in place of one, a legacy `rust-toolchain` file, a `.cargo/` folder in the fixture, and a `.cargo` folder or symlink under `fixtures/` or at the root. It also refuses a `Cargo.toml` without a `[workspace]` table or with `package.workspace`, so the build cannot use the lockfile of a workspace above while the audit checks the fixture's. And it refuses a `rust-toolchain.toml` that is not exactly one `[toolchain]` table with an exact `X.Y.Z` channel, `clippy` in `components` and no `path`. A root `.cargo/` with no Cargo fixture changes nothing for JavaScript and Python.
- `fixtures (cargo)` sets up the toolchain with `actions-rust-lang/setup-rust-toolchain@a188e68…` (v2.0.1, the same pin as the gate workflow's `cargo` row). It sets `rust-src-dir` to the fixture, has no `toolchain` input and sets `cache: false` and `matcher: false`. So the action runs `rustup show active-toolchain || rustup toolchain install` in the fixture, which reads its `rust-toolchain.toml`, and sets no override.
- The Smoke step for Cargo exports a fresh `CARGO_HOME` and `CARGO_TARGET_DIR` under `$RUNNER_TEMP`. It requires `rustc --version` to name the pinned channel and `cargo clippy --version` to work. Then it runs `cargo build --locked` and `node smoke.mjs` in the fixture, and is green only when the last line is `smoke ok: <name>`.
- `audit (cargo)` installs no Rust toolchain. It downloads the `cargo-audit` 0.23.0 `x86_64-unknown-linux-musl` release and checks its sha256 (`4f01c74e…`, the same digest GitHub lists for the asset). It runs `cargo-audit audit --file <workspace>/fixtures/reference/<name>/Cargo.lock --json` from a fresh folder outside the checkout with an empty `CARGO_HOME`. Neither a `.cargo/audit.toml` nor a `deny.toml` from the pull request is read.
- The audit verdict: red with one line per advisory (id, crate, version, title) on a vulnerability. Red with "without a report, so no finding" when cargo-audit exits without its JSON report: advisory database or index unreachable, a stale database, an unreadable lockfile. Green only on exit 0 with `found: false`.
- `tools/ci/fixtures-cargo.test.mjs` (49 tests) runs the workflow's own discovery script with the runner's `python3 -I` in scratch Git repositories (`initScratchGit` from #1005) through the workflow's sparse patterns. It also runs the Smoke, `Install cargo-audit` and `cargo audit` scripts under `bash -eo pipefail` with fake `rustc`, `cargo`, `node`, `curl` and `cargo-audit`.
- `docs/architecture/reference-fixtures.md`, bullets "CI job `fixtures`" and "CI job `audit`", describe the route.

## After merge

none

## Risks and deviations

- No Rust job ran on GitHub: this PR has no Cargo fixture, so its `fixtures` run shows only the existing JavaScript and Python jobs. #846 must link its real `fixtures (rust-web)` and `audit (rust-web)` runs. Locally, the exact step scripts ran against a copy of #846's work-in-progress fixture. In a `node:24-bookworm` container with the checkout mounted read-only, rustup installed 1.96.1 from its `rust-toolchain.toml` (`overridden by '…/rust-toolchain.toml'`, `clippy 0.1.96`), `cargo build --locked` built it and the smoke ended `smoke ok: rust-web`, with no `target/` written in the checkout. In an amd64 `ubuntu:24.04` container, the pinned download passed its checksum (`cargo-audit 0.23.0`) and the audit was green.
- With the real cargo-audit 0.23.0 (macOS build), the `cargo audit` script was red on a lockfile with `smallvec 1.6.0` (`RUSTSEC-2021-0003 smallvec 1.6.0: Buffer overflow in SmallVec::insert_many`), even with a `.cargo/audit.toml` in the fixture that ignores that advisory. The same binary run inside the folder honoured the ignore and was green. The script was also red "without a report" when the database was unreachable.
- Only vulnerabilities turn the audit red. cargo-audit's warnings (unmaintained, unsound, yanked) are printed but not judged, which matches its default and the pnpm job's level of judging advisories only.
- The setup action writes `CARGO_BUILD_WARNINGS=deny` into the job's environment (its default `build-warnings` input), so a compiler warning in the fixture fails `cargo build`. The gate workflow's `cargo` row uses the same default.
- The reviewer noted that a Python fixture might likewise be a member of a uv workspace above it. That behaviour predates this ticket, was not reproduced here, and is unchanged: the Python route is outside this ticket's Scope.
- Bumping cargo-audit means changing the version in the URL, the folder name in `tar` and the `SHA256` together, in this protected workflow.
- The ticket says to copy the shape of #819. Its audit uses `uv audit`; Cargo has no built-in audit, so this one uses cargo-audit, the RustSec tool that reads a lockfile alone. `cargo deny` would read the fixture's `deny.toml`, which is not protected and can ignore advisories.

## Untested until merge

The Cargo branches of both jobs on a GitHub runner. They run only once #846 adds `fixtures/reference/rust-web/`, and that PR links the first `fixtures (rust-web)` and `audit (rust-web)` runs. This PR's own `fixtures` run checks the JavaScript and Python jobs with the new discovery script.
