---
covers:
  - "packages/cli/src/task/**"
  - "packages/core/src/task.ts"
last_verified: 2026-12-09
status: verified
---

# task

## Sub-features

- The task store of the local tracker: `.aletha/tasks/` under the state root, the local folder in
  local mode (`docs/architecture/local-mode.md`, "Tasks"). A task is `<N>.md` (first line
  `# <title>`, then the body the user and the agent edit) and `<N>.json` (the record only the CLI
  writes: `schema`, `id`, `status`, `priority`, `size`, `parent`, `needsHuman`, `question`,
  `branch`, `createdAt`).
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
  `Ready` is linted and clears `needsHuman` and `question`; `In progress` and `Done` are refused,
  naming `aletha task start` and `aletha task done`, and so is any status change of a task that
  is `In progress` or `Done`.
- A folder entry that is no task file, a record that does not parse, a body without its record,
  a record without its body and a file that cannot be read are each named with the file; every
  command refuses them.

## How to get to it (user POV)

In a repository whose local folder holds a policy with `tracker.adapter: "local"`
(`aletha local path` prints it), write a task file anywhere and run `aletha task new <file>`, then
`aletha task list`, `aletha task show <N>`, `aletha task set <N> …`. During development the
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
line; a folder outside git. `git status --porcelain` of the repository stays empty.

## Gotchas

- Line numbers in a lint message are lines of the file given to `new`; for `set` they are lines of
  `<N>.md` in the task folder.
- A temp file a crashed write left (`.<N>.json.<pid>.tmp`) is named as no task file; delete it.
- `--status` of `new` and `set` takes only `Backlog` and `Ready`: starting and finishing a task are
  `aletha task start` and `aletha task done`.
