## Summary

The ticket asked that `aletha init` give a Rust repository that configures cargo-deny a gate row for it. A Cargo root with a `deny.toml` now gets a `cargo-deny` row right after `cargo-test`: `cargo deny --locked --config deny.toml check`, phase `exec`. Its `fix` names the install, `cargo install --locked cargo-deny@<version>`, and says that a finding is fixed in `Cargo.toml` and `Cargo.lock` or admitted in `deny.toml`, a protected file. A root without `deny.toml` gets no row.

## Changes

- `init` writes a `cargo-deny` row on a Cargo root with `deny.toml` (`packages/core/src/config-rows.ts`).
- `--config deny.toml` makes the row use the file that added it. Without it, if `deny.toml` were deleted, an unprotected `.deny.toml` or a `deny.toml` in a parent folder would be used. With it, a missing `deny.toml` falls back to cargo-deny's defaults, which allow no licence, so the row is red.
- `--locked`: a missing or out-of-date `Cargo.lock` makes the row red. The gate never writes a lockfile.
- `docs/architecture/init-gate.md` has the table row, what the row relies on and its limits. Everything was checked with a real cargo-deny 0.20.2.
- The `init` feature map and its driver add a Cargo root with `deny.toml` and one with only `.deny.toml`.

## After merge

none

## Risks and deviations

- The ticket said cargo-deny writes no SARIF and has no `--locked` flag. cargo-deny 0.20 has both. The row stays pass or fail, not a ratchet input, and uses `--locked`. I corrected the Goal of the ticket to match; no proof criterion changed.
- The install the `fix` names pins a version (`cargo-deny@<version>`), not the ticket's unpinned `cargo install cargo-deny --locked`. No file of the repository can pin it, so each machine that runs the gate installs its own copy. This is listed as a limit.
- The row needs the network (the RustSec advisory database and the crates). Offline it is red. A new advisory for a crate already in use turns it red with no change to the repository.
- The row checks only what `deny.toml` asks for. With cargo-deny's defaults, duplicate crates and git or unknown-registry sources only warn, and wildcard versions pass. Exceptions made on purpose (`[advisories] ignore`, `[bans] skip`, licence `exceptions`, `[sources] allow-git`, …) are green. All of these live in the protected `deny.toml`.
- If a root's protected Cargo config replaces crates-io with a `vendor/` folder (`cargo vendor`), cargo-deny reads each crate's licence from the vendored `Cargo.toml`. `vendor/` is not protected, so a PR can relabel a refused crate's licence there and the row goes green. This is listed as a limit in `docs/architecture/init-gate.md`: such an adopter adds `vendor/**` to `protectedPaths` in `.aletha/policy.json`.
- A root without `Cargo.lock` gets the row and it stays red until a `Cargo.lock` is committed. The `cargo-test` row of such a root runs without `--locked`.
- The ticket's Goal mentions a Rust reference fixture with two workspace crates. No such fixture exists and none is in Scope; it belongs to #686.

## Untested until merge

none
