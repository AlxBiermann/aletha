## Summary

Asked: the ruff config that `aletha init` writes skipped every folder named like build output
(`build`, `out`, `coverage`, …) at any depth, so a tracked Python package such as `src/build/`
was never linted and its findings never reached the ratchet. Now those folders, and `.aletha`,
are skipped only at the repository root, as #823 did for the Go row, while `node_modules` and
ruff's other environment, cache and dependency folders stay skipped at any depth.
A repository that already ran `init` keeps its old config until `aletha update` writes the new
one; what that change then needs is under Risks.

## Changes

- `.aletha/ratchet/ruff.toml` (`packages/core/src/lint-preset-rows.ts`) writes
  `extend-exclude = ["./dist", "./build", "./out", …, "./coverage", "./.aletha"]`: ruff reads a
  pattern with a slash as a path below the working directory, the root, and a bare name at any
  depth.
- The config also sets `exclude` to ruff 0.17.6's default list without `dist`: ruff's own default
  skips `dist` at any depth, so `src/dist/` would still have been hidden.
- `fixtures/sarif/ruff/` holds new logs that ruff 0.17.6 wrote for a probe tree with `package.py`
  in `src/build`, `src/dist`, `src/out`, `build/lib`, `dist`, `out`, `node_modules/pkg` and
  `src/node_modules/pkg`. A test reads them through `aletha ratchet` and finds counts for the
  three `src/` packages only.
- `docs/architecture/init-gate.md`, the `init` feature map and its driver describe and check the
  two lines.

## After merge

none

## Risks and deviations

- After `aletha update` writes the new config, ruff also lints a package such as `src/build/`, and
  the `ratchet` row counts its findings. A finding of a rule that `origin/main`'s
  `.aletha/baseline.json` does not know yet is admitted in that change, because the config is an
  admission path. A finding of a rule the baseline already knows is not:
  `--admit-new-rules-if-changed` takes in only new rules, and `ratchet check --base` refuses every
  count above `origin/main`'s baseline, so writing the counts into the baseline in the same change
  does not help. That change stays red until those findings are fixed in it, or the owner merges
  it past the red row. Ticket #913 covers this upgrade path.
- The written `exclude` replaces ruff's default list. A later ruff that adds a folder to its
  default does not skip it here, so files there are counted (never hidden).
- Ruff's own default folders `_build` and `buck-out` stay skipped at any depth, as before.
- The ticket's Goal was edited to name the `exclude` line, which the `dist` folder needs.
- `tools/vendor/aletha.mjs` (the vendored CLI this repo's hooks run, a protected path) still holds
  the old config text until a promote ticket refreshes the bundle; this repo has no Python code.

## Untested until merge

none
