# The product runner judging another tree

- **The product runner judging another tree.** `trellis gate run --root <dir>` splits judge and
  judged tree as Stage 0's `--root` does, with one difference in what counts as judge: the gate
  config. Stage 0's check list is code in its own checkout; the product's is `.trellis/gate.json`,
  so `--config` resolves against the caller's working directory (the judge's checkout, `base/` in
  CI) and is never read from `<dir>`: a PR that adds or weakens its own `.trellis/gate.json`
  changes nothing about the checks that judge it. Everything judged comes from `<dir>`: each
  check's working directory, the repository `--changed` lists and resolves `--base` in, and so the
  maps and history the built-ins (`trellis/map-lint`, `trellis/map-drift`) read; the built-ins
  still run with the CLI that runs the gate. `--only`, `--phase` and the budget select from the
  caller's config. Every check gets `TRELLIS_GATE_ROOT` (the judged tree) and `TRELLIS_GATE_JUDGE`
  (the caller's directory) as absolute paths, set over inherited values, so a check can run judge
  code against the judged tree (`node "$TRELLIS_GATE_JUDGE/tools/…" --root "$TRELLIS_GATE_ROOT"`);
  without `--root` both are the working directory. A `<dir>` that is not a directory is refused
  before anything runs. `gate run` and `trellis hook stop` read the config through one function
  (`readGateConfig`), so they cannot disagree about where it comes from; the hook passes no root.
  Unlike Stage 0, whose judge is the script's own checkout and which therefore runs from the
  workspace (`node base/tools/gate/run.mjs --root pr`), the product's judge is its working
  directory: a judging job runs it from the judge's checkout (`working-directory: base`, then
  `node tools/vendor/trellis.mjs gate run --phase static --root ../pr`). Run from the workspace,
  it finds no `.trellis/gate.json`, and with `--config base/.trellis/gate.json` the checks'
  `TRELLIS_GATE_JUDGE` would be the workspace, not `base/`. Feature map `gate-run`; CI switches to
  it in #247.
- **Check times in the report.** `trellis gate run --durations` ends each check's line with its
  seconds as Stage 0's `pnpm gate --durations` does (`✔ test (149.2 s)`; a skipped check and one
  the budget left unrun show `(0.0 s)`), so `gate-exec`'s log keeps its per-check times when
  `pnpm gate` moves to the product (#247). Only the status lines change: the detail blocks, the
  `fix:` lines and the last line (`gate: GREEN` or `gate: RED (<ids>)`, which consumers match)
  stay as without the flag, and without it the report is byte for byte Stage 0's. The runner
  reads a monotonic clock as a check starts and ends, never a timer; `runGate` takes the clock as
  an option so tests pin the seconds. The stop hook does not pass the flag.
