---
covers:
  - "packages/core/src/correction-proposal*"
  - "packages/core/src/correction.ts"
  - "packages/cli/src/correct/propose*"
  - "packages/cli/src/correct/index.ts"
last_verified: 2026-12-22
status: verified
---

# correct-propose

## Sub-features

- `correct propose <file> [--file <queue>] [--timeout <seconds>] [--transcripts <dir>] [--no-run]`
  checks one class proposal, by convention `.aletha/proposals/<class>.json`; `<file>`, `--file`
  and `--transcripts` are relative to the working directory, the queue defaults to
  `.aletha/corrections.jsonl` at the git repository root (a missing queue is empty). It reads
  git only (`rev-parse`, `merge-base`, `ls-files`, `log`, `archive`, and for a pull request commit
  `bundle verify` and `bundle unbundle` into a temporary repository) and never writes the
  repository or the queue.
- The file is JSON, schema 1, strict at every level (an unknown key is named with its path,
  `(root)` for the top level): `class` (kebab-case, not `unclassified` or `dismissed`), `level`
  (`architecture`, `type`, `lint`, `ci`, `test`; no `doc`), `sources` (non-empty, no string twice),
  `failsAt` (`commit`: 40 or 64 lowercase hex digits; `source`; optional `pullRequest`, below),
  `check` (`command`; `files`, may be empty, no path twice; `setup` or null; both commands
  non-blank, one line, no NUL) and `rule`
  (non-blank). Problems with the file itself exit 1 before git is asked, each with its own message:
  a missing file `correct propose: cannot read <file>: no such file`, invalid JSON
  `correct propose: <file> is not valid JSON (…)`, a schema problem
  `correct propose: <file> is invalid; check not run`, one `<key path>: <message>` line per key
  and a `fix:` line. An invalid queue exits 1 the way the other `correct` commands name it. So
  does `--timeout` outside 1 to 86400 whole seconds
  (`correct propose: --timeout <v>: must be a whole number of seconds from 1 to 86400`).
- Then every problem is named at once, after `correct propose: <file>: <class> refused; check not run`
  and before a `fix:` line, exit 1: `sources.<i>: <s> is the source of no queue entry` or
  `… is queued as <classes>, not <class>`; `class: <class> is enforced already: the entry from <s> has rule "<r>", not null or the proposal's "<rule>"`;
  `sources: <n> occurrence(s) (<keys>) of <class> in the queue; a proposal needs at least 2 distinct occurrences (…)`;
  `failsAt.source: <s> is not one of sources`; `failsAt.commit: <sha> is not a commit of this repository`,
  `… is not a commit but an object pointing to commit <sha>; cite that` (an annotated tag),
  `… is HEAD itself, not a strict ancestor of HEAD` or `… is not a strict ancestor of HEAD`;
  `check.files.<i>: <path>` `is absolute; …`, `leaves the repository` (also through a symlinked
  directory), `is inside a .git directory, not the working tree` (a `.git` segment anywhere, in
  any case), `is reached through a symlink or in another case than on disk (<path on disk>)`,
  `is not a regular file in the working tree` (missing, a directory, a symlink),
  `names the file of check.files.<j>` (the same path after normalizing) or, unless `--no-run`,
  `is ignored by git; the pull request would not ship it`.
- The `fix:` line of an invalid file, of a refused proposal and of a refused pull request bundle
  (below) names where the rules are: `docs/architecture/correction-loop.md`.
- Occurrences: the cited sources queued with the class, counted by `distinctOccurrences`, the same
  function `report` counts with. An issue or pull request URL with any fragment or path after the
  number is `<owner>/<repo>#<n>`; a review record finding is its ticket; a commit or blob URL, a
  bare SHA or `<sha>:<path>:<line>` is the commit; anything else is itself. Dates do not matter.
- A valid file prints `correct propose: <class>: <n> occurrences (<keys>); cites <commit>, an ancestor of HEAD`.
  With `--no-run` the next line is `check not run (--no-run)`, exit 0, nothing copied or written;
  `--no-run` with `--transcripts` refuses first
  (`correct propose: --transcripts needs a run; drop --no-run or --transcripts`).
