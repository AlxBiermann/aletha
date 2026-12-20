## Summary

Use `fixtures/reference/rust-web` to try Aletha on an axum app with a working Rust gate. It is a Cargo workspace of two crates that serves the same counter, todos and dark mode as the other fixtures, adds `GET /api/health`, and holds a `deny.toml` and a `rust-toolchain.toml` with clippy, so `aletha init` generates the `cargo-test`, `ratchet-exec` (clippy) and `cargo-deny` rows instead of ESLint. The [installed run](https://github.com/AlxBiermann/aletha/issues/846#issuecomment-7883524577) and its [repeat after merging main with #853](https://github.com/AlxBiermann/aletha/issues/846#issuecomment-7885233789) record the build, smoke, real Chromium session, clean baseline, green rows and both rejected changes. On this PR, the clean Linux build and smoke passed in [`fixtures (rust-web)`](https://github.com/AlxBiermann/aletha/actions/runs/50615628954/job/156181700878) (last line `smoke ok: rust-web`), and [`audit (rust-web)`](https://github.com/AlxBiermann/aletha/actions/runs/50615628954/job/156181700958) printed `fixture rust-web: cargo audit found no vulnerability`.

## Changes

- Run `cargo build --locked` and `node smoke.mjs` in the fixture. The smoke starts `cargo run --locked --quiet -p reference-web`, reads the address from its ready line on a free loopback port, checks HTML and JSON and stops the server.
- `reference-web` holds the axum routes and compiles the page, script and styles into the binary; `reference-domain` holds the health rule and a tested copy of the page's todo rule (which `app.js` enforces) and has no dependency, so an axum import there does not compile.
- Run `node .agents/skills/verify-aletha/scripts/drive.mjs reference-rust-web` from the repo root. It checks the counter, empty input, both ways to add a todo, the console, dark mode after reload and `/api/health` in Chromium, then cleanup; its doctor refuses a missing `cargo`, build, clippy, cargo-deny or clippy-sarif and names `cargo build --locked`.
- The driver runs this checkout's `init` and baseline command in a scratch repo. The generated rows pass; a five-parameter function turns `ratchet-exec` red (`clippy::too_many_arguments`, `5/4`) and `use axum::Router;` in `reference-domain` turns `cargo-test` red (`E0432`).
- The owner now reviews every reference fixture `Cargo.toml` at any depth, its `Cargo.lock`, its `rust-toolchain.toml` and a legacy `rust-toolchain` (rustup reads it first), and any `.cargo/` folder under `fixtures/` (Cargo config can alias `cargo clippy` and `cargo deny` away); `.github/CODEOWNERS` is regenerated. The policy mirror `fixtures/protected-paths/agent-paths-policy.json` and new ownership cases in `fixtures/protected-paths/agent-paths.json` joined Scope to keep the existing policy equality assertion intact; 277 targeted tests passed.
- `docs/architecture/reference-fixtures.md` describes the Rust fixture.

## After merge

none

## Risks and deviations

- The `fixtures` workflow's Cargo route, `fixtures (rust-web)` and `audit (rust-web)` came with #853, merged into this branch before ship; this PR changes no workflow.
- P5 and P9 now run with `env -u CARGO_TARGET_DIR`: a caller's `CARGO_TARGET_DIR` that names a build elsewhere made the smoke pass and the doctor skip `fixture not built` during capture. The ticket's criteria say so; `ship` records the change.
- The review added two protected patterns beyond the ticket's three: `fixtures/reference/*/rust-toolchain` (rustup reads it before `rust-toolchain.toml`) and `fixtures/**/.cargo/**` (Cargo config can alias `cargo clippy` and `cargo deny`); Scope names them.
- Clean `gate-exec` has no Rust toolchain or network. P7 runs the real `init` without one and checks the generated rows and no ESLint; P9 checks that the driver refuses a missing `cargo` and build. They do not replace the installed run linked above.
- `cargo-deny` and `clippy-sarif` are pinned by no file of the repository; the installed run used cargo-deny 0.20.2 and clippy-sarif 0.8.0.
- Seen in the installed run, not changed here: the ratchet counts the five-parameter function twice (`2 > 0 allowed`) because `--all-targets` lints the library also as its test harness, and the red report adds the hint that the clippy step wrote no log although it wrote one.
- Build with `CARGO_TARGET_DIR` outside the checkout: the root `format` reads a `target/` folder inside it.
- The fixture's `deny.toml` stays an agent path, as `smoke.mjs` and the sources do: it steers only the `cargo-deny` row the driver runs locally. The CI audit #853 adds (`audit (rust-web)`) runs cargo-audit from outside the checkout against `Cargo.lock` and reads neither `deny.toml` nor a `.cargo/audit.toml`, so an agent's `deny.toml` cannot silence it.

## Untested until merge

none
