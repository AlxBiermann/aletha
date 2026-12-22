# The product runner judging another tree

- **The product runner judging another tree.** `aletha gate run --root <dir>` splits judge and
  judged tree as Stage 0's `--root` does, with one difference in what counts as judge: the gate
  config. Stage 0's check list is code in its own checkout; the product's is `.aletha/gate.json`,
  so `--config` resolves against the caller's working directory (the judge's checkout, `base/` in
  CI) and is never read from `<dir>`: a PR that adds or weakens its own `.aletha/gate.json`
  changes nothing about the checks that judge it. Everything judged comes from `<dir>`: each
  check's working directory, the repository `--changed` lists and resolves `--base` in, and so the
  maps and history the built-ins (`aletha/map-lint`, `aletha/map-drift`) read; the built-ins
  still run with the CLI that runs the gate. `--only`, `--phase` and the budget select from the
  caller's config. Every check gets `ALETHA_GATE_ROOT` (the judged tree) and `ALETHA_GATE_JUDGE`
  (the caller's directory) as absolute paths, set over inherited values, so a check can run judge
  code against the judged tree (`node "$ALETHA_GATE_JUDGE/tools/…" --root "$ALETHA_GATE_ROOT"`);
  without `--root` both are the working directory. A `<dir>` that is not a directory is refused
  before anything runs. `gate run` and `aletha hook stop` read the config through one function
  (`readGateConfig`), so they cannot disagree about where it comes from; the hook passes no root.
  Unlike Stage 0's former runner (deleted in #404), whose judge was the script's own checkout and
  which therefore ran from the workspace (`node base/tools/gate/run.mjs --root pr`), the
  product's judge is its working
  directory: a judging job runs it from the judge's checkout (`working-directory: base`, then
  `node tools/vendor/aletha.mjs gate run --phase static --root ../pr`). Run from the workspace,
  it finds no `.aletha/gate.json`, and with `--config base/.aletha/gate.json` the checks'
  `ALETHA_GATE_JUDGE` would be the workspace, not `base/`. Feature map `gate-run`. This repo's
  CI runs it through the judge's launcher since #387
  (`node base/tools/gate/launch.mjs --phase static --root pr`): the launcher starts the bundle
  with its own checkout, `base/`, as working directory and passes `--root` on as an absolute path
  ([One command](one-command.md)).
