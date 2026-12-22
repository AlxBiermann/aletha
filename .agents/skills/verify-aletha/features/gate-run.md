---
covers:
  - "packages/core/src/gate-config*"
  - "packages/core/src/gate-group*"
  - "packages/core/src/gate-result*"
  - "packages/core/src/stop-guard*"
  - "packages/cli/src/gate/run*"
  - "packages/cli/src/process/**"
last_verified: 2026-12-22
status: verified
---

# gate run

## Sub-features

- Reads the gate config `.aletha/gate.json` in the working directory, or the file given with
  `--config <path>` (relative to the working directory, also with `--root`; one reader,
  `readGateConfig` in `packages/cli/src/gate/run-config.ts`, shared with `aletha hook stop`):
  `{ "schema": 1, "budgetSeconds": <n>, "checks": [{ "id": "<kebab-case>", "run": "<shell command>", "phase": "static", "fix": "<text>", "autofix": "<shell command>", "files": ["<glob>"], "changed": "<shell command with {files}>", "edit": "<shell command with {files}>" }, { "id": "<kebab-case>", "use": "aletha/map-lint", "dir": "<dir>", "fix": "<text>" }, { "id": "<kebab-case>", "use": "aletha/map-drift", "base": "<ref>" }, { "id": "<kebab-case>", "use": "aletha/corrections" }, { "id": "<kebab-case>", "use": "aletha/skills" }, { "id": "<kebab-case>", "use": "aletha/codeowners" }, { "id": "<kebab-case>", "use": "aletha/delos-receipt", "minIsolation": "<level>" }], "stop": { "next": "<one line with {issue}>", "rounds": <1 to 8>, "handoff": "<one line with {issue} and {rounds}>", "skip": ["<check id>"] } }`;
  each check has `run` or `use` (below); `budgetSeconds`, `phase`, `fix`, `autofix`, `files`,
  `changed`, `edit`, `dir`, `base`, `minIsolation` and `stop` optional. At least one check, unique ids, no
  unknown keys, `run`, `fix`, `autofix`, `changed` and `edit` not blank and without a NUL byte
  (`checks.<i>.autofix: must not be blank`, `checks.<i>.autofix: must not contain a NUL byte`);
  `files` at least one
  glob with only `*`, `?` and `**` (`{`, `}`, `[`, `]`, `!` refused); `changed` must contain
  `{files}` and needs `files`; `edit` must contain `{files}` and is refused on a built-in
  (`checks.<i>.edit: not allowed with use; a built-in check has no edit command`);
  `budgetSeconds` a whole number ≥ 1 (default 120). The schema and
  the pure planning (`planCheck`, which never plans an `autofix`) are in
  `packages/core/src/gate-config.ts`.
