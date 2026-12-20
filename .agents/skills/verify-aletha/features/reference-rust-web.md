---
covers:
  - "fixtures/reference/rust-web/**"
last_verified: 2026-12-20
status: verified
---

# reference-rust-web

## Sub-features

- axum serves the same `Aletha reference app` as the JavaScript fixtures, with a counter, todos,
  the empty-input alert and a `Dark mode` setting in `localStorage`. The page, script and styles
  are compiled into the binary; any other path answers `404`.
- `GET /api/health` answers `200`, `application/json`, `{"ok":true}` from the server.
- A Cargo workspace of two crates: `reference-web` (axum, the routes, the static files) and
  `reference-domain` (the health rule and a tested mirror of the page's todo rule, no
  dependency; `app.js` enforces the rule, the server keeps no todos). Its own `deny.toml` and a
  `rust-toolchain.toml` with clippy activate the Rust preset after `aletha init`; the workspace is
  the boundary, so an axum import in `reference-domain` does not compile. No JavaScript manifest
  or Aletha files.

## How to get to it (user POV)

In `fixtures/reference/rust-web`, run `cargo build --locked`, then
`cargo run --locked -p reference-web`. It prints `reference-web listening on http://127.0.0.1:<port>`
on a free port. Open that address, click `Count: 0`, submit `New todo` with Enter or `Add`, check
`Dark mode` and reload. Only the theme persists. `curl <address>/api/health` reads the axum route.
Stop with Ctrl+C. `node smoke.mjs` runs its own server through `cargo run`, checks both responses
without a browser and ends with `smoke ok: rust-web`.

## Driving it with the CLI harness

After that build, `cargo install --locked cargo-deny@0.20.2 clippy-sarif@0.8.0` (the versions of
the recorded drive; no file of the repository pins them) and
`pnpm exec playwright install --only-shell --no-remove chromium`, run
`node .agents/skills/verify-aletha/scripts/drive.mjs reference-rust-web` from the repo root. The
driver's doctor checks `cargo`, `cargo clippy`, `cargo deny` and `clippy-sarif` and the built
binary before starting anything, and names `cargo build --locked` when one is missing. The smoke
reads the address from the server's ready line; `cargo run` replaces itself with the server, so
stopping the child stops every process. After the HTTP checks, `aletha drive web` opens the page
in its own session. The driver checks the heading, controls and `reference app ready` console
message without errors or warnings; one click raises `Count: 0` to `Count: 1`; an empty Add shows
`Enter a todo first` without adding an item; Enter adds `Buy milk` and clears the alert; Add
appends `Walk dog`. The page turns from white to charcoal, and the checked box and background
survive `reload`, unlike the counter and todos. A second session opens `/api/health` and reads
`{"ok":true}` as the browser shows it. The driver closes each session, checks the browser list and
waits for the server to exit.

In a fresh git copy without the build, the driver runs this checkout's `init`, runs the printed
baseline command (0 violations) and commits it as the base ref. The generated `cargo-test`,
`ratchet-exec` and `cargo-deny` rows pass. A function with five parameters in `reference-domain`
turns `ratchet-exec` red with `clippy/clippy::too_many_arguments` and clippy's `(5/4)`; an
`use axum::Router;` there turns `cargo-test` red with ``error[E0432]: unresolved import `axum` ``.

## Gotchas

- Build and drive with `CARGO_TARGET_DIR` at an absolute path outside this checkout, or in a
  scratch copy: the root `format` and `lint` read a `target/` folder inside it. The smoke and the
  driver read the same variable (default `target` under the fixture), and the copy shares it, so
  the locked crates compile once.
- `cargo-deny` fetches its advisory database, so the full drive needs the network.
- `--all-targets` compiles `reference-domain` as a library and as its test harness, so the ratchet
  counts the five-parameter function twice (`2 > 0 allowed`); the driver checks the rule and
  clippy's message, not the count.
- The Rust preset's rules refuse comments in `.rs` files (`rust/no-comments`): a comment in the
  sources makes the baseline non-zero.
- `drive.mjs doctor` checks the driver contract without needing Rust. Clean proof replay checks
  `init` and the refusal without a toolchain, not the browser, clippy or cargo-deny.
