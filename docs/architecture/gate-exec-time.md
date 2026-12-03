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
