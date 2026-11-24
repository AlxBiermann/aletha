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
- **Repairs before the checks.** `trellis gate run --fix` keeps Stage 0's `pnpm gate --fix` when
  `pnpm gate` moves to the product (#247). What a repair runs is data, not runner code: a `run`
  check may carry `autofix`, a shell command validated like `run` (not blank, no NUL byte; refused
  on a built-in). With `--fix` the runner first runs the `autofix` of each selected check in file
  order, through the executor that runs the checks (own process group, the checks' environment),
  ignoring exit code and output as Stage 0 does: a fix that fails shows as the red check after it.
  The budget starts with the first fix, so a hanging fix is killed and the gate ends red with
  every check unrun, its own naming the fix. Without `--fix` no fix runs and the report is byte
  for byte the same; with `--fix` and no `autofix` among the selected checks, one line on stderr
  says nothing was repaired. `--fix` with `--root` is refused before anything runs: a judge never writes
  the tree it judges, so no judging job can repair what it judges. The stop hook never passes the
  flag. This repo's rows get their `autofix` commands where `pnpm gate` switches (#385).
- **Built-ins for the Stage 0-only checks (#390).** Three more `use` names reach product
  commands the way `trellis/map-lint` does (#174): `trellis/corrections` runs
  `correct check --file .trellis/corrections.jsonl`, `trellis/skills` runs `skills lint`, and
  `trellis/codeowners` runs `gate codeowners --check .github/CODEOWNERS`, each as one `BUILTINS`
  entry in `packages/core/src/gate-config.ts`: the running CLI's own entry
  (`process.execPath` plus `process.argv[1]`, in a judging job the judge's bundle) with those
  arguments, never a CLI of the judged tree or of `PATH`, so the code that judges is the
  command's own function and there is no second implementation. Green only on exit 0 with the
  result line (`corrections ok: <n> line(s)`, `skills ok: `, `codeowners ok: .github/CODEOWNERS`);
  static, no `files`, `changed` or `autofix`. Each reads the tree it runs in, so under `--root`
  the judged tree: `correct check` gets that tree's queue as `--file`, because its default is the
  queue at the git root around the working directory; `skills lint` reads `.agents/skills` of the
  git root around it, which for a judged checkout is the checkout. `codeowners` compares the
  judged tree's `CODEOWNERS` with the rendering of the judged tree's `.trellis/policy.json`, as
  Stage 0's `loadPolicy(root)` does, and that is deliberate: the check asks whether `CODEOWNERS`
  matches the policy in the same tree, so the merged tree stays consistent. Who may merge a
  policy change is decided elsewhere, by the base branch's policy in `protected-paths` and by
  GitHub reading `CODEOWNERS` from the base branch. Reading the judge's policy instead would turn
  every regenerated `CODEOWNERS` that comes with a policy change red, and let a policy change
  without its `CODEOWNERS` pass. A red built-in shows the command's lines once: the runner drops
  the lines its `omit` pattern matches (`skills lint`'s count line, `gate codeowners`' own
  `  fix:` line), which the report's `✖`, `fix:` and `gate:` lines already say. The default
  `fix` is Stage 0's text for `corrections` and `skills`, and for `codeowners` the product's
  regeneration command; a row may set its own. Against Stage 0 (`run-builtin.test.ts`): on a
  hand-edited `CODEOWNERS`, bad queue lines and a misnamed skill the same report, green and red,
  but for `codeowners`' `codeowners: ` prefix and fix line; on the error paths (a missing
  `CODEOWNERS`, a missing, invalid or unrenderable policy) the same verdict in other words;
  `codeowners` still reads a symlinked `CODEOWNERS` through the link, which Stage 0 refuses
  (#139); and `skills` differs in the six cases of `fixtures/skills/cases/README.md` (more
  lenient on folded and literal block-scalar descriptions, stricter on a ` #` comment after a
  plain value and on a duplicate key, other wording for a missing frontmatter and broken YAML),
  none of which this repository's five skills use. The rows switch to them in #396, #397 and
  #398, after the promote (#391).
