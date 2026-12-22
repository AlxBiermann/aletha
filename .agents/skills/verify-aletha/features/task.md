---
covers:
  - "packages/cli/src/task/**"
  - "packages/core/src/task.ts"
  - "packages/core/src/task-pr.ts"
last_verified: 2026-12-22
status: verified
---

# task

## Sub-features

- The task store of the local tracker: `.aletha/tasks/` under the state root, the local folder in
  local mode (`docs/architecture/local-mode.md`, "Tasks"). Filing a task from a subdirectory
  in local mode creates no `.aletha` folder in the work tree. A task is `<N>.md` (first line
  `# <title>`, then the body the user and the agent edit) and `<N>.json` (the record only the CLI
  writes: `schema`, `id`, `status`, `priority`, `size`, `parent`, `needsHuman`, `question`,
  `branch`, `createdAt`, and `prUrl` after publishing with `task pr`; what that writes to
  GitHub is in `task-pr.md`).
- Every command is refused with one line when the state root's policy cannot be read or its
  `tracker.adapter` is not `local`, naming the tracker
  (`task: this repository's tracker is <name>; aletha task works on the local tracker`), and
  outside a git work tree.
- `aletha task new <file.md>` with the options `--status Backlog|Ready`, `--priority P0|P1|P2`,
  `--size XS..XL` and `--parent <N>`: prints `#<N>`, numbered from 1 as the highest number plus
  1; the record is taken by an exclusive link, so a run that read the folder before another filed
  its task takes the next free number. `Backlog` (default) needs only the title line; `Ready` must
  pass the body lint (`lintTaskBody` in core: the five sections Goal, Proof criteria, Scope,
  Blocked by, Playbook, each once and not empty, with this repo's ticket grammar), one
  `task: <file> is not ready: <problem>` line per problem, naming its line where it has one.
  Refused, nothing written: no title line, an open task with the same title, an unknown parent,
  priority or size.
- `aletha task list [--status <s>]`: `#<N>  <status>  <priority or ->  <size or ->  <title>` by
  number, `  (waits for you)` for a task with `needsHuman`.
- `aletha task show <N>`: `#<N> <title>`, one line of fields, `file: <absolute path of <N>.md>`, a
  blank line, the body.
- `aletha task set <N> [--status Backlog|Ready] [--priority] [--size]`: prints the list line.
  `Ready` is linted and clears the marker, `needsHuman` and `question`; `In progress` and `Done` are refused,
  naming `aletha task start` and `aletha task done`, and so is any status change of a task that
  is `In progress` or `Done`.
- `aletha task block <N> "<question>"`: one non-blank line without control characters other
  than tabs, for a known task that is not Done.
  Moves it to Backlog with `needsHuman` and the question, writes `.aletha/.cache/blocked-<N>`
  under the state root and prints `blocked: #<N>; the session can stop`. Leaves the branch and
  frozen criteria alone. Answer with `aletha task set <N> --status Ready`.
- `aletha task next`: one decision, exit 0: `continue: #<N> <title> (<branch>)` for the lowest
  In progress task once `wip.maxInProgress` tasks are In progress; else `start: #<N> <title>` for
  the first Ready task without `needsHuman` whose `## Blocked by` tasks are all Done; else
  `groom: #<N> <title>` for the first Backlog task without `needsHuman` that no task names as
  `parent`; else `nothing to do`. Ready and Backlog go by priority (P0, P1, P2, none), then
  number. Then one `waiting: #<N> <title>: <question>` line per task with `needsHuman`.
- `aletha task start <N>`: refused with one line each and nothing changed (task files, criteria,
  branches, HEAD, `.git/config`): an unknown task; a status other than Ready or In progress; a
  body the lint refuses; a blocker that is not Done (`#<N> (<status>)`); the WIP limit reached by
  other tasks; uncommitted or untracked files in the work tree (when the state root is the work
  tree, its `.aletha/tasks/` and `.aletha/evidence/` do not count); a missing `base` when a
  branch must be created; a branch name collision on first start; an invalid `criteria.json`,
  or on first start one that holds other criteria than the body. Otherwise the
  branch `<branchPrefix><N>-<slug>` (slug: lower case ASCII, runs of other characters as one `-`,
  at most 40) is created from `base` with `--no-track` and checked out, nothing fetched; the
  `## Proof criteria` section, normalised as Stage 0 does (LF, HTML comments dropped, trailing
  blanks removed, ticked boxes unticked), is frozen into `.aletha/evidence/<N>/criteria.json`
  under the state root with its sha256 (`criteria frozen now: <hash12> (<path>)`); the record
  becomes In progress with `branch`; the last line is `started: #<N> on <branch>`. An In progress
  task or a Ready task with a recorded branch is resumed: its branch checked out (created from
  `base` when it is gone), its frozen
  criteria left as they are (`criteria frozen <date>: <hash12> (<path>)`), and the last line is
  `resumed: #<N> on <branch>`. Starting clears a stale blocked marker left by an interrupted answer.
- `aletha task done [--criteria-changed "<what and why>"]`: on the recorded branch of an In
  progress or Done task, require a clean work tree and the frozen criteria. An explained change
  replaces the frozen text and hash and appends the date, hash and reason to `changes`. Require
  a run for each criterion, re-run every stored proof, refuse a failing proof or one that changes
  the work tree by name, then run all phases of the gate and print its report on red. The default
  local gate requires a current independent review for changes beyond Markdown. Only then
  mark the task Done, record the verification day and digest in `criteria.json` for `task pr`
  and close its parent if all siblings are Done. A repeat verifies again;
  no commit, merge or push. Like `start`, when the repository itself holds the local tracker,
  `done` excludes `.aletha/tasks/` and `.aletha/evidence/` from the clean-tree checks.
- A folder entry that is no task file, a record that does not parse, a body without its record,
  a record without its body and a file that cannot be read are each named with the file; every
  command refuses them.

## How to get to it (user POV)

In a repository whose local folder holds a policy with `tracker.adapter: "local"`
(`aletha local path` prints it), write a task file anywhere and run `aletha task new <file>`, then
`aletha task list`, `aletha task show <N>`, `aletha task set <N> …`, `aletha task next` and
`aletha task start <N>`. Commit your work, capture each `aletha evidence run <id> …`, follow
`review-task` for an independent review when required, and run
`aletha task done`. During development the
command is `node packages/cli/src/bin.ts task …`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs task`. It makes a temp git repository
`app` without Aletha files (one commit, no remote) and a temp `ALETHA_HOME`, copies
`fixtures/policy/cases/valid/tracker-local-without-board.json` into the local folder
`aletha local path` names, and from the repository's `src/` asserts: a requirement filed as `#1`;
a Ready task without proof criteria refused and no file written; a complete Ready task filed as
`#2` with priority, size and parent; the same title refused; `list`, `show` (the file in the local
folder) and `set` of priority and size; `set --status Ready` of the unsliced requirement refused
by the lint; `Done` and `In progress` refused; a status change of a started task refused;
`list --status Backlog` showing `(waits for you)` and `set --status Ready` answering it; a body
without its record, a record without its body, a stray file and a task file that cannot be read
(mode 000) refused by each of `list`, `show`, `set` and `new`; a record that does not parse; an
unreadable policy; with
`fixtures/policy/valid/.aletha/policy.json` in the work tree, the "tracker is github-labels"
line; a folder outside git. Then `next` offers `#2`, not the groomed requirement `#1`; with `#2`
waiting for the human and no parent, `next` grooms `#1` and prints the `waiting:` line; with `#2`
waiting and `#1` its parent, `nothing to do` and the `waiting:` line; `start 9` is refused; a task `#3`
blocked by `#2` is refused by `start`, so are the Backlog `#1` and `#2` with an untracked file in
the work tree, with `main` still checked out and no criteria frozen; `start 2` freezes the
criteria in the local folder and checks out `<branchPrefix>2-export-the-report-as-csv` (the
prefix read from the policy fixture); `next` continues it; `start 3` names the blocker and the
WIP limit; after `git switch main`, `start 2` resumes on the branch. `block` refuses a Done or
unknown task and a blank, multi-line or control-character question. Blocking `#2` writes the
marker and `next` shows the question. After switching to `main`, Ready removes the marker.
Recreate it to simulate an interrupted answer: `start 2` clears it and returns to the existing
branch with the frozen file unchanged. A commit and `aletha evidence run P1` record the proof in the local
folder. `done` refuses a missing proof, an untracked `output.csv`, changed criteria without an
explanation, a failed re-run after recording the new text, date, hash and reason, a proof that
creates `output.csv` and a red exec check. With `aletha/review` added, a missing review also
leaves the task In progress. Record `aletha review hash` with the verdict in the local folder:
`done` verifies twice on the same branch and `list` shows both child and parent Done.
`git status --porcelain` of the repository stays empty. In a separate repository that keeps its
local tracker in the work tree, `start` and two `done` runs succeed despite the task and proof
files they write there.

## Gotchas

- Line numbers in a lint message are lines of the file given to `new`; for `set` they are lines of
  `<N>.md` in the task folder.
- A temp file a crashed write left (`.<N>.json.<pid>.tmp`) is named as no task file; delete it.
- `--status` of `new` and `set` takes only `Backlog` and `Ready`: starting and finishing a task are
  `aletha task start` and `aletha task done`.
- `start` never fetches: a `base` under `refs/remotes/` is as fresh as the last fetch the user ran.
- `next` continues an In progress task only when the WIP limit is reached; below it, it offers the
  next Ready task, then a Backlog one to groom, and says `nothing to do` even while tasks are In
  progress.
