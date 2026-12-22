# One command and the CI jobs

- **One command.** `pnpm gate` (`node tools/gate/launch.mjs`, #385) without flags runs every check
  of both phases. It runs that way in `.githooks/pre-push` and locally, and as
  `pnpm gate --phase exec --durations` in `gate-exec`. Since #670 such a plain gate (also the
  pre-push hook's and `ship`'s own run) is two runs of the bundle side by side, one with
  `--phase static` and one with `--phase exec`: the product's runner takes one child at a time,
  so the static rows would otherwise wait for the suite, or the suite for them. The launcher
  merges the two reports into one: the status lines of the static rows, then `test`'s, then the
  red rows' detail blocks in that order, and one verdict, `gate: GREEN` or `gate: RED (<ids>)`
  with the static ids first (before #670 the rows came in the config's order, `test` fourth).
  `--durations`, `--budget`, `--root` and a bare `--` leave the gate plain; any other flag
  (`--phase`, `--only`, `--changed`, `--base`, `--edited`, `--fix`, `--results`, `--config`,
  `--help`, an unknown one) keeps it one run, and `--budget` holds for each of the two runs. The
  merged run exits 0 only when both runs do; when one of them gives no verdict (a refusal, a
  missing bundle, a crash), it exits 1 with that run's cause as the last line, after the other
  run's report without its verdict line when that is green, so that no stream ends in a green
  verdict; two runs that print the same cause print it once; a
  signal is passed on to both. Measured on the 10-core machine with 7 workers, three runs each
  in turn: the phases one after the other 83.4 to 86.4 s (static 23 to 24 s, then `test` 59 to
  63 s), side by side 66.5 to 69.4 s. The launcher keeps no gate logic: each run is
  `node tools/vendor/aletha.mjs gate run <flags>` of its own checkout, with that checkout's top
  level as working directory, so bundle, `.aletha/gate.json` and the Stage 0 scripts the rows
  call all come from the judge; `--root <dir>` is resolved against the caller's directory and
  passed on absolute (`node base/tools/gate/launch.mjs --phase static --root pr` judges `pr/` with
  `base/`'s bundle, config and rows). It passes `--budget 1200` unless the caller gives
  `--budget`: the config's `budgetSeconds` of 150 is the stop hook's limit, under which
  `gate-exec`'s `test` check alone (120 to 356 s on the runner) would time out; 1200 s is
  `gate-exec`'s `timeout-minutes: 20`, and it covers `--fix`'s repairs too. It fails closed as
  the stop hook's launcher does: exit 0 only when the bundle exits 0 and its last line is
  `gate: GREEN`; a red report (`gate: RED (<ids>)`, exit 1) and a refused flag or config (the
  bundle's message on stderr, exit 1) pass through unchanged; a missing bundle, a crash, another
  exit code or an exit 0 without that line exits 1 with the cause and
  `restore it with git checkout origin/main -- tools/vendor/aletha.mjs`. `--help` runs no gate:
  the bundle's usage passes through with exit 0 (it names the config's budget as the default;
  through the launcher it is 1200 s), anything else it prints is judged as above. What the switch
  from Stage 0 changed for a caller: a check Stage 0 skips
  (`evidence` and `review` off a ticket branch, `evidence` inside an evidence run, `review`
  without a changed file) shows as `✔ <id>`, with the same verdict; `--fix` runs the `autofix`
  of the selected rows only (`format`: Prettier `--write`, `lint`: ESLint `--fix`, Stage 0's
  former commands, pinned in `tools/gate/gate-json.test.mjs`; Stage 0's own `--fix` went in #393)
  where Stage 0 ran both fixers
  whatever `--only` selected, says so on stderr when the selection has none, and is refused with
  `--root` (a judge never writes the tree it judges); an unknown flag, a value flag without its
  value and a `--root` that is no directory are refused in the product's words
  (`error: unknown option …`, `gate: --root … is not a directory`) instead of Stage 0's; `--row`
  was the flag of Stage 0's former runner and not the launcher's; `--budget`, `--changed`,
  `--base` and `--config` are the product's flags. Unknown ids, an empty selection, `--phase` that
  selects nothing, every report line, the last line and the streams (report on stdout, refusals on
  stderr) keep the words of Stage 0's former runner. The Claude Code and omp stop hooks run the
  checks through the product (#246):
  `tools/hooks/stop.mjs` launches `node tools/vendor/aletha.mjs hook stop`, which runs
  `gate run --changed` over `.aletha/gate.json` (no row sets `files`, so `--changed` drops no
  row; no row runs Stage 0's runner since #403, which #404 deleted; `feature-map` and `map-drift`
  are the built-ins `aletha/map-lint` and `aletha/map-drift` since #392, and since #393
  `format`, `lint` and `boundaries` run the tree's tool and `typecheck` and `test` the judge's
  scripts `tools/gate/checks/typecheck.mjs` and `tools/gate/checks/test.mjs`, since #394
  `dead-code`, `repo-files`, `secrets` and `actions-pinned` the judge's
  `tools/gate/checks/<id>.mjs`, since #593 `codeowners` and `corrections` the built-ins
  `aletha/codeowners` and `aletha/corrections`, since #599 `skills` the built-in `aletha/skills`,
  since #403 `evidence` the built-in `aletha/evidence` and `proof-rules` the judge's script;
  [Self-hosting](self-hosting.md)) one check after another within the config's `budgetSeconds`
  of 150, leaving out the checks the config's `stop.skip` names: here `test` (#561), so the stop
  gate runs the 17 `static` rows, the same checks as CI's `gate`, and the suite runs in pre-push,
  for every push that publishes commits, and in `gate-exec` only
  ([Self-hosting](self-hosting.md)). A spent budget shows the checks that ran, the one that timed
  out and the ones not run; since the promote of #571 (#209) it lets the stop through when no
  check that finished is red (no round counted), and blocks it like a red verdict otherwise.
  Both launchers start the bundle as the leader of its own process group and pass the first
  SIGINT, SIGTERM or SIGHUP they get on to it (#532; `runForwarding` in `tools/lib/sh.mjs`, the
  handlers installed before the spawn; later signals are not passed on): the bundle ends its
  checks' groups and itself; a bundle that has not ended 5 s later gets SIGKILL to its pid (its
  checks' groups, which only it ends, then stay); only then does the launcher end, by the same
  signal (a shell reports 143 for SIGTERM, 130 for Ctrl-C). `pnpm gate` first prints what the
  bundle printed and `gate: ended by <signal>, passed on to …; no verdict` on stderr; the stop hook
  prints nothing, since the harness that ended it reads no verdict (omp's `spawnSync` timeout of
  180 s closes its pipes). Ctrl-C during `git push` reaches the launcher's group only, so the
  bundle gets it once.
  Since #387 the judging job `gate` runs the same launcher, the default branch's. CI splits the
  checks into two jobs of `.github/workflows/gate.yml`:
  - **`gate`**, a required status check on `main`, checks out the PR head into `pr/` and the
    default branch's current tip (`tools/`, `.nvmrc`, `.aletha/policy.json` and
    `.aletha/gate.json`, sparse) into `base/`. Not `pull_request.base.sha`, which stays at the
    commit the PR was opened or last pushed against, and not the PR's target branch, which any
    pushed branch can be. It runs
    `node base/tools/gate/launch.mjs --phase static --only repo-files --root pr` before anything
    is installed, installs `pr/` with `--frozen-lockfile --ignore-scripts` and without a
    dependency cache (a cache entry from a PR-scope run is restored first and is PR-controlled),
    then runs `node base/tools/gate/launch.mjs --phase static --root pr` and
    `node base/tools/ticket.mjs coverage --root pr` (read-only token; the issue's repo comes from
    the base's policy). The judge is all `base/`'s: the launcher, the bundle
    `tools/vendor/aletha.mjs` it runs, the `.aletha/gate.json` whose static rows it selects, the
    policy, and the scripts each row calls with `ALETHA_GATE_JUDGE` set to `base/`
    (`node "$ALETHA_GATE_JUDGE/tools/gate/checks/<id>.mjs" --root "$ALETHA_GATE_ROOT"` for
    `typecheck`, `dead-code`, `repo-files`, `secrets` and `actions-pinned`; the `repo-files`
    step runs that script of `base/`, which needs nothing installed in `base/` or `pr/`). A PR that
    drops or weakens a row of its own `.aletha/gate.json`, or changes its own launcher, bundle or
    `tools/`, is still judged by the default branch's ([Base judges PR](base-judges-pr.md)). There
    is no bootstrap any more (#77): a `base/` without `tools/gate/launch.mjs` fails the first
    step. Both gate steps pipe the launcher's output through `tee` and are green only on exit 0
    with `gate: GREEN` as the last line, a second guard behind the launcher's own (it exits 1 when
    the bundle exits 0 without that line, and appends a line naming the cause). The job executes
    the base's launcher, bundle, Stage 0 code and scripts (dependency-free, so `base/` needs no install),
    the tool packages from `pr/node_modules` (pinned by the protected `pnpm-lock.yaml` and root
    `package.json`, so they differ from `main` only in a human-merged PR; the `repo-files` step
    keeps committed `node_modules` entries out, since dependency-cruiser loads its optional
    transpilers from there at startup), pnpm in the version the protected root `package.json`
    names, and the PR's protected config that loads code: `eslint.config.js`,
    `eslint.config.ratchet.js` and `.dependency-cruiser.cjs`. The rows `format`, `lint` and
    `boundaries` run `pr/node_modules/.bin/prettier`, `eslint` and `depcruise` themselves, in
    `pr/`, with `pr/`'s config named on the command line (#393), as Stage 0 ran them before; a PR
    that changes that config is judged with it and, the config being protected, waits for the
    owner's merge (`protectedPaths` in `.aletha/policy.json`, `.github/CODEOWNERS`, the
    `protected-paths` check). `tsc --noEmit`, Prettier,
    dependency-cruiser and the Stage 0 checks otherwise only read PR files. Against Stage 0's
    report the launcher's differs only as listed above ("What the switch from Stage 0 changed"):
    a check Stage 0 skips shows `✔` where Stage 0 printed `–` with a reason (`evidence` and
    `review` off a ticket branch, on a push or a dispatch; `review` without a changed file, on a
    Markdown-only PR), with the same verdict.
    The workflow also runs on `edited`, so a PR retargeted to `main` is judged again instead of
    keeping a verdict from a run against another base branch. An edit of the title or body alone
    runs no job (#96, [Which event runs which job](security-checks.md)).
  - **`gate-exec`** checks out the PR head, installs it the same way (with the dependency cache),
    runs `pnpm gate --phase exec --durations` and `node tools/evidence.mjs rerun --check`, on pull
    requests and dispatched runs only (#357: not on a push to `main`, see [Which event runs which
    job](security-checks.md)), then builds and uploads the evidence page ([Evidence page in
    CI](evidence.md)). No `run:` step gets a token (the upload action authenticates with the
    runner's runtime token). It is a required check, next to `gate` and `workflow-lint`. Between the
    exec gate and the evidence re-run,
    `pnpm exec playwright install --with-deps --only-shell chromium` fetches the browser for proofs
    (#156): Chrome Headless Shell and FFmpeg (video) from Playwright's CDN, at the builds the exact
    `playwright` root devDependency names (the lockfile pins the version, the version pins the
    browser revision), plus their OS libraries through apt. The step is uncached: restoring browsers
    takes about as long as downloading them, the OS libraries cannot be cached
    ([Playwright: CI](https://playwright.dev/docs/ci), "Caching browsers"), and a cache entry a
    PR-scope run saves is PR-controlled. Only proofs may launch a browser, never unit tests, so
    `pnpm gate` runs without one (in `gate`, the stop hook and pre-push); the exec gate runs before
    the browser is installed, so a unit test that launches Playwright's bundled browser fails there.
    On a developer or agent machine the browser comes from
    `pnpm exec playwright install --only-shell --no-remove chromium`,
    once per machine, into Playwright's shared cache outside the repo; `--no-remove` keeps the builds
    other Playwright installations use. A proof without it fails with one line naming that command
    (`fixtures/playwright/probe.mjs`).
- **Red main line.** A failing `gate` run on a push to `main`, a failing `gate`, `gate-exec` or
  `workflow-lint` in a `gate.yml` run dispatched on `main`, and a failing daily or dispatched
  `audit` of `main` (`audit.yml`) open
  a `main-red` issue, unless the Actions bot has one open already (`--author app/github-actions`:
  a label set by hand does not keep a red `main` unreported, #96); `node tools/ticket.mjs next` returns it before any other ticket. Only an
  issue the Actions bot filed counts (`trustedMainRed`): a `main-red` label set by anyone else
  lifts no `start` rule.
