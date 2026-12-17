# `gate-exec` time

- **`gate-exec` time (#204).** The job's limit is `timeout-minutes: 20`, close to three times its
  longest measured run: a real hang is still stopped, and the growth of the next weeks does not
  cancel a required check. Measured from the step times and logs of the ten last successful
  pull-request runs before #204 (2026-11-22, 09:17 to 13:28 UTC, runs 45006792418 to
  45027661348, tickets #155, #158 twice, #159, #160, #163, #165, #167, #173, #195), in seconds:

  | Step                                                        | min | median | max |
  | ----------------------------------------------------------- | --: | -----: | --: |
  | Set up job, checkout, pnpm and Node setup                   |   8 |    9.5 |  11 |
  | `pnpm install --frozen-lockfile --ignore-scripts`           |   2 |    3.5 |   4 |
  | Gate, exec phase: its only check, `test` (the whole suite)  | 120 |  149.5 | 186 |
  | Install the browser for proofs                              |  13 |     14 |  16 |
  | Re-run evidence, all proofs                                 |  63 |    170 | 220 |
  | of which a `pnpm gate` proof that includes `test` (8 of 10) | 132 |    168 | 213 |
  | of which every other proof                                  |   0 |     11 | 116 |
  | Whole job                                                   | 224 |    345 | 437 |

  Such a whole-gate proof runs the suite a second time on the same tree: 43 to 49 % of the job,
  the largest avoidable cost (#206). It took 12 to 31 s (median 19) longer than the exec gate step
  of the same run, roughly the static checks it adds. Other proofs are cheap unless they drive a
  browser (`drive web`, up to 116 s in one run). The exec gate prints each check's seconds
  (`✔ test (149.2 s)`, flag `--durations` of `aletha gate run`), and the evidence re-run prints
  one line per proof, whose log timestamps give each proof's time: the next measurement is a log
  read. Without `--durations` the report stays the one the product runner's report tests pin
  byte for byte (the layout of Stage 0's former runner).

  Since #226 the suite runs once per `gate-exec` run (the exec gate) and once per `ship` (the
  pre-push gate, or `ship`'s own run of `node tools/gate/launch.mjs` when the hook will not run):
  `node tools/evidence.mjs run` refuses, before it executes anything, a proof that runs the gate's
  `test` check on the checkout (with neither `--phase` nor `--only`, with `--phase exec`, or with
  an `--only` list that contains `test` and no `--phase static`) or vitest without a file filter,
  and names the replacement (`tools/lib/proof-command.mjs`; a proof expecting a non-zero exit, a
  gate with `--root` naming another tree than `.` or `--config` another file than
  `.aletha/gate.json`, a pnpm call with `-C`, `--dir`, `--filter` or `-r` (another directory or
  package) and anything inside a `with-copy.mjs` argument are not refused). Since #386 every way
  into this checkout's gate counts, with the same selection rules and the same replacement:
  `pnpm gate` and `node tools/gate/launch.mjs` (the launcher, #385), the `test` row's script
  `node <any path>/tools/gate/checks/test.mjs --root <tree>` (#393; before, Stage 0's
  `node tools/gate/run.mjs`, which had no `test` check after that and was deleted in #404), and
  the product CLI's
  `gate run` as `node tools/vendor/aletha.mjs gate run`, `packages/cli/src/bin.ts gate run`
  (executable, or through `node`) or the `aletha` bin; each `node` form and the bin also through
  `pnpm exec` or `npx`. `--changed` still runs the `test` row (it sets no `files`), and `--fix`,
  `--durations`, `--budget` and `--base` select nothing. A ticket's tests are proven by
  path, and its last proof is `pnpm gate --phase static`. That proof is still worth its 12 to
  31 s: the job `gate` runs the static checks with `main`'s `tools/`, so the proof's re-run in
  `gate-exec` is the only place CI runs the branch's own versions of them (a branch that changes a
  check under `tools/` sees it run on its own tree), and it includes `review`, so it passes only
  after the review. The test suite itself is proven by the
  exec gate of `gate-exec` alone. Since #229 the rule (the same function) also holds for the
  stored record: the `evidence` check of `gate` reads each run's `command` and `expectExit` as
  data and refuses a run the rule refuses, naming the run, its command and the re-capture, so a
  run captured with older tools or edited by hand turns `gate` red; `rerun`, also `rerun --check`
  in `gate-exec`, refuses such a record before it executes any proof, so `gate-exec` does not run
  the suite a second time while `gate` is red. Only the record of the branch's own ticket is
  judged, as for everything else the check reads: records of earlier tickets stay as they were and
  are never judged or re-run (when #229 started, 57 of the 101 records on `main` held a run the
  rule refuses, all from before #226).

  Since #280 `run` also prints a `warning:` line, never a refusal, when a proof that expects exit 0
  has an `--expect-output` pattern that matches on its own a part of the output the command prints
  whatever it measured (a table header, i.e. a line of at least three `,` or tab separated fields
  none of which starts with a digit, followed by a row of as many of which one does, or a `usage:`
  line and the indented lines after it), naming the run, the pattern, the line and the fix (anchor
  the pattern on the measured value), while the record, `rerun` and the gate stay as they were
  (`tools/lib/expect-output.mjs`; on `main` it flags 3 of the 524 recorded runs with a pattern,
  each a column name, and the reviewer-caught patterns of #255 and #257).

  Since #303 vitest's workers, and every process a test starts with the test's environment, run
  with Node's compile cache: `vitest.config.ts` sets `test.env.NODE_COMPILE_CACHE` to
  `aletha-node-compile-cache` under the OS temp dir (`/tmp` on the runner, `$TMPDIR` on macOS),
  outside the repository and outside git. Node stores V8's compiled code (for a `.ts` file also
  its type-stripped source) per module, keyed by the module's absolute URL and checked against a
  hash of its source and of the entry itself; it writes an entry to a temporary file and renames
  it, in one folder per Node version, architecture, V8 cache tag and user id
  ([Node 24: module compile cache](https://nodejs.org/docs/latest-v24.x/api/module.html#module-compile-cache),
  `src/compile_cache.cc`). So worktrees that run tests at once share the directory without
  touching each other's entries, a stale or damaged entry is compiled afresh, and no test result
  depends on the cache (`tools/gate/checks/test-env.test.mjs`). The entries are code Node runs:
  on a Linux machine shared with untrusted users, whose `/tmp` anyone can write, set `TMPDIR` to a
  private directory; macOS's `$TMPDIR` is per user and the runner is thrown away after the job.
  Almost every test helper builds its child's environment from `process.env` (the `ENV` objects
  of the CLI tests drop only `GIT_*` and similar variables), so the variable reaches the children;
  a few start Node from a scratch environment and so without it, for example the `review.mjs hash`
  call in `tools/evidence.test.mjs` and some launcher and token tests under `tools/identity/` and
  in `tools/ticket/commands/scenarios.test.mjs`. The gain is in starting the CLI from TypeScript
  sources: on the 10-core arm64 machine at load about 9, `node packages/cli/src/bin.ts policy check`
  took 209 ms per start without the cache and 119 ms warm (ten starts each), a plain `.mjs` tool
  64 ms either way; the CLI tests of `map`, `ratchet`, `correct`, `evidence` and `hook` (249 tests,
  two workers, load 3 to 12) took 32.0 and 32.6 s without it and 21.3 and 26.6 s with it, tools
  tests with plain `.mjs` children no measurable change. On the runner every job starts with an
  empty cache: the first start of each module pays the cold cost and writes the entry when it exits,
  every later start in the same job reads it. Measured on the PR of #303 with one vitest worker,
  as `gate-exec` runs on `main` before #281 gives it two: the `test` check (`✔ test (N s)`) took
  156.2 and 205.1 s on its first two runs (45204068232, 45205338963), against 237.8 to 356.6 s,
  median 318.8 s, on the ten pull-request runs before it with one worker (45195952047 to
  45203149144, 2026-11-23, 14:36 to 15:15 UTC; #281's two-worker runs left out). The runner's
  own spread is large (the ten runs vary by half), but both runs are below the fastest of the ten:
  36 and 51 % less than the median.

  Since #670 the suite does about half the process starts' work, and the pre-push gate takes
  about 60 % less time. What changed, each measured on the 10-core arm64 machine (4 performance
  and 6 efficiency cores, macOS, Node 24.14.1, vitest 5.1.0) on 2026-12-06 against `main` at
  `fe5ed430` (6117 tests in 194 files):

  | What                                               | Before                           | After                    |
  | -------------------------------------------------- | -------------------------------- | ------------------------ |
  | One CLI call in a test                             | 362 ms (`node bin.ts --version`) | 3.9 ms (`runCli`)        |
  | One `git rev-parse HEAD`                           | 12.9 ms (`/usr/bin/git`)         | 6.0 ms (the binary)      |
  | `tools/evidence.test.mjs`, 68 tests, alone         | 48.7 s                           | 23.5 s                   |
  | `tools/ticket/keep-current-run.test.mjs`, 26 tests | 47 to 57 s                       | 19.9 s                   |
  | The suite alone, summed file time                  | 856 s (5 workers)                | 468 s (9 workers)        |
  | The suite alone, wall                              | 148 to 182 s (5 workers)         | 57 to 63 s (7 and 9)     |
  | The whole gate, quiet machine (load 1 to 7)        | 171.0 s                          | 66.5, 68.3, 69.4, 77.0 s |
  | The whole gate, load 4 to 13 at the start          | 202.0, 205.2 s                   | 82.0, 87.6 s             |
  - **The CLI in the test process.** `packages/cli/src/testing` holds `runCli(args, { cwd, env })`:
    it runs `aletha <args>` in a worker thread of the test file's process, which keeps the
    command tree loaded, and blocks until the command has ended, so a test calls it like
    `spawnSync(process.execPath, [BIN, ...args], { cwd, env })` and gets `status`, `stdout`,
    `stderr` and `output` (both streams in the order written). The thread shares the process's
    environment and working directory; a call sets both for its duration (vitest runs each test
    file in a process of its own, so `process.chdir` is safe) and hands the directory along, which
    the thread returns as `process.cwd()` (a worker's own view can keep the old directory, #901),
    sets `process.argv[1]` to `bin.ts` for commands that start the CLI again, answers also for a
    command that ends the thread, and throws after 120 s. `cli.test.ts` pins that eight
    invocations end and print as a process of their own does. 27 test files and the harness of
    `drive web` call it wherever they passed only `cwd` and `env`. A real process stays for the
    bin's own start
    (`bin.test.ts`), stdin (`hook/hook.test.ts`), signals and kills (`correct/propose*.test.ts`,
    `gate/run.test.ts`, `verify-skill/cleanup.test.ts`, `verify-skill/start.test.ts`), async
    `spawn`, and every program that is not the CLI.
  - **The tests' git.** On macOS `/usr/bin/git` is xcrun's shim, which looks the binary up on
    every start; the suite starts git more than 15 000 times. `vitest.config.ts` puts a
    directory with one symlink, `git`, to the binary `xcrun -f git` names in front of the tests'
    `PATH` (`aletha-test-git` under the OS temp dir, beside the compile cache), only when the
    first `git` on `PATH` is the shim (`tools/gate/checks/test-env.test.mjs`).
  - **Fixtures built once.** `tools/evidence.test.mjs` builds its scratch repository once per
    file and gives each test a copy (`cpSync` with `COPYFILE_FICLONE`, then one
    `git update-index -q --refresh`, since the copy's files have new inodes); the same in
    `tools/ticket/commands/scenarios.test.mjs` (which also points `origin` and `FETCH_HEAD` at
    the copy), `evidence/change-key.test.ts`, `correct/correct.test.ts`, `level/level.test.ts`
    and `metrics/summary.test.ts`.
  - **The stub `gh` in the test process.** `tools/ticket/keep-current-run.test.mjs`,
    `keep-current.test.mjs` and `catch-up.test.mjs` mock `run` of `tools/lib/sh.mjs` so that a
    `gh` call runs the stub's script in the test process (790 Node starts in the first file
    alone); one test in each of the last two keeps `gh` as a process on `PATH`.
  - **One suite at a time, 7 workers, both phases at once.** The `test` row's machine-wide lock
    and worker count are in [Gates side by side](parallel-work.md), the plain gate's two runs in
    [One command](one-command.md).

  The ticket's target was 61 s (−70 %), at most 71 s; the gate reaches 66.5 to 69.4 s on a quiet
  machine against 171.0 s there (−60 %), and 82.0 to 87.6 s against 202.0 to 205.2 s with other
  work on the machine (−58 %). The projection that vitest's own 9 workers give 1.45 times the
  throughput of 5 did not hold: the machine has about as much room as 6 to 7 performance cores,
  most tests start `git` and `node` with threads of their own, and beside 9 workers the static
  rows took 74 to 87 s instead of 24 s and ended the gate after the suite. All full-gate runs,
  `node tools/gate/launch.mjs --durations`, in seconds: 9 workers 75.9, 84.2, 87.1, 71.5, 89.7,
  78.3, 92.8, 74.4, 84.5; 7 workers 82.0, 87.6, 66.5, 68.3, 69.4, 77.0; 5 workers 100.1;
  10 workers 85.8, 82.5; 12 workers 94.8, 86.9; the two phases one after the other 81.2 with 9
  workers and 83.4, 84.9, 86.4 with 7. A first run beside another agent's lint and typecheck
  loop and a virtual machine (load average 12 to 55) took 177.7 s. What is left in the suite's
  468 s of summed file time: `tools/ticket` 104 s, `packages/cli/src/gate` 43 s, `tools/gate`
  42 s (`checks/ratchet.test.mjs` alone 25 s), `packages/cli/src/evidence` 40 s,
  `packages/cli/src/verify-skill` 38 s, `tools/evidence.test.mjs` 31 s; and git starts
  `git maintenance run --auto --detach` after every commit, fetch and merge of a test unless
  the repository or the environment sets `maintenance.auto=false`, which most test helpers
  cannot inherit because they drop `GIT_*` variables.

  Since #671 three small things, none of which moves the gate's time measurably. A count of the
  suite on `main` after #670 (2026-12-06, one run each with a counting `git` first on `PATH`,
  with a `--require` hook in `NODE_OPTIONS`, and with `--no-isolate`): 12 715 `git` starts
  (`rev-parse` 1974, `merge-base` 1160, `diff` 984, `commit` 982, `cat-file` 856, `add` 849,
  `ls-files` 792, `ls-tree` 663, `init` 653), of which 1575 are a commit, push, fetch, merge,
  pull or revert, after which git starts `git maintenance run --auto --detach`; at least 1500
  Node starts in children that inherit `NODE_OPTIONS` (196 vitest workers, 165 `playwright cli`
  of the `drive web` tests, about 240 stub `gh` scripts, 66 real ESLint runs of the ratchet
  tests, about 220 of the CLI's `bin.ts`); and the whole suite without per-file isolation used
  607 instead of 667 CPU-s on a busy machine with one file red (`tools/ticket/keep-current.test.mjs`).
  The owner chose the safe part and left the 61 s target:
  - **The tests of `packages/core` share their workers.** `vitest.config.ts` has two projects:
    `pure` (`packages/core/src/**/*.test.ts`, `isolate: false`; `gate:boundaries` lets these
    tests import only `zod` and `vitest`) and `spawning` (every other test file, a process per
    file as before, which `runCli` and the mocks of the tools tests need). Measured in turn, four
    runs each, `vitest run packages/core/src packages/eslint-plugin tools/lib tools/setup` (62
    files, 7 workers): 20.3 to 21.2 CPU-s before, 13.5 to 13.7 after. A failing test's line now
    names its project (`FAIL |spawning| tools/…`).
  - **No detached git maintenance in `catch-up.test.mjs` and `keep-current.test.mjs`** (186 and
    116 of the 1575 calls): at the time, their worlds set `maintenance.auto=false` through
    `GIT_CONFIG_COUNT`, as `keep-current-run.test.mjs` had since #670.
    `evidence/change-key.test.ts` (142) was outside that change.
  - **The compile cache is bounded.** `aletha-node-compile-cache` under the OS temp dir held
    1.1 GB in 108 288 files, 55 619 of them written on one day: every copy of a fixture in a new
    temp path writes new entries, and Node removes none. `freshCacheDir` in `vitest.config.ts`
    starts a new directory once the present one is older than three days (the age of its file
    `created`; a directory without that file, or born in the future, counts as old): it makes
    the new one beside it with its `created` file, moves the old one aside in one step, renames
    the new one into place, and removes the old one in a detached process together with what an
    earlier removal left. So the directory is never made in place and filled afterwards, a run
    never waits for the removal, and a run beside it only loses cache hits; a replacement that
    fails (another user's directory under a shared temp dir, another run's new directory in
    place first, a directory Node made anew for a process of another run that started between
    the two renames) is no error: the run goes on with what is there, and a directory left
    without its birth file is replaced by the next run
    (`tools/gate/checks/test-env.test.mjs`). The first run after a replacement compiles every
    module once.

  The whole suite, 7 workers, quiet machine (load 4 to 9), `main` and the branch in turn on
  2026-12-07, wall and CPU (user + sys) seconds: `main` 61.1, 62.7, 64.8 s and 390, 398,
  414 CPU-s; the branch 62.6, 63.5, 67.8 s and 395, 400, 433 CPU-s. Each run took longer than
  the one before it, whichever tree it ran, so the 7 CPU-s of the shared workers (under 2 %) do
  not show: the gate stays at 66 to 69 s. What is left is unchanged: the Node starts of the
  tools tests, the real ESLint runs of `tools/gate/checks/ratchet.test.mjs` (each test changes
  the tree, so a run cannot be reused), per-file isolation of the other 153 files, and three
  timing tests that failed once each under 9 or more workers (`process/group.test.ts`,
  `verify-skill/run.test.ts`, `gate/run.test.ts`).

  Since #1007 the identity and ticket tests use `fixtures/git/scratch.ts` to set `gc.auto=0`
  and `maintenance.auto=false` in each scratch repository, including seeds and bare origins.
  A template copy keeps that local config; an independent `git clone` does not, so the tests
  configure each clone before use. This keeps detached maintenance from racing a copy or cleanup
  even when a test clears `GIT_*` variables.
