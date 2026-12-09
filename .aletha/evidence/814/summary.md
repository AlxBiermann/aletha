## Summary

The ticket asked for Aletha's own rules in Rust, as ast-grep rules next to the Python ones. After
the merge `aletha rules` also reports comments, guessed sleeps and `#[ignore]`d tests in `.rs`
files, each message naming the fix, and the ratchet counts them like any other linter's findings.

## Changes

- `rust/no-comments` reports every comment, doc comments included. A `// SAFETY:` line comment
  and every line comment after it (blank lines between included) pass when they lead up to an
  `unsafe` block statement, a `let`/`const`/`static` whose value is one, or an `unsafe impl`,
  since clippy's `undocumented_unsafe_blocks` reads them; a comment before the `// SAFETY:` line
  is reported.
- `rust/no-imperative-timers` reports `std::thread::sleep`, `thread::sleep`, `tokio::time::sleep`,
  the deprecated `std::thread::sleep_ms` and `thread::sleep_ms`, and a `sleep` (or its alias) the
  file imports from `std::thread` or `tokio::time`; `tokio::time::timeout` passes.
- `rust/no-flake-workarounds` reports `#[ignore]`, `#[ignore = "…"]` and a
  `#[cfg_attr(<condition>, ignore)]` (`ignore` as an argument, not inside a string) whose condition is always true under test (`test`, `all()`,
  `any(test)`, `all(test)`); any other condition passes.
- `// ast-grep-ignore` in a `.rs` file counts as `ast-grep/suppression`, as in Python.
- The rule tests, the SARIF and message tests, the `rules` driver and the "Rules per language"
  table in `docs/architecture/stack-packs.md` cover Rust; what each rule does not see is listed
  there.

## After merge

none

## Risks and deviations

- `packages/cli/src/rules/suppressions.ts` was added to the ticket's Scope: its extension list
  needs `rust: [".rs"]`, or `run.test.ts` fails and `// ast-grep-ignore` in Rust goes uncounted.
- `// SAFETY:` before an `unsafe impl` passes too, not only before an `unsafe` block: clippy's
  same lint reads it there.
- A `/* SAFETY: */` block comment, a `// SAFETY:` above an `unsafe` block that is not the
  statement's direct child or value (`f(unsafe { … })`, `x = unsafe { … };`,
  `return unsafe { … };`), and one above an attribute (`#[allow(…)]` before an `unsafe impl`) are
  reported although clippy accepts them.
- `rules.test.ts` now runs its pattern, SARIF and message tests once per language from a table;
  the sibling language tickets touch the same table and will need a merge.

## Untested until merge

none
