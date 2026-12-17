## Summary

Asked: on a Rust repository (`Cargo.toml`), `aletha init` should hold Rust code to the ratchet's thresholds as it does for Python and Go. It now writes `.aletha/ratchet/clippy.toml` with the four thresholds clippy has and adds a `ratchet-exec` row that runs `cargo clippy` over every target of every workspace member, converts its messages to SARIF with `clippy-sarif` and judges them against the baseline. The baseline next step and the row's fix tell the user to pin the toolchain with clippy in `rust-toolchain.toml` and to install `clippy-sarif`.

## Changes

- `aletha init` on a Cargo root writes `.aletha/ratchet/clippy.toml`: cognitive complexity 10, 4 arguments, 60 lines per function, nesting 4 (clippy counts the function body, so 4 allows three nested blocks, as `max-depth` 3 does).
- The new `ratchet-exec` row runs `CLIPPY_CONF_DIR=.aletha/ratchet cargo clippy --workspace --all-targets --message-format=json -- --cap-lints warn --force-warn …` into a file, then `clippy-sarif`; with `Cargo.lock` it adds `--locked`. A crate that does not compile ends the row red before any log.
- `--force-warn` keeps `#[allow]`, `#[expect]` and `[lints]` tables from hiding the four threshold lints. `--cap-lints warn` turns lints that would fail the build into counted warnings.
- New rules are admitted on a change to `Cargo.toml`, `.cargo/config.toml`, `rust-toolchain.toml`, `rust-toolchain`, `.aletha/ratchet/` or `.aletha/gate.json`. All of these are protected.
- `fixtures/sarif/clippy/` holds real logs from clippy 0.1.96 (Rust 1.96.1) and clippy-sarif 0.8.0, and a test reads them.
- Docs: the Rust row in `docs/architecture/init-gate.md` and `docs/architecture/stack-packs.md`, and the `init` and `update` feature maps.

## After merge

none

## Risks and deviations

- Gaps, listed in `init-gate.md`: clippy has no lint for file length (400 lines). Complexity is cognitive, not cyclomatic. `--all-targets` checks a library twice (as itself and as its test harness), so each finding there counts 2. Code that clippy does not compile is not counted: `#[cfg(not(clippy))]`, non-default features, other platforms. A `#[clippy::cognitive_complexity = "N"]` attribute raises the threshold for its function. `#[allow]` still hides any lint other than the four. rustc's own warnings count as rules. #995 (Backlog) would count the two source constructs with an `aletha rules` rule.
- Scope grew, in the open: `packages/cli/src/init/setup/render.ts` (it picks the `--locked` run from the root's entries), `gate-plan.test.ts` and `update/check.test.ts` (their Cargo roots now get the preset, so the own-rules cases moved to a Composer root and the update counts gained the config), and the `update` map and driver (the map covers `render.ts`). `setup/steps.ts` left the Scope because it needed no change.
- Deviations from the ticket text, which was edited to match: `excessive-nesting-threshold` is 4, not 3 (measured: at 3, clippy flags three nested `if`s in a free function). The run adds `--workspace`: without it, a member crate of a root package was not linted. It uses `--force-warn` in place of `-W`: with `-W`, an `#[allow]` hid a finding. It adds `--cap-lints warn`: without it, clippy's deny-by-default lints failed the build. Admission also lists `Cargo.toml` and `.cargo/config.toml`.
- Criterion P4 moved from `packages/core/src/lint-preset-rows.test.ts` to `packages/cli/src/init/lint-presets.test.ts`. A core test may not start a shell (`core-is-pure`), and the moved test runs the planned row under `sh` with a fake `cargo`. That is stronger than checking the command's text. Ship records this with `--criteria-changed`.
- The PR workflow's judge runs only the static phase, so it never runs `ratchet-exec`. The stop hook and pre-push gate do.
- `--cap-lints allow` in Cargo's config (`build.rustflags`) or in `RUSTFLAGS` silences every lint, the four included, and the counts drop to zero without a red row (measured by the reviewer with clippy 0.1.96). Cargo's config is protected, so adding the cap waits for a human; `RUSTFLAGS` belongs to the machine or runner.
- Review finding left open, not fixed here: admission names the root `Cargo.toml` only. A lint that a workspace member's own `[lints]` table turns on keeps the row red even after a human approves that change, until the same change touches the root `Cargo.toml` or `.aletha/ratchet/`. Lints in the root's `[workspace.lints]` are admitted. The fix needs glob admission paths: `ratchet check` passes paths to git literally (`ls-files --literal-pathspecs`), core accepts only plain file paths, and the gate's command leaves them unquoted under `sh`. That work is #997 (Backlog). It fails closed (red, never wrongly green).

## Untested until merge

- No reference fixture runs real clippy in CI: the logs were captured locally with clippy 0.1.96 and clippy-sarif 0.8.0, and the drive installs neither.