- **The local folder as judge (#924).** In local mode ([local-mode.md](local-mode.md)) the gate
  config is in the repository's local folder, not in its work tree. `aletha gate run` without
  `--root` and without `--config`, started anywhere in a git work tree whose state root is its
  local folder (`stateRoot`), runs as the `--root` split: the local folder is the judge (its
  `.aletha/gate.json`, its policy's `base` for `--changed` and `aletha/map-drift`), the work
  tree's top level is the judged tree (every check's working directory, the repository
  `--changed` lists), and the checks get `ALETHA_GATE_JUDGE` (local folder) and `ALETHA_GATE_ROOT`
  (work tree). `--edited` paths and `--results` still resolve against the caller's working
  directory. `--fix` is allowed, since the judged tree is the caller's own; its refusal stays for
  an explicit `--root`. The built-ins `aletha/corrections` (`--file <local folder>/.aletha/corrections.jsonl`),
  `aletha/skills` (`skills lint` without `--root`, whose local-mode default is the local folder's
  skills, #927) and `aletha/map-lint` (`map lint --root <local folder>`) read the local folder's
  files and name them by absolute path; `aletha map drift` refuses local mode, so a map-drift row
  is red with that reason. With `--root` or `--config`, in a work tree that holds
  `.aletha/policy.json`, and outside git, nothing changes: the built-ins' command lines and the
  report are as before. A relative `ALETHA_HOME` is refused before anything runs when a run
  without `--root` and `--config` starts in a git work tree without `.aletha/policy.json`.
  `--record pre-push` is not adapted to local mode.
- **The base `--changed` measures from.** Without `--base`, `aletha gate run --changed` measures
  from `base` of the judge's `.aletha/policy.json` when that file is there and names one, else
  `refs/remotes/origin/main` (`DEFAULT_BASE`); the built-in `aletha/map-drift` takes the same
  default behind the run's `--base` and its row's `base` (#923). A policy file that is there and
  cannot be read is refused before a check runs, when its `base` is needed; a missing one is no
  problem. `aletha hook stop` runs the gate with the work tree as judge and passes only its own
  `--base`, so it measures from the work tree's policy `base` the same way, and a map-drift row's
  own `base` stays ahead of the policy's.
- **Check times in the report.** `aletha gate run --durations` ends each check's line with its
  seconds as Stage 0's `pnpm gate --durations` does (`✔ test (149.2 s)`; a skipped check and one
  the budget left unrun show `(0.0 s)`), so `gate-exec`'s log keeps its per-check times when
  `pnpm gate` moves to the product (#247). Only the status lines change: the detail blocks, the
  `fix:` lines and the last line (`gate: GREEN` or `gate: RED (<ids>)`, which consumers match)
  stay as without the flag, and without it the report is byte for byte Stage 0's. The runner
  reads a monotonic clock as a check starts and ends, never a timer; `runGate` takes the clock as
  an option so tests pin the seconds. The stop hook does not pass the flag.
- **Repairs before the checks.** `aletha gate run --fix` keeps Stage 0's `pnpm gate --fix` when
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
- **A run over the edited files (#621).** `aletha gate run --edited <path…>` is the first piece
  of PRD J2 step 3, format and lint after every edit: a per-edit hook (#623) passes the files the
  agent just edited. What runs is data again: a `run` row may carry `edit`, a shell command with
  `{files}` (validated like `changed`; refused on a built-in, which has no per-file form). An edit
  run takes only the selected rows with `edit`; the others, built-ins included, are not listed.
  A path resolves against the caller's working directory and counts when it is a regular file
  inside the judged tree (its directory's symlinks resolved, the file itself no symlink): a path
  outside, a missing one, a directory and a symlink are dropped, so a hook cannot point a check
  at a file elsewhere. A row with `files` gets the edited files its globs match, one without
  `files` all of them; `{files}` is filled as for `changed` (sorted, single-quoted, `./` before a
  leading `-`), and a row left without files, or whose command would pass 64 KiB, is skipped
  (`no edited files`, `edited files too long`): a per-edit run never falls back to the whole
  tree. `edit` is a field of its own, not `files` plus `changed`, because `files` also narrows
  `--changed`: a lint row with `files` would make the stop hook lint only the changed files.
  `--edited` is refused without a path, with `--changed`, `--fix` or `--phase`, and when no
  selected row has `edit`: a run over the edited files that checks nothing is no green, as a
  `--phase` that selects nothing is refused.
- **A red run before a push leaves a trace (#866).** `--record pre-push` appends a red run to the
  ticket's `rounds.jsonl`, never changing the verdict ([break rate](break-rate.md)).
- **Built-ins for the Stage 0-only checks (#390).** Three more `use` names reach product
  commands the way `aletha/map-lint` does (#174): `aletha/corrections` runs
  `correct check --file .aletha/corrections.jsonl`, `aletha/skills` runs `skills lint --root .`, and
  `aletha/codeowners` runs `gate codeowners --check .github/CODEOWNERS` (and since #1231
  `aletha/rule-table` runs `correct table --check --root .`), each as one `BUILTINS`
  entry in `packages/core/src/gate-config.ts`: the running CLI's own entry
  (`process.execPath` plus `process.argv[1]`, in a judging job the judge's bundle) with those
  arguments, never a CLI of the judged tree or of `PATH`, so the code that judges is the
  command's own function and there is no second implementation. Green only on exit 0 with the
  result line (`corrections ok: <n> line(s)`, `skills ok: `, `codeowners ok: .github/CODEOWNERS`);
  static, no `files`, `changed` or `autofix`. Each reads the tree it runs in, so under `--root`
  the judged tree: `correct check` gets that tree's queue as `--file`, because its default is the
  queue at the git root around the working directory; `skills lint` gets that tree as `--root .`
  for the same reason (#559), so a judged plain folder inside another repository has its own
  `.agents/skills` linted, not the repository's. `codeowners` compares the
  judged tree's `CODEOWNERS` with the rendering of the judged tree's `.aletha/policy.json`, as
  Stage 0's `loadPolicy(root)` does, and that is deliberate: the check asks whether `CODEOWNERS`
  matches the policy in the same tree, so the merged tree stays consistent. Who may merge a
  policy change is decided elsewhere, by the base branch's policy in `protected-paths` and by
  GitHub reading `CODEOWNERS` from the base branch. Reading the judge's policy instead would turn
  every regenerated `CODEOWNERS` that comes with a policy change red, and let a policy change
  without its `CODEOWNERS` pass. A red built-in shows the command's lines once: the runner drops
  the lines its `omit` pattern matches (`skills lint`'s count line, `gate codeowners`' own
  `  fix:` line), which the report's `✖`, `fix:` and `gate:` lines already say. The default
  `fix` is Stage 0's text for `corrections` and `skills`, and for `codeowners` the product's
  regeneration command; a row may set its own. Against Stage 0, side by side before #593: on a
  hand-edited `CODEOWNERS`, bad queue lines and a misnamed skill the same report, green and red,
  but for `codeowners`' `codeowners: ` prefix and fix line; on the error paths (a missing,
  symlinked or directory `CODEOWNERS`, a missing, invalid or unrenderable policy) the same verdict
  in other words; a file name that is not valid UTF-8 only Stage 0's `codeowners` refused (the
  rows `dead-code`, `repo-files`, `secrets` and `actions-pinned` refuse it too); and `skills`
  differs in the cases of `fixtures/skills/cases/README.md` (more lenient on folded and literal
  block-scalar descriptions, other wording for a missing frontmatter, broken YAML and a duplicate
  key) and on a value that starts with a YAML indicator, which only Stage 0 refuses (#594). This
  repository's rows `codeowners` and `corrections` run the built-ins since #593, with Stage 0's
  fix texts as their own `fix`; `skills` waits for #594 and a promote.
- **The built-in for the group `evidence` (#400).** `aletha/evidence` runs `evidence check`, one
  more `BUILTINS` entry started the same way (the running CLI's own entry, static, fail closed on
  the result line `^evidence ok: `). It is what Stage 0's former gate check `evidence`
  (`tools/gate/checks/evidence.mjs` until #403) judged, as data and without running a proof, cut down to the
  rules any repository has:
  - Kept: only the record of the branch's own ticket is read (#229; `<N>` from
    `policy.branchPrefix`, a record of another ticket is never opened); the record exists, parses
    (`parseEvidenceBundle` with the folder's entries, so a missing transcript file or a stray file
    is named) and holds at least one run; every run passed against its stored transcript (exit
    code equals `expectExit`, `expectOutput` matches); every run's `changeHash` is the branch's
    change key now (missing: stale). Green with the reason off a ticket branch and inside a proof
    run (`ALETHA_EVIDENCE_RUN`). Each problem is one line naming the record, the run and the
    command that captures it again; the pure rule is `evidenceRunProblems` in
    `packages/core/src/evidence.ts`, and `packages/cli/src/evidence/check.test.ts` pins its
    verdict per run on the shared cases and on failed and stale runs (until #403 against Stage 0's
    `checkRuns`).
  - Left out on purpose, because they are this repository's own proof rules: since #403 the row
    `proof-rules` (`tools/gate/checks/proof-rules.mjs`) and `tools/evidence.mjs` (#402) keep
    them: the frozen `criteria.json` and the coverage of proof criteria
    (the product knows no criteria: they come from the tracker), the `summary.md` lint and
    requirement, and the proof-command rule over stored runs (#226: no stored proof runs the test
    suite). The content key of #155 is current in neither (#269), and `sourceHash` is not
    compared, as in Stage 0.
  - A check of the working tree reads exactly the current evidence root (`EVIDENCE_ROOT`,
    `.aletha/evidence/`): a folder under a former root (`.trellis/evidence/`, which readers of git
    history accept since #448) is no evidence.
  - It works on the git repository around the tree it runs in, as every `evidence` command does:
    the branch is that checkout's (`GITHUB_HEAD_REF` inside GitHub Actions) and the change key is
    measured against the judge's policy `base`, else `refs/remotes/origin/main` (#923), so a
    judged tree is a checkout, not a bare copy.
    It writes nothing to the working tree; computing the change key stores blobs in the object
    database, as Stage 0's does.
  - What a ticket branch is, the judge says: under the gate the branch prefix comes from the
    policy in `ALETHA_GATE_JUDGE` (the caller's directory, set by the runner over any inherited
    value), as Stage 0's check reads the judging tools' policy (`policyRoot`). A judged tree that
    changes `branchPrefix` in its own policy therefore stays a ticket branch for the judge. Run by
    hand, outside the gate and without that variable, the command reads the policy of the
    repository it is in; a judge that calls the command outside `gate run` sets the variable
    itself, to an absolute path (a relative one is refused). Without `--root` judge and tree are
    the same directory, so a local gate believes the tree, as a local `pnpm gate` does.
  - Greens a caller can force, the first three as in Stage 0: any non-empty
    `ALETHA_EVIDENCE_RUN`, a detached `HEAD` (no branch, so no ticket branch),
    `GITHUB_ACTIONS=true` with a `GITHUB_HEAD_REF` that is no ticket branch, and, run by hand, an
    `ALETHA_GATE_JUDGE` naming a directory whose policy has another prefix (`gate run` overrides
    an inherited one). They are for the caller's own runs; the job that judges a PR (H-2, #21)
    sets these itself and must not take them from the tree it judges.
  - `evidence check` is on the allow-list of `tools/lib/bundle-callers.test.mjs`: it runs no code
    of the tree it judges. This repository's own row `evidence` runs it since #403; the rules
    left out run as the row `proof-rules` (`tools/gate/checks/proof-rules.mjs`).
  - A repository puts it into the published result of the same name with the check's `group` key
    (#465, `check-runs.md`): `{ "id": "evidence", "use": "aletha/evidence", "group": "evidence" }`.
    The `use` name selects the command; the `group` key alone decides which published result
    (`aletha/evidence`) the row counts for.
- **The built-in for the Delos receipt (#881).** `aletha/delos-receipt` runs
  `receipt check --min-isolation <minIsolation>` (`delos-receipt.md`), one more `BUILTINS` entry
  started the same way (static, in full under `--changed`, fail closed on the result line
  `^receipt ok: `, default fix `follow the fix in the receipt line above; for a new receipt run delos run or MCP verify_run, then commit .delos/receipts/<N>.*`).
  Its option `minIsolation` (`none`, `process`, `container`, `gvisor` or `microvm`; default
  `none`) is taken only on this `use`, like `dir` and `base` on theirs (`OPTION_OF`). The row
  lives in the protected `.aletha/gate.json`, so an agent cannot lower the level. `receipt check`
  is on the allow-list of `tools/lib/bundle-callers.test.mjs`: it reads files and asks git, and
  loads no code of the tree it judges. This repository adds no such row: it runs no Delos and
  pins no key (#585).
- **One process-group runner (#217, #332).** `gate run`, `correct propose` and `verify` start
  their child processes through one module, `packages/cli/src/process` (reached only through its
  `index.ts`, as `cli-module-entry` in `.dependency-cruiser.cjs` requires): `superviseGroup`
  spawns a command as the leader of a new process group and registers it in the caller's
  `ProcessGroups` in the same synchronous step, kills the rest of the group at the leader's exit
  and the whole group at the budget (an `AbortSignal`, no timer of its own, #282); `runShell` runs
  `/bin/sh -c` on it with stderr into stdout, an output cap and the result taken once the shell
  exited and its pipes were read to their end, or for one second when a process that left the group
  holds them (#1246; the gate and `propose`); `killGroup` is the one `process.kill(-pgid)` of the CLI;
  `forwardSignals` installs the SIGINT, SIGTERM and SIGHUP handlers that kill the caller's groups
  and raise the signal again. Each caller keeps its own reporting, budgets and exit codes, and
  installs the handlers once before its first spawn and removes them after its last, never per
  spawn: removing the last listener stops libuv's signal handle, and a signal it caught but had
  not dispatched is dropped, which let a signal caught as one check ended be ignored while the
  gate went on to the next (#217). A group is registered before anything else runs and a handler
  runs only from the event loop, so no group is ever started without a handler that reaches it.
  What stays the caller's: the gate's and `propose`'s result texts, `verify`'s graceful stop of a
  `ctx.start` process (SIGTERM, then SIGKILL after `VERIFY_STOP_GRACE_SECONDS` on its `Clock`,
  `verify-skill/start.ts`) and its registry of temp dirs and stoppers (`RunResources`). The stop
  hook and the gate launcher under `tools/` run the vendored bundle, which has all of this since the
  promote of #1268.