- `stop` is for `aletha hook stop` (feature map `hook-stop`), which ends the reason of a blocked
  stop with `stop.next`, gives a red session `stop.rounds` blocks in a row and ends the last one,
  the hand-over round, with `stop.handoff`, and does not run the checks `stop.skip` names;
  `gate run` validates it and otherwise ignores it. `stop` is an object with the optional keys
  `next`, `rounds`, `handoff` and `skip` (schema and readers in
  `packages/core/src/stop-guard.ts`). `next`: not blank, no NUL byte, one line (a `\n` or `\r` is
  refused with
  `stop.next: must be one line`), and no `{name}` (word characters, `.`, `-` between braces) but
  `{issue}` (`stop.next: unknown placeholder {pr}; only {issue} is replaced`); braces around other
  text, and `<question>`, stay text. `rounds`: a whole number from 1 to 8, default 3; `0`, `9`,
  `1.5` are refused with `stop.rounds: must be a whole number from 1 to 8`, a string at
  `stop.rounds` as not a number. `handoff`: the same rules as `next`, with the placeholders
  `{issue}` and `{rounds}` (`stop.handoff: unknown placeholder {branch}; only {issue} and {rounds} are replaced`).
  `reflect` (#1206): `{ "afterMinutes": <whole number from 1> }`, read by the stop hook only; `0`,
  `1.5` and a missing number are refused. `skip` (#209): ids of the config's checks, at least one (an empty list is refused with
  `stop.skip: must name at least one check`); checked against the checks in
  `packages/core/src/gate-config.ts`, an id that is no check is refused at its entry
  (`stop.skip.0: no check has the id "nope"`), and so is a second mention
  (`stop.skip.1: "test" is named twice`), and a list naming every check is refused with
  `stop.skip: must leave the stop gate at least one check`. An unknown key under `stop` is refused at `stop`, a `stop`
  that is not an object at `stop`. `stopNext(config, issue)` (core) returns the text with every
  `{issue}` replaced by the number, literally (`$&` stays `$&`); `stopRounds(config)` the rounds;
  `stopHandoff(config, issue, round)` the hand-over text with every `{issue}` and `{rounds}` (the
  round's number) replaced the same way. A refused `stop` refuses the
  whole run before any check, like every other config problem.
- Built-in checks: a check has exactly one of `run` and `use`; neither is refused at
  `checks.<i>.run` (`required unless use names a built-in check`), both at `checks.<i>.use`.
  `use` is `aletha/map-lint`, `aletha/map-drift`, `aletha/corrections`, `aletha/skills`,
  `aletha/codeowners`, `aletha/evidence`, `aletha/review` or `aletha/delos-receipt`; any other value is refused at `checks.<i>.use`
  (`unknown built-in check "<name>"; known: aletha/codeowners, aletha/corrections, aletha/delos-receipt, aletha/evidence, aletha/map-drift, aletha/map-lint, aletha/review, aletha/rule-table, aletha/skills`).
  Options: `dir` (only with `aletha/map-lint`, the `[dir]` of `aletha map lint`; default: every
  `.agents/skills/verify-*/features/*.md`) and `base` (only with `aletha/map-drift`, the `--base`
  of `aletha map drift`), each refused elsewhere (`only with use <name>`), not blank and not
  starting with `-`. `files` and `changed` are refused with `use`; `fix` is allowed. `autofix` is
  refused with `use` (`checks.<i>.autofix: not allowed with use; only a run check has an autofix command`).
- A built-in runs `map lint [<dir>]` or `map drift --base <base>` with the running CLI:
  `process.execPath` and the entry script (`process.argv[1]`, or `runGate`'s `cliEntry`), every
  word single-quoted, never an `aletha` on `PATH`. It goes through the same executor as a `run`
  check: own process group, the budget's kill (its fix line then reads
  `fix: raise "budgetSeconds" (or pass --budget <s>); a built-in check always runs in full`), the
  output cap, a crash is a red check. The drift
  base is `--base` (with `--changed`), else the check's `base`, else `base` of the judge's
  `.aletha/policy.json` (#923), else `refs/remotes/origin/main`.
  Its red report is the command's own output (stdout and stderr interleaved). Green only on exit 0
  with the command's result line (`^map lint ok: [1-9]\d* file\(s\)$`,
  `^map drift ok: [1-9]\d* map file\(s\), `); exit 0 without it is red with
  `aletha map lint exited 0 without its result line (<pattern>)` (or `map drift`). Without its
  own `fix` it shows its default fix, the text of Stage 0's former `feature-map` or `map-drift` check. Under
  `--changed` a built-in runs in full and is never skipped.
- `aletha/evidence` (#400) runs `evidence check` the same way (running CLI, own process group,
  budget, fail closed; static, no options). Result line `^evidence ok: `; exit 0 without it is red
  with `aletha evidence check exited 0 without its result line (^evidence ok: )`. Default fix:
  `aletha evidence run <P-id> "<claim>" -- <command>, or aletha evidence rerun`. It judges the
  record of the ticket branch checked out at the git root around the tree it runs in, as data: no
  proof runs, nothing is written to the working tree. Green off a ticket branch and inside a
  proof run; red without a record, on an invalid record, and on a failed or stale run, each line
  naming the record and the run (feature map `evidence`). The branch prefix that makes a branch a
  ticket branch comes from the judge's `.aletha/policy.json` (`ALETHA_GATE_JUDGE`), so under
  `--root` a judged tree cannot change it. The `use` name only selects the command: the row
  counts for the published result `aletha/evidence` when it also carries `"group": "evidence"`.
  Pinned in `packages/cli/src/gate/run-builtin.test.ts` and
  `packages/core/src/gate-config.test.ts`; the driver of this feature does not run it.
- `aletha/review` runs `review check` in full, static, requiring `^review ok: ` and exit 0.
  It reads the review under the state root and uses the judge's branch prefix and base. The
  `review` driver covers the tracked gate and `task` covers the local gate.
- `aletha/delos-receipt` (#881) runs `receipt check --min-isolation <minIsolation>` the same way
  (running CLI, own process group, budget, fail closed; static, in full under `--changed`).
  `minIsolation` is one of `none`, `process`, `container`, `gvisor`, `microvm` (default `none`);
  another value is refused (`checks.<i>.minIsolation: must be one of none, process, container, gvisor, microvm`),
  and so is the key on any other row (`checks.<i>.minIsolation: only with use aletha/delos-receipt`).
  Result line `^receipt ok: `; exit 0 without it is red with
  `aletha receipt check exited 0 without its result line (^receipt ok: )`. Default fix:
  `follow the fix in the receipt line above; for a new receipt run delos run or MCP verify_run, then commit .delos/receipts/<N>.*`. Green off a ticket
  branch and inside a proof run; red on a ticket branch without a current receipt, its line naming
  the broken rule (`receipt receipt-missing: …`; the rules in `docs/architecture/delos-receipt.md`),
  and red with the command's refusal when the base's policy leaves `.delos/keys/**` unprotected
  (#983: `receipt check: .delos/keys/** is not a protected path in .aletha/policy.json on refs/remotes/origin/main. Fix: …`).
  Pinned in `packages/cli/src/gate/run-builtin.test.ts` and
  `packages/core/src/gate-config.test.ts`; the driver of this feature does not run it.
- `aletha/rule-table` runs `correct table --check --root .` (#1231): green on `rule table ok: `, red
  with the command's lines, and with a fix naming `correct table --write`. The map
  `correct-table.md` drives it.
- `aletha/corrections` runs `correct check --file .aletha/corrections.jsonl`, `aletha/skills`
  runs `skills lint --root .`, `aletha/codeowners` runs `gate codeowners --check .github/CODEOWNERS`, the
  same way (running CLI, own process group, budget, fail closed). Result lines:
  `^corrections ok: [0-9]+ line\(s\)$`, `^skills ok: `, `^codeowners ok: \.github\/CODEOWNERS$`;
  exit 0 without it is red with `aletha correct check exited 0 without its result line (<pattern>)`
  (`skills lint`, `gate codeowners`). Default fixes: ``line format: see the `correct` skill``,
  `correct the SKILL.md frontmatter`,
  `aletha gate codeowners --policy .aletha/policy.json > .github/CODEOWNERS`. A red one shows the
  command's output once, without `skills lint`'s count line
  (`skills lint: <n> finding(s) in <m> skill(s)`) and without `gate codeowners`' own `  fix:` line
  (the built-in's `omit` pattern; the report's `✖`, `fix:` and `gate:` lines say them); every
  other line, refusals included, stays. On a hand-edited `CODEOWNERS`, bad queue lines and a
  misnamed skill their reports equalled Stage 0's `corrections`, `skills` and `codeowners` checks,
  green and red, but for `codeowners`' `codeowners: ` prefix and its fix; on the error paths (a
  missing `CODEOWNERS`, a missing, invalid or unrenderable policy) only the verdict matched and
  the wording differed. Stage 0's `codeowners` and `corrections` checks are gone since #593, its
  `skills` check since #599, and with it the test that compared `aletha/skills` with it byte for
  byte. Since #141
  `gate codeowners --check` lists the files of the tree it runs in with git, so `aletha/codeowners`
  is red in a judged tree that is no git work tree
  (`codeowners: cannot list the tree's files (…); run it in the repository`).
- `--root <dir>` judges another tree (CI's `pr/` checkout) with the caller's config. The caller's
  working directory is the judge: `--config` resolves against it and the config is never read
  from `<dir>`, so a judged tree that carries its own permissive `.aletha/gate.json` changes
  nothing. `<dir>`, relative to the working directory, is every check's working directory, the
  repository `--changed` lists the changed files of (and resolves `--base` in), and so what the
  built-ins read: `aletha/map-lint` lints `<dir>`'s maps (`dir` relative to it), `aletha/map-drift`
  measures `<dir>`'s history, `aletha/corrections` checks `<dir>`'s queue, `aletha/skills` lints
  `<dir>`'s own skills (`--root .`, also when `<dir>` is a plain folder inside another repository), `aletha/codeowners`
  compares `<dir>`'s `CODEOWNERS` with `<dir>`'s policy; all still run with the CLI that runs the gate. `--only`, `--phase`
  and the budget select from the caller's config as without `--root`. A `<dir>` that does not
  exist or is not a directory is refused before the config is read and anything runs:
  `gate: --root <dir> is not a directory`, quoting the argument as given; an empty one with
  `gate: --root needs a directory`. The `--changed` refusals about the work tree name
  `--root <dir>` instead of `the working directory`, and those about the base (no commit, no merge
  base) add `in --root <dir>`, so a judging job sees which checkout needs the fetch.
- Local mode (#924, `docs/architecture/local-mode.md`): without `--root` and without `--config`,
  started anywhere in a git work tree whose state root (`stateRoot` of `packages/cli/src/local`)
  is its local folder, the run is that split: the local folder is the judge (its
  `.aletha/gate.json`, named by absolute path in a refusal, and its policy's `base` for
  `--changed` and `aletha/map-drift`), the work tree's top level is the judged tree (every check's
  working directory, the repository `--changed` lists), `ALETHA_GATE_JUDGE` is the local folder
  and `ALETHA_GATE_ROOT` the work tree. `--edited` paths and `--results` still resolve against the
  working directory. `--fix` is allowed there (its refusal stays for an explicit `--root`). The
  built-ins read the local folder (core `PlanContext.stateRoot`): `aletha/corrections` runs
  `correct check --file <local folder>/.aletha/corrections.jsonl`, `aletha/skills` runs
  `skills lint` without `--root` (its local-mode default, absolute paths), `aletha/map-lint` runs
  `map lint --root <local folder> [<dir>]`; `aletha/map-drift` is red with `map drift`'s local-mode
  refusal; `aletha/codeowners` and `aletha/evidence` keep their command lines. With `--root` or
  `--config`, in a work tree that holds `.aletha/policy.json`, and outside git, the run and every
  built-in's command line are as before. A relative `ALETHA_HOME` is refused before anything runs:
  `gate: ALETHA_HOME must be an absolute path, got "<value>"`. Tests:
  `packages/cli/src/gate/run-local.test.ts`.
- Every check gets `ALETHA_GATE_ROOT`, the absolute path of the judged tree, and
  `ALETHA_GATE_JUDGE`, the absolute path of the caller's working directory; without `--root` both
  are that directory. They are set over any value of the same name the gate inherited, so a check
  can run judge code against the judged tree
  (`node "$ALETHA_GATE_JUDGE/tools/gate/checks/secrets.mjs" --root "$ALETHA_GATE_ROOT"`, this
  repo's `secrets` row since #394).
- Runs every selected check in file order with `/bin/sh -c` in the judged tree (the working
  directory without `--root`), stderr interleaved into stdout, with `NO_COLOR=1`, `FORCE_COLOR=0`
  and the two variables above added to the inherited environment. A check is green on exit 0 (a
  built-in also needs its result line); every check runs, also after a red one.
- `--only a,b` runs only the named checks, still in file order; ids are trimmed and empty entries
  dropped.
- Phases, Stage 0's split (its runner is gone since #404; `docs/architecture/gate.md`, "Phases"): a `run`
  check may say `"phase": "static"` (it reads the tree as data and runs none of its code) or
  `"exec"` (it runs the tree's code, like tests). Any other value is refused at `checks.<i>.phase`
  (`must be one of static, exec`). A check without `phase` counts as `exec`: fail safe, because
  the judging CI job runs only `--phase static` on a PR's tree, so a check nobody classified must
  be treated as running PR code and never runs there; a forgotten key can drop a check from that
  job, never make it execute what it judges. Built-ins (`use`) are always `static` (they run only
  the CLI that runs the gate, and git) and refuse a `phase` key, also `"static"`
  (`not allowed with use; a built-in is static`). `checkPhase(check)` (core) returns the phase.
- `--phase static|exec` runs only the checks of that phase, in file order; without it every check
  of both phases runs (the stop hook passes none). With `--only` the two intersect; a selection
  with no check is refused before anything runs: with `--only` in Stage 0's words, each `--only`
  id as given (in that order, a repeated id as often as given) with its phase
  (`--phase static with --only selects no check (executes is exec, undeclared is exec)`), without
  it each check of the file (`--phase exec selects no check (feature-map is static)`); both are
  the words of Stage 0's former runner, also without `--only` since #393 (`run.test.ts` covers
  both refusals, "refuses an unknown phase and a phase that selects no check"), so a judging
  job that ran nothing cannot pass. An unknown value (also an empty one) is refused before the
  config is read: `unknown phase "later"; valid: static, exec`. `--changed` then decides per
  selected check; the budget starts with the first selected check and covers only the selection;
  a built-in needs the CLI entry script only when the selection holds one.
- `--changed [--base <ref>]` (base default: `base` of the judge's `.aletha/policy.json` when the
  file is there and names one, else `refs/remotes/origin/main`; a policy file that is there and
  cannot be read is refused before a check runs, #923): the changed files are
  those `git diff --name-only -z --no-renames --diff-filter=d <merge base of base and HEAD>`
  lists (committed and uncommitted, deletions left out, a rename under its new name) plus untracked
  files that are not ignored, sorted, relative to the work tree's top level. Per selected check: no
  `files` → `run`; no changed file matches its `files` (case sensitive, the `agentPaths` matcher
  of `policy-paths.ts`) → skipped, `– <id> (no changed files)`; matches with `changed` → `changed`
  with every `{files}` replaced by the matching files, sorted, space-separated, each single-quoted
  (`'` written `'\''`, a leading `-` prefixed `./`); matches without `changed`, or a `changed`
  command longer than 64 KiB (Linux refuses a `/bin/sh -c` argument over 128 KiB), → `run`. The
  files reach a check only through `{files}`. `--only` selects first, `--changed` then decides.
- `--edited <path…>` (#621): only the selected rows with `edit` run (core `hasEdit`, which
  `aletha hook edit` also uses, #623); the others, built-ins
  included, are not listed. Each path resolves against the working directory and is kept when it
  is a regular file inside the judged tree (`packages/cli/src/gate/run-edited.ts`). Directory
  links are resolved before checking the tree boundary; a link at the last segment, a directory,
  an unavailable path or a file outside the tree is dropped. The runner keeps each path once,
  in input order. A row with `files` gets the kept paths its globs match, one without all of them;
  `{files}` is filled in sorted order as for `changed`; none left → `– <id> (no edited files)`,
  over 64 KiB → `– <id> (edited files too long)`. Refused, nothing run: no path (commander's
  `argument missing`), with `--changed`, `--fix` or `--phase`
  (`gate: --edited and --changed exclude each other; …`), and when no selected row has `edit`
  (`gate: --edited: no selected check has an edit command (<ids>)`), as an empty `--phase` is.
- Budget: the whole run gets `budgetSeconds`, or `--budget <s>` (digits only, ≥ 1), from the start
  of the first check. Each check runs as its own process group; one still running when the budget
  ends gets `SIGKILL` on the group and is red with its output so far,
  `timed out after the gate's budget of <n> s` and
  `fix: make the check faster, narrow it with "files" and "changed", or raise "budgetSeconds" (or pass --budget <s>)`
  instead of its own fix; every later check is red with
  `not run: the gate's budget of <n> s was spent` and no fix line. The deadline is an
  `AbortSignal.timeout` whose abort kills the group (`spawn`'s own `signal` option would kill only
  the shell). When a check's shell exits, whatever it left running in its process group is killed
  too, and the result is taken when the output pipes are at their end, so it holds all the shell
  printed before its exit, also when libuv reported the exit first, as it does when another child of
  the same process ends at that moment (#1246). A process that left the group and holds the pipes
  keeps the gate waiting for one second, not longer (#282).
  A SIGINT, SIGTERM or SIGHUP to the gate while a check runs kills the check's group
  first, then ends the gate by the same signal. The handlers are installed once, before the first
  fix or check is spawned, and removed after the last (#217): a signal at the very start of a
  check kills it too (#215), and one caught as a check ends is not dropped between two checks but
  ends the gate, killing the next check's group, with no report. Checks run on the CLI's one
  process-group runner (`packages/cli/src/process`), shared with `correct propose` and `verify`.
- Report on stdout, the layout of Stage 0's former runner: one line per check (`✔ id`, `✖ id`,
  or `– id (reason)` for a skip); then for each red check a blank line, `✖ id`, its output with
  ANSI codes stripped, CRLF normalised and trimmed, capped at 40 lines plus
  `… <n> more lines (run the check alone to see all)`, `(no output)` when empty, then the runner's
  reason line if any (never cut by the cap; alone when the check printed nothing), and
  `fix: <text>` when there is one; then a blank line and `gate: GREEN` (exit 0, also when every
  check was skipped) or `gate: RED (<ids>)` naming the red checks (exit 1).
- `--durations` (Stage 0's flag, which `gate-exec` passes, #204) ends each check's line with its
  seconds, one decimal, as Stage 0 prints them: `✔ id (12.3 s)`, `✖ id (1.0 s)`,
  `– id (no changed files) (0.0 s)`. The seconds run from a check's start to its end, by a
  monotonic clock read (`performance.now()`, replaceable through `runGate`'s `clock`), never a
  timer; a timed-out check shows the time until it was killed, a skipped check and one not run
  (they never start) `(0.0 s)`. The detail blocks, `fix:` lines, the last line and the exit code
  are the same as without the flag; without it the report is byte for byte the one above. It
  combines with every other flag; `aletha hook stop` does not pass it.
- `--fix` (Stage 0's `pnpm gate --fix`): before the first check, the `autofix` command of every
  selected check that has one (selected by `--only` and `--phase`; also one `--changed` then
  skips) runs in file order through the same executor as a check (`/bin/sh -c` in the working
  directory, its own process group, the checks' environment with `NO_COLOR`, `FORCE_COLOR`,
  `ALETHA_GATE_ROOT` and `ALETHA_GATE_JUDGE`). Its exit code and output are ignored: a fix that
  fails or cannot start shows as the red check after it, as in Stage 0. Then the checks run as
  without `--fix`, and the report, the last line and the exit code come from them alone. The
  budget starts with the first fix, so a fix's time counts: one still running when the budget
  ends is killed with its group, no check runs, its check is red with
  `not run: its autofix timed out after the gate's budget of <n> s` and
  `fix: make the autofix faster or raise "budgetSeconds" (or pass --budget <s>)`, and every other
  check with `not run: the gate's budget of <n> s was spent`. Without `--fix` no `autofix` runs
  and the report is byte for byte the one of the same config without `autofix` keys. `--fix` with
  `--root` is refused before anything runs (also before `--root` is checked):
  `gate: --fix writes the tree it judges; run it without --root`, since a judge never writes the
  tree it judges. When no selected check has an `autofix` (a config without any, or
  `--only test --fix`), the run says so on stderr,
  `gate: --fix: no selected check has an autofix command; nothing was repaired`, and the report
  on stdout and the exit code stay as without `--fix`. `aletha hook stop` never passes it.
- A check that cannot start (for example in a working directory that no longer exists) is red with
  `cannot run: <error>`; one killed by a signal is red with `killed by <signal>`; one printing more
  than 256 MiB is stopped (its group killed) and red with `stopped: printed more than 256 MiB`.
  `runGate` marks a red run `unjudged` when no red check gave a verdict: only these ends, or an exit code
  126, 127 or 129 to 192. `factory smoke` then reverts nothing; the report and the exit code are the same.
- Refusals on stderr, exit 1, nothing run: `--fix` with `--root` (above); a `--root` that is not a directory (above); no config
  file (`gate: no config at <path>; create it or pass --config`); an unreadable, non-JSON or
  invalid file (`gate config invalid: <path>`, then one indented line per problem,
  `<key.path>: <message>` for schema issues, such as `checks.0.id: expected a kebab-case id (a-z,
0-9, -)` by the id rule `CHECK_ID` the planner of `aletha init` shares, a duplicate id naming
  both indexes); an `--only` list
  with an unknown id or no id (`unknown check id(s): <ids or (none given)>; valid: <ids>`); an
  unknown `--phase` or one that selects no check (above); a bad `--budget`
  (`gate: --budget must be a whole number of seconds, at least 1, not <value>`); `--base` without
  `--changed`; and for `--changed`: no git work tree, a working directory (or root) below its top
  level, a base that does not resolve to a commit (`gate: base <ref> does not resolve to a commit; run git fetch or pass --base <ref>`),
  no merge base, or a failing git listing.
- `packages/cli/src/gate/index.ts` exports the runner and the config reader for the `hook`
  module: `runGate(configPath, { cwd, root, only, phase, env, changed, base, budgetSeconds, cliEntry, durations, fix, clock })`
  returns a promise of `{ report, green, red }` (`red`: the ids of the checks that failed, in
  file order, `[]` on green; `aletha hook stop` writes them to the ticket's rounds file, #865; with
  `fix` also `fixes`, the number of `autofix`
  commands it started; and `outOfBudget`, the ids in file order, when the run is red and every
  red check is one the budget cut off: killed at the budget (a check that exited by itself as the
  budget ran out counts as finished, `packages/cli/src/gate/run-exec.test.ts`), not run, or not
  run after its autofix timed out, so nothing that finished is red; `aletha hook stop` lets such a
  stop through, #209) and rejects
  with `GateRefusal` carrying the refusal
  text, also when a selected check is a built-in and neither `cliEntry` nor `process.argv[1]`
  names the CLI; `readGateConfig(configPath, judge)` returns the parsed config of
  `configPath` resolved against `judge` or throws that `GateRefusal`.
- Groups: a check may carry `"group"`, one of `guardrails`, `evidence`, `feature-map`
  (`GATE_GROUPS` in `packages/core/src/gate-group.ts`; published as `aletha/<group>`), on a `run`
  check and on a built-in. Any other value is refused at `checks.<i>.group`
  (`must be one of guardrails, evidence, feature-map`), and so is a group on an `exec` check, which
  a `run` check without `"phase": "static"` is
  (`only on a static check; the job that publishes the groups never runs the judged tree's code`).
  A check without `group` belongs to none and still decides the exit code. Without `--results` a
  group changes nothing: report and exit code are the same.
- `--results <file>` also writes the run as JSON (`packages/cli/src/gate/run-result.ts`; schema,
  builder and the reader `parseGateResult` in `packages/core/src/gate-result.ts`; `runGate` takes
  it as `results`). `<file>` resolves against the working directory, never against `--root`. An
  existing `<file>` is removed before anything else, also before the flags are read, so a refused
  run (an invalid config, an unknown `--phase`, a bad `--budget`, …) leaves no file, also not an
  older one; refused before a check runs: an empty name (`gate: --results needs a file`), the gate
  config itself, including symbolic and hard links to it
  (`gate: --results <file>: is the gate config; name another file`), a `<file>` that
  cannot be removed, such as a directory (`gate: --results <file>: cannot be replaced (<code>)`),
  and a missing directory (`gate: --results <file>: its directory does not exist`). After the
  checks, green or red, the file is written to a new file `<file>.<random>.tmp` beside it and
  renamed, so a file or link a check left at the name is replaced and never written through; the
  report, stderr and the exit code stay as without the flag. A file that cannot be written then
  ends the run with `gate: --results <file>: cannot be written (<code>)` and exit 1, without the
  report. Content, keys in this order, two spaces, a final newline: `schema` (1); `head`, the
  commit of the judged tree (`HEAD` of the git work tree whose top level is the `--root`
  directory, else the working directory; read before the first fix or check and without the
  caller's `GIT_DIR` and its kin; uncommitted changes are not seen), `null` when that is no work
  tree, has no commit or lies below a work tree's top level; `config` with `path` (`--config` as given) and
  `sha256` (of the bytes that were parsed); `green`; `checks`, one entry per selected check in
  file order with `id`, `status` (`pass`, `skip`, `fail`), `seconds` (to the millisecond), `group`
  when it has one, `reason` for a skip and `lines` for a red check (the lines the report prints
  under its `✖ <id>`); `groups`, the three in order, each with `group`, `name`, `conclusion`,
  `checks` (every check of the config in the group, in file order) and `missing` (those the run
  did not select). A group's `conclusion` is `success` only when the config has a
  check in it and every one ran green, else `failure`: the group is empty (#1200), or one is red
  (also one the budget left unrun), missing (`--only`, `--phase`) or skipped (`--changed` found none of its
  files changed). The gate's own exit code still counts a skip as green. `parseGateResult` refuses
  an unknown key, a missing group or another order, a stored `green` or `conclusion` that the
  file's own checks do not imply, a check with a result that its group does not list, a check of
  a group with neither a result nor a `missing` entry, and an id listed twice, each as
  `<key.path>: <message>` in a `GateResultError`.
- `--record pre-push` (#866, `packages/cli/src/gate/run-record.ts`; `run.ts` only registers the
  option and wraps `runGate` in `recordedRun`): after a red run, when the judged tree (`--root`
  against the working directory, else the working directory) has a ticket branch checked out
  (`branchPrefix` of that tree's `.aletha/policy.json` + `<N>-…`; git asked without `GIT_DIR` and
  its kin, `gitEnv`, which a git hook sets), the command appends
  `{ "schema": 1, "at": …, "source": "pre-push", "red": [<ids>] }` (`roundsLine`, core) to that
  tree's `.aletha/evidence/<N>/rounds.jsonl`, `red` being `runGate`'s `red`. A green run, a branch
  that is no ticket branch, a detached HEAD and a run without the flag append nothing; a refused
  run (no check ran) records nothing either. Refused, before the config is read, exit 1:
  any other value (`gate: unknown --record "later"; valid: pre-push`) and `--record` with
  `--edited` or `--fix` (`gate: --record and --fix exclude each other; such a run is no push`).
  Recording never changes the verdict: a missing or invalid policy, a git failure (no work tree)
  or a write error records nothing and adds one stderr line after the report,
  `gate: rounds not recorded: <message>`; stdout and the exit code stay. The shared writer
  (`packages/cli/src/evidence/rounds.ts`) refuses links in the evidence path, multiple links to
  the same file and nonregular destinations. Format and counting:
  `docs/architecture/break-rate.md`, "Recording before a push".

## How to get to it (user POV)

Write `.aletha/gate.json` with the repo's checks, then run `aletha gate run` from the repo root
(`aletha gate run --only lint,test` for a subset, `aletha gate run --changed` for the files
changed since `origin/main`, `--budget 600` for more time, `--durations` for each check's
seconds, `--fix` to run the checks' `autofix` commands first). To judge another checkout with this
one's config, run from this one:
`aletha gate run --phase static --root ../pr`. During development the command is
`node packages/cli/src/bin.ts gate run`. A user sees one line per check and `gate: GREEN`, or the
output and fix of each red check and `gate: RED (<ids>)`.

For a machine-readable result, add `--results <file>`: the report and the exit code stay, and
`<file>` holds each check and one conclusion for each of `aletha/guardrails`, `aletha/evidence`
and `aletha/feature-map`, from the checks whose `group` key names it.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs gate-run`. It copies `fixtures/gate/`
(`green.json` with `always-green`; `red.json` adding `always-red`, which prints `red on purpose`,
exits 1 and has `fix: make it green`; `invalid.json`, whose second check has no `run`;
`changed.json` with `docs` on `**/*.md`, whose `changed` prints its arguments one per line and
exits 1, and `code` on `**/*.ts`; `slow.json` with `budgetSeconds: 1`, `slow` waiting 30 s and
`after`; `phases.json` with `reads` (`phase: "static"`), `executes` (`phase: "exec"`) and
`undeclared` (no phase); `phase-invalid.json` with a `phase` on a built-in and `phase: "later"`)
into an `aletha-verify-*` temp directory and asserts the whole output and exit code of:
the green report; the red report; the refusal of `invalid.json` naming `checks.1.run`; the refusal
without a config; with `red.json` copied to `.aletha/gate.json`, `--only always-green` green and
`--only always-red,always-green` in file order; `--only nope` and `--only ,` refused. Then it
writes `edges.json` into the copy and asserts its exact report: a check that reads a file in the
working directory is green, a check printing `NO_COLOR` and `FORCE_COLOR` shows `10`, ANSI codes,
CRLF and stderr arrive cleaned and in order with the check's `fix:`, 45 lines are cut to 40 plus
`… 5 more lines`, a silent red check shows `(no output)`, and a shell killed by `SIGKILL` shows
its output and `killed by SIGKILL`. Then `slow.json`: `slow` timed out after 1 s with the budget
fix, `after` not run. Last, in a second copy: `--changed` refused outside a git work tree; then,
made a git repo with `refs/remotes/origin/main` at its first commit, a changed `README.md` and an
untracked `it's a note.md` are printed by `docs` while `code` is skipped; a base that does not
resolve (`--base refs/remotes/origin/nope`) is refused. Then `--edited`, in a copy of
`fixtures/gate/edited/` (`no-todo` with `files: ["src/**"]`, `count` without `files`, `full`
without `edit`): `src/clean.txt` green with `--only no-todo`; `src/todo.txt`,
`src/-dash todo.txt`, `README.md`, `../green.json` and `src` give `no-todo` the two `src/`
files, sorted, and `count` the three files inside the tree; `README.md` alone skips `no-todo`
(outside its globs); `--only full` (no `edit`) and `--edited` with `--changed` refused. Then
built-ins, each next to its standalone
command on a copy of `fixtures/feature-map/repo` (one map `greet.md` covering `src/greet/**`)
with `builtins.json` and `drift.json` copied in: `map lint` and `aletha/map-lint` green; after a
`TODO` in `greet.md` both red, the report holding exactly the standalone output and Stage 0's
fix. Made a git repo (`refs/remotes/origin/main` at the first commit): `map drift` and
`aletha/map-drift` green, also with `--changed` (run, not skipped); after a committed change to
`src/greet/index.js` both red, the same way. Then the built-ins `aletha/corrections`,
`aletha/skills` and `aletha/codeowners` (`builtins-self-host.json`) in another copy of
`fixtures/gate/` with this repo's `.agents/skills`, `.aletha/corrections.jsonl`,
`.aletha/policy.json` and `.github/CODEOWNERS` copied in and `git init` run (`gate codeowners
--check` lists the tree's files with git), and again in its subfolder `judged/`:
each standalone command green and the three green; after a `not json` queue line, a skill
`bad-skill` named `other-name` and `/extra @someone` appended to `CODEOWNERS`, each standalone
command red and the three red, each block exactly the command's output without `skills lint`'s
count line and `gate codeowners`' `  fix:` line, then the built-in's fix; `--root judged` green
while the caller's files are broken, and red on all three once `judged/` is broken the same way.
In the first copy it also asserts the refusals of `run` with `use`, an unknown `use`, `dir` on
`aletha/map-drift`, `files` with `use` and `autofix` on each of the three new built-ins, and the
phases: `--phase static` runs `reads`, `--phase exec` runs `executes` and `undeclared`, no
`--phase` runs all three, `--phase exec --only reads,undeclared` runs `undeclared`,
`--phase static --only executes,undeclared` and `--phase later` are refused, `phase-invalid.json`
is refused at `checks.0.phase` and `checks.1.phase`, and `--phase exec` on `builtins.json` is
refused because its built-in is static. Then `--root`, in a third copy of `fixtures/gate/`
(`root-tree/` holds `judged-tree.txt` and a permissive `.aletha/gate.json` with one green
check), with `judge.json` written into the copy (`judged-tree` tests for `judged-tree.txt`,
`variables` that the check's directory is `ALETHA_GATE_ROOT`, which holds that file, and that
`ALETHA_GATE_JUDGE` holds `judge.json`; `changed` prints the changed `*.txt` files): with
`--root root-tree` all three green; without it, `--only judged-tree,variables` both red; with
`ALETHA_GATE_ROOT=/nowhere ALETHA_GATE_JUDGE=/nowhere` in the environment still green;
`--phase exec --only judged-tree` runs that one check; `--root root-tree` without `--config`
refused for the missing `.aletha/gate.json` of the caller; `--root no-such-tree` and
`--root judge.json` refused; `--changed --root root-tree` refused naming `--root root-tree`, and,
once `root-tree` is a git repo with a changed `judged-tree.txt`, `changed` printing that file
while the caller's directory is no repo. Last, `fixtures/feature-map/repo` copied to `maps-tree/`
(a git repo): `builtins.json --root maps-tree` green; after a committed change to
`src/greet/index.js`, `drift.json --root maps-tree` red naming `greet.md`; after a `TODO` in the
map, `builtins.json --root maps-tree` red naming it. `--durations` is driven next to the green,
the red and the `slow.json` reports, `--changed` and `--root root-tree --phase exec --only judged-tree`:
the same exit code, every status line ending with ` (<n.n> s)`, `(0.0 s)` for the skipped `code`
and the unrun `after`, and without the seconds exactly the report without the flag. Last, `--fix`
in a fourth copy of
`fixtures/gate/` (`fix.json`: `marker` runs `test -f fixed.txt`, its `autofix` writes that file,
its `fix` is `aletha gate run --fix`; `autofix-use.json`: `autofix` on `aletha/map-lint`):
without `--fix` `marker` red and no `fixed.txt`; `--fix --root .` refused with no `fixed.txt`;
`--fix` green with `fixed.txt` written; `autofix-use.json` refused at `checks.0.autofix`; and
`hang.json`, written into the copy (`budgetSeconds: 1`, an `autofix` of `sleep 30`), with `--fix`
red as `not run: its autofix timed out after the gate's budget of 1 s` with the autofix's fix.
`green.json` with `--fix`, which has no `autofix`, stays green and adds the stderr line
`gate: --fix: no selected check has an autofix command; nothing was repaired`.

Last, groups and `--results`, in a fifth copy of `fixtures/gate/` (`groups.json`: `format` without
a group, `lint` and `ratchet` green in `guardrails`, `proofs` red in `evidence` printing
`P1: stale`, all static; `group-invalid.json`: `lint` with the group `security`, `test` an exec
check with a group): `groups.json` prints the same red report with and without
`--results result.json`, and no file without it; the file has no commit (the copy is no git
repository), `green: false`, `aletha/guardrails` `success`, `aletha/evidence` `failure` and
`aletha/feature-map` `failure` (no check of the config is in it). With `--only lint` the gate is green and the file says `failure`
for `guardrails` (missing `ratchet`) and `evidence` (missing `proofs`). `group-invalid.json` with
`--results result.json` over a stale `result.json` is refused at `checks.0.group` and
`checks.1.group` and leaves no file; `--results out/result.json` is refused for the missing
directory. `red.json --results` prints exactly the red report. Made a git repository,
`green.json --results` names the copy's `HEAD` as `head`, all three groups `failure`, since `green.json` has no group. The driver
prints the file's commit as `HEAD`, `none` or `another commit`, never the id.

Last, `--record pre-push`, in a sixth copy of `fixtures/gate/` whose `record/` (only
`.aletha/policy.json`, prefix `bot/`) is made a git repo on ticket branch `bot/7-probe`:
`red.json --root record --record pre-push` prints exactly the red report with exit 1,
`green.json` the same way the green one; the driver then prints `record/`'s `rounds.jsonl` and
asserts it holds one line, `pre-push` with `[always-red]`. Refused: `--record later` under
`--root record`, and, in `record/`, `--record pre-push` with `--fix` and with `--edited`. The red
run then prints exactly the red report on `main` and on a detached HEAD, and the red report plus
one `gate: rounds not recorded: …` line with `{}` as the policy and on branch `bot/8-unwritable`
whose bundle path `.aletha/evidence/8` is a file; after all these the rounds file still holds
its one line. In the copy itself, no git repo, `red.json --record pre-push` prints the red report
and `gate: rounds not recorded: .aletha/policy.json is missing`, and, with `record/`'s policy
copied in, ``gate: rounds not recorded: `git symbolic-ref HEAD` failed: …``, each exit 1.
`run-record.test.ts` also runs it with `GIT_DIR` and `GIT_WORK_TREE` naming another repository
on another ticket branch, as inside a git hook: only the judged tree's ticket gets the line.

Then local mode: a temp git repository `app` holding only the sources of
`fixtures/feature-map/repo` (no Aletha file), and its local folder under a temp `ALETHA_HOME`,
made by hand (no `init --local` yet) with `fixtures/policy/valid/.aletha/policy.json`, an empty
queue, the skill `verify-demo` (a `SKILL.md` and the fixture's feature map) and a gate config the
driver rewrites. From `src/greet`, a row printing `$PWD`, `$ALETHA_GATE_JUDGE` and
`$ALETHA_GATE_ROOT` shows exactly the work tree's top level, the local folder and the top level
again. With the rows `corrections`, `skills` and `feature-map`, `gate run` from `src` is exactly
green; after a line `not json` in the local folder's queue it is red on `corrections` only, its
block exactly what `correct check --file <local folder>/.aletha/corrections.jsonl` prints (naming
that file) plus the fix. The work tree's `git status --porcelain` is empty at the end.

## Gotchas

- The workflow `aletha gate workflow` prints (#466) runs `gate run --results` in a job `judge`
  without write permission and hands the file to a second job as an artifact: the results file
  is read by a job that did not write it. What that reader may trust is in
  `docs/architecture/gate-workflow.md`, "Still exposed".
- A check that cannot start cannot be produced through the CLI, whose working directory always
  exists; `packages/cli/src/gate/run.test.ts` covers it through `runGate` with a missing `cwd`.
  The test file also proves that a timed-out check's background child, a finished check's
  leftover process, and the running check of a gate ended by SIGTERM are gone afterwards, also
  for a SIGTERM raised inside the gate's `spawn` of the check and for one raised as the first of
  two checks exits, and that a process that left the
  group does not hold the gate. It waits on the process itself, not on a timer: the check opens a
  FIFO's write end (`exec 3>x.fifo`, or fd 3 handed to the shell at spawn) before it starts the
  process, so the test's read of the FIFO ends exactly when the process does (#407); vitest's
  `testTimeout` bounds the wait.
- A process that leaves the check's process group (`setsid`, a daemon) is out of the runner's
  reach: it outlives the check and the budget (the gate no longer waits for it). A SIGKILL to the
  gate cannot be handled, so it leaves the running check behind.
- `--changed` trusts the local `refs/remotes/origin/main`: moving that ref drops changes from the
  list and skips checks. It narrows a local stop gate; it is no merge decision, which CI's full
  gate makes.
- `--changed` must run from the work tree's top level: git lists names relative to it, and checks
  run in the working directory (with `--root`, in the root). A stop hook runs there anyway.
- With `--changed --root`, the judge's policy can name `refs/heads/trunk` even if the judge is
  not a Git repository. The ref must exist in the judged tree, which need not have `origin/main`.
- `ALETHA_GATE_ROOT` and `ALETHA_GATE_JUDGE` are absolute but not resolved through symlinks
  (`path.resolve`): on macOS a check's `pwd -P` under `/var/…` prints `/private/var/…`.
  `aletha hook stop` passes no root, so its checks see the work tree in both.
- The budget starts with the first check, or with `--fix` with the first fix; reading the config
  and listing the changed files are not counted. Checks and fixes run one after another, never in
  parallel.
- `--fix` with `--changed`: the changed files are listed before the fixes run, so a file a fix
  creates is not among them; every selected check's `autofix` runs in full (it has no `{files}`).
  The `run.test.ts` cases for `--fix` prove the order, the environment, the selection, an ignored
  failing fix, the byte-identical report without `--fix` (also with `--durations` and a fixed
  clock), the refusal with `--root`, and that a hanging fix's background child is gone afterwards.
- This repo's `.aletha/gate.json` carried no `autofix` until #385: its `format` and `lint` rows
  got theirs (Stage 0's `prettier --write .` and `eslint . --fix`) where `pnpm gate` switched to
  the product (tracker #247). The drift guard `tools/gate/gate-json.test.mjs` allowed only the
  row keys in its `ROW_KEYS` (`id`, `phase`, `run`, `fix`) until that ticket added `autofix`;
  since #404 it pins every row whole instead (`PINNED`).
- The report keeps the layout of Stage 0's former runner, which had no `--changed`, budget or
  unrun checks: a skipped check is a skip line, a timed-out and an unrun check are red with the
  reason line as their output. Until #404 a parity test in `run.test.ts` compared each report
  with the runner's byte for byte; since the runner is gone, "the report layout" there pins the
  same reports as text (red with the 40-line cap, ANSI and CRLF stripped and `(no output)`, green,
  `--root` from outputs only the judged tree holds, budget, `--durations` with a fixed clock).
  The refusal of a root that is not a directory quotes only the argument.
- Without `--only`, a phase that selects nothing is refused in the product's own words
  (`--phase exec selects no check (…)`).
- `--durations`: the test gives each check its seconds through a fixed clock (read only around a
  check that starts) and pins the report for a passing, a skipped, a red, a timed-out and an unrun
  check. Real seconds are not deterministic, so the driver asserts their form and that stripping
  them gives the report without the flag.
- Commands are shell text: a `node -e` script in a fixture is wrapped in double quotes, so it must
  not contain `$`, `"` or a backtick. Fixture commands use `node -e` so they behave the same on
  macOS and Linux.
- Adopting repos list `.aletha/gate.json` in `protectedPaths`; this repo does too.
- This repo's rows `feature-map` and `map-drift` are the built-ins since #392; Stage 0's wrapper
  (`tools/gate/checks/feature-map.mjs`) ran the same commands through the vendored bundle and is
  gone. Before the swap both gates gave the same report and exit code on this repo, clean, with a
  placeholder in a map, and with a covered file changed alone, also under `--root` in CI's layout.
  In this repo the running CLI is the vendored bundle of the judging checkout. Since #593 the rows
  `codeowners` and `corrections` are the built-ins `aletha/codeowners` and `aletha/corrections`
  with Stage 0's fix texts as their own `fix`; side by side, locally and in CI's layout, the old
  and new rows gave the same verdict and exit code on 25 cases but one, the wording differing
  only on `codeowners`' lines (the `codeowners: ` prefix, its read and policy errors) and on a
  queue that is a directory. The one: a file name that is not valid UTF-8, which Stage 0's
  `codeowners` refused and the built-in accepts; `dead-code`, `repo-files`, `secrets` and
  `actions-pinned` still refuse it. Since #599 the row `skills` is the built-in `aletha/skills`
  with Stage 0's fix text; side by side the old and new rows gave the same exit code on 33
  cases but six, listed in `fixtures/skills/cases/README.md` ("Former Stage 0 cases").
- A built-in is a child process, not an in-process call: only a child can be killed at the
  budget's deadline, and the command's `console` output and `process.exitCode` stay its own.
- `aletha/codeowners` reads the judged tree's `.aletha/policy.json`, not the judge's, as Stage
  0's `loadPolicy(root)` did: the check asks whether `CODEOWNERS` matches the policy in the same
  tree. Who may merge a policy change is decided by the base branch's policy in
  `protected-paths` and by GitHub reading `CODEOWNERS` from the base branch, so this is no hole.
- `aletha/skills` runs `skills lint --root .` without a directory, so a missing `.agents/skills`
  passes as in Stage 0, and it reads the skills of the judged tree itself, never those of a git
  repository around it (#559): a judged plain folder with an invalid skill is red, one without
  `.agents/skills` is green (`run-builtin.test.ts`).
- `aletha/skills` reads block-scalar descriptions, indented lines and unindented list items that
  Stage 0's former check refused or skipped (`fixtures/skills/cases/README.md`).
- `aletha/map-drift` judges `git diff <base>...HEAD`, committed changes only, like
  `aletha map drift`: an uncommitted change to a covered file does not drift until committed.