- `failsAt.pullRequest` (`{ "number": <n>, "bundle": "<path>" }`; `number` a positive whole
  number, `bundle` non-blank, no other key) cites a commit of pull request `<n>` from a git bundle
  instead of an ancestor of `HEAD`. The bundle path is refused like a check file, as
  `failsAt.pullRequest.bundle: <path> …`, and also when it
  `is <size> bytes, more than 1048576 (1 MiB); bundle only the pull request's commits`. Then
  (also with `--no-run`) the bundle is read into a temporary bare repository (`init --template=`,
  the repository's objects through `objects/info/alternates`, no inherited `GIT_*`) with
  `git bundle verify` and `git bundle unbundle`; the repository's objects and refs never change.
  Every problem is named at once, after `… refused; check not run`:
  `failsAt.pullRequest.bundle: <path> does not verify: <git's message>` (`cannot be read: …`),
  `… has no refs/pull/<n>/head (it holds <refs>)`,
  `failsAt.commit: <sha> is not refs/pull/<n>/head of the bundle or one of its ancestors`,
  `… is an ancestor of HEAD; cite it without failsAt.pullRequest`,
  `… shares no history with HEAD`,
  `failsAt.pullRequest.number: no commit of HEAD's first-parent history has a subject ending in (#<n>), as the pull request's squash merge would`,
  and, for a review record `failsAt.source` of ticket `<N>` (under any root of `EVIDENCE_ROOTS`,
  #448: a finding collected under a former evidence root asks the same),
  `failsAt.pullRequest.number: <sha>, the squash merge of #<n>, does not close #<N>, the ticket of failsAt.source (no line "Closes #<N>")`;
  the `fix:` line names how to make the bundle. Accepted, the first line ends
  `cites <commit>, a commit of pull request #<n> merged as <squash>, from <path> (head <sha>)`,
  followed by `compare: git bundle list-heads <path> refs/pull/<n>/head` and
  `compare: git ls-remote origin refs/pull/<n>/head`; the copy of the cited commit comes from
  `git archive` in the temporary repository.
- Otherwise one `aletha-propose-*` directory under the OS temp directory holds two copies, made
  before anything runs: `fails-at/`, the files of `failsAt.commit` from `git archive` (a tar file
  next to it, removed again) with only `check.files` copied over them from the working tree; and
  `working-tree/`, the files `git ls-files --cached --others --exclude-standard` names (tracked and
  untracked, not ignored; uncommitted changes included, deleted files left out), modes and symlinks
  kept. Neither holds `.git` or `node_modules`. A check file whose place at the commit is a
  directory, or lies under a symlink or a file there, refuses with `check not run`:
  `check.files.<i>: <path> cannot be placed at the cited commit: <prefix> is a symlink there`
  (`… is a file there`, `it is a directory there`).
- In each copy, `check.setup` (when set) then `check.command` run with `/bin/sh -c`, stderr into
  stdout, stdin `/dev/null`, in their own process group, with only `PATH`, `HOME`, `USER`,
  `LOGNAME`, `SHELL`, `TMPDIR`, `TZ`, `TERM`, `LANG`, `CI`, `PNPM_HOME`, `COREPACK_HOME`, `LC_*`,
  `XDG_*_HOME` of the caller plus `NO_COLOR=1`, `FORCE_COLOR=0`; `PATH` loses its absolute entries
  inside the repository, also through a symlink (under pnpm: the repository's
  `node_modules/.bin`). Each gets `--timeout` seconds (default 600) on an `AbortSignal.timeout`;
  at the budget, after the shell exits, and on more than 64 MiB of output the whole group is
  killed (SIGKILL), by the CLI's one process-group runner (`packages/cli/src/process`, as for
  `gate run`).
- The cited commit first: the check must exit non-zero there (`fails at <commit>: exit <n>`),
  then 0 on the working tree (`passes on the working tree: exit 0`), then
  `correct propose: <class>: valid`, exit 0. Otherwise exit 1 after the lines so far with
  `correct propose: <file>: <class> refused: <why>`, where `<why>` is
  `the check exits 0 at <commit>; it must fail at the cited failure`,
  `the check exits <n> on the working tree; it must pass there`,
  `<the check|setup> cannot start <where>: exit 127 (command not found)` (`126 (not executable)`),
  `setup exits <n> <where>`, `… timed out after <s> s <where>`, `… was killed by <signal> <where>`
  (the shell killed) or `… was killed by <signal> (exit <128+n>) <where>` (a command it waited
  for: an exit above 128 that names a signal is never a failure the check found),
  `… printed more than 64 MiB <where> and was stopped` or `… cannot run <where>: <error>`
  (`<where>` is `at <commit>` or `on the working tree`); then the last 40 lines of that run's
  output under `output of <the check|setup> <where> (last 40 of <n> lines), the copy's path shown as <copy>:`
  (no count when all fit; the directory of both copies shows as `<copy>/..`),
  `<the check|setup> printed nothing <where>`, or after an overflow
  `output of <the check|setup> <where> dropped: more than 64 MiB`; and a `fix:` line. No output
  line holds a temp path or a duration.
- `--transcripts <dir>` (made if missing; an existing non-directory refuses with
  `correct propose: --transcripts <dir>: not a directory`) gets `fails-at.txt` and
  `working-tree.txt`: per run `$ <command>`, its whole output with `<copy>`, and `exit <n>` (or
  how it ended), also for a refused side; an earlier run's transcripts are removed first, so a
  side never reached has no file.
- The copies are removed on every way out. SIGINT, SIGTERM and SIGHUP handlers are installed
  before the temp directory exists: they kill the running group, remove the copies and raise the
  signal again, so `propose` ends by it (exit 130, 143 or 129 in a shell, as `gate run` and
  `verify` end). From then on every git and `tar` call (reading a pull request's bundle,
  `git archive`, extracting) runs awaited in its own process group on the CLI's process-group
  runner (`superviseGroup`), so a signal that arrives while one runs is handled then and kills
  it, also when `propose` would end without a check run (`--no-run` on a pull request commit, a
  check file refused at the cited commit; #417).

## How to get to it (user POV)

After the `correct` skill formed a class from at least two queue entries and wrote the check, it
writes `.aletha/proposals/<class>.json` and runs
`aletha correct propose .aletha/proposals/<class>.json` (during development
`node packages/cli/src/bin.ts correct propose …`). The user sees the occurrences counted, the exit
code of the check at the cited commit and on the working tree, and `valid`; or the reason it was
refused with the tail of the run that decided it. The worked example of this repo:
`node packages/cli/src/bin.ts correct propose fixtures/corrections/proposals/test-timeout-under-load.json --file fixtures/corrections/proposals/corrections.jsonl`
prints `2 occurrences (AlxBiermann/aletha#167, AlxBiermann/aletha#200)`,
`fails at e9d98eb…: exit 1` (PR #202, before the fix `e5c5d8c`),
`passes on the working tree: exit 0` and `valid`. `misfiled-flake.json` cites #210 at
`5cae8c7…`, where `vitest.config.ts` already had `testTimeout`: refused with
`the check exits 0 at 5cae8c7…; it must fail at the cited failure` (#210 was a late signal
handler, #215). `one-occurrence.json` (the queue as it was, #167 alone) is refused with
`1 occurrence`, `doc-level.json` with `level`.
The walk-through's `fixtures/corrections/walkthrough/detector-misses-equivalent-form.json` cites
`59ccd5a…`, the commit of PR #100 the review saw, from `pr-100.bundle` next to it: with the queue
of `7db02c9` plus `triaged.jsonl` it prints `merged as de8b0b4…`, the two `compare:` lines,
`fails at 59ccd5a…: exit 1`, `passes on the working tree: exit 0` and `valid`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs correct-propose`. It copies
`fixtures/corrections/proposals/repo/` (a queue with two `missing-evidence` pull requests, a
`wrong-layer` review comment and requested change of one pull request, a
`guard-parses-shell-loosely` class with one entry enforced by `hook:command-guard`, two
`unclassified` reverts, and `checks/evidence.mjs`, which exits 0 only where `.aletha/evidence`
exists) into an `aletha-verify-*` temp directory and commits it with fixed dates and identity:
`base` holds the queue only, a commit `side` on another branch, and `head` on `main`
(`head: the squash merge of pull request 3 (#3)`) adds `.aletha/evidence/1/evidence.json`;
`checks/evidence.mjs` stays untracked, so `base`'s copy gets it only as a check file. Pull request
3 is made in a clone at `base` (`pr`, then `prHead` under `refs/pull/3/head`) and reaches the
repository only as the untracked `bundles/pr-3.bundle` (`main..refs/pull/3/head`). It writes
sixteen proposals untracked under `.aletha/proposals/` and asserts the exact output and exit code
of each, with the copies in a `TMPDIR` of its own: the valid proposal and the same class with the
proposal's own rule (fail at `base`, pass now, `valid`), a source not queued, a foreign rule, two
sources of one pull request (`1 occurrence`), `failsAt` unknown, on `side` and `head` itself, a
check file `../evidence.mjs`, the reserved class `unclassified`, `pr` cited as a commit of pull
request 3 from the bundle (fails at `pr`, passes now, `valid`, with the two `compare:` lines), the
same bundle cited for pull request 6 (no `refs/pull/6/head`, no `(#6)` on `HEAD`), a check that
fails on the working tree too, a failing setup, a command not found (exit 127) and a `sleep 30`
under `--timeout 1`. After every run git status (ignored and untracked files included), every
ref, `HEAD`, the worktree list (one entry), `git count-objects -v` (the bundle never enters the
object store) and the queue's bytes are as before and no copy is left. Then a run whose check
sleeps gets SIGTERM: `propose` ends by it, the sleep is gone, the same holds. `report` then prints
exactly `missing-evidence 2` and the triage line.

## Gotchas

- Occurrences come from the source text only: a pull request and the issue it fixes, or a pull
  request and its merge commit, are two occurrences; `#<N>` (a review record without a GitHub
  `origin`) and `<owner>/<repo>#<N>` are two keys for one ticket. Collect with one remote setup
  per queue, as the `correct` feature's gotcha says.
- A SHA is recognised only at 40 or 64 hex digits; a short SHA is a source of its own.
- `failsAt.commit` must be in the local history: a shallow clone refuses a commit older than its
  depth as `not a commit of this repository`. CI's `gate-exec` checks out with `fetch-depth: 0`.
- A pull request commit needs `HEAD`'s squash merge `… (#<n>)` on its first-parent history: a
  pull request merged by a merge commit or a rebase has no such subject and is refused. The
  offline checks cannot show that the bundle's commits were ever on GitHub; the two `compare:`
  lines are for the owner, who runs them before merging the proposal.
- The proposal's `rule` may already sit on entries of the class: a proposal stays valid after its
  correction shipped and the entries got that rule.
- A missing tracked file is left out of the working copy. A missing `check.files` entry instead
  refuses the proposal before setup or the check runs. A symlink cannot stand in for that file.
- The copy of the cited commit is what `git archive` gives: `export-ignore` and `export-subst`
  attributes of that commit apply, submodules are empty directories. A check needing a file the
  commit lacks names it in `check.files`; nothing else of the working tree reaches that copy.
- No dependencies are linked in (class `temp-copy-writes-real-install`): a check that needs them
  installs them in `setup`, in this repo
  `pnpm install --frozen-lockfile --offline --ignore-scripts --trust-lockfile`, once per copy, so
  twice per run. Without `--trust-lockfile` pnpm 11 checks the lockfile against registry metadata
  that an offline runner (CI's `gate-exec`) lacks and fails with `ERR_PNPM_NO_OFFLINE_META`
  (#302); with it the install reads the local pnpm store alone, so the cited commit's lockfile
  installs only when every package it names is already in the store.
- No network or file-system policy: the check is the proposer's code and runs with the user's
  rights; only the environment is cut down. The owner's merge of the correction PR is the review.
- A shell's own "not found" text differs (dash on Linux, bash on macOS); the driver's exit-127
  case sends it to `/dev/null` to keep the output exact on both.
- `packages/cli/src/correct/index.ts` registers every `correct` subcommand: a change to another
  one's options (as #298's `collect --github`, the `check` subcommand #388 added, or the `suggest`
  subcommand of #1105, after which this drive ran again unchanged: `propose` asks no decision
  model) drifts this map; drive `correct-propose` again. The entries `collect --github` queues link to a pull request
  (`…/pull/<n>`, `…#pullrequestreview-…`, `…#discussion_r…`), so on github.com all GitHub signals
  of one pull request are one occurrence; links of a GitHub Enterprise Server snapshot are each an
  occurrence of their own.
- The tests that kill a check (`--timeout`, SIGTERM, SIGTERM inside `spawn`) see its `sleep` end
  through a FIFO the check opened before starting it (`exec 3>x.fifo`, or fd 3 handed to the
  shell at spawn): the read ends when the last holder exits, so no timer polls the PID (#407).
- The SIGTERM-during-git test puts a `git` on `PATH` that sends SIGTERM to its parent and then
  runs the real git, triggered by a subcommand word (`unbundle`, `archive`): the signal arrives
  while git runs, by event, with no sleep or timer (#417).
- `packages/cli/src/correct/index.ts` registers every `correct` subcommand: #1135 gave `fetch`
  the `--with-review-context` option and its help; `propose` is unchanged and the
  `correct-propose` drive ran again unchanged.
  #1138 changed `suggest` help to describe private usage staging; `propose` still asks no model
  and the same drive ran again. #1149 added the re-export of `prepareTranscriptInput`, which
  registers no subcommand; the `correct-propose` drive ran again unchanged.
- #1196 added the `correct transcript` subcommand and the screening help of `collect` to
  `packages/cli/src/correct/index.ts`; `propose` is unchanged and the `correct-propose` drive ran
  again unchanged.
- #1231: when the repository's `AGENTS.md` holds the enforcement table, the lines after a valid
  proposal name `aletha correct table --write`, which gives the class its row (map
  `correct-table.md`). `correct report` counts the class `rule-without-enforcer` by open entries.
