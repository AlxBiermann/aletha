# Local mode (H-4, H-5, J5)

The owner's requirement of 2026-12-09 (#918): Aletha runs for one developer without GitHub and
without a file in the repository. The developer puts requirements in; an agent grooms, implements
and verifies them on that machine; nobody else in the project lives the workflow. This file holds
the decisions the tickets of #918 build on. Each ticket adds its line to "Built so far"; a section
describes the target until its line is there.

## What it is for, and what not

- **For:** one developer in a repository whose team has not adopted Aletha. `aletha init --local`
  sets the repository up without changing its work tree or its `.git` folder; `aletha task`
  carries a requirement to a verified local branch; `aletha task pr` optionally opens a draft pull
  request with the proofs and is the only command of the flow that goes online.
- **Not in local mode,** each staying as it is in a tracked setup:

| Command                                                            | Why not                                                                                               |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `aletha level`                                                     | Reads committed history and GitHub signals; a level is earned by the team's repository, not one user. |
| `aletha metrics`                                                   | Reads committed history and a GitHub snapshot.                                                        |
| `aletha correct collect`, `aletha correct fetch`                   | Read committed history (`collect`) or GitHub (`fetch`).                                               |
| `aletha map drift`                                                 | Reads which maps changed with the code from a git diff; in local mode the maps are not in git.        |
| `aletha gate publish`, `workflow`, `codeowners`, `protected-paths` | Write to GitHub or describe files GitHub enforces (check runs, workflow, `CODEOWNERS`, ruleset).      |
| `aletha ratchet check --base`                                      | Reads the baseline of the base commit from git; the local baseline is not committed.                  |

## The local folder

- **Where.** `<home>/<key>/`. `<home>` is `ALETHA_HOME` (must be an absolute path) or `~/.aletha`.
- **Key.** `<name>-<8 hex>`: `<name>` is the folder name of the main work tree (the parent of the
  git common dir when that is named `.git`, else the common dir's name without a trailing `.git`),
  characters outside `A-Za-z0-9._-` replaced by `-`; the hex digits are the first 8 of the sha256
  of the real path of the git common dir (`git rev-parse --git-common-dir`). So the key is stable
  across work trees and moves with neither a rename of a linked work tree nor a branch switch.
- **Shared.** All work trees of a repository share the folder, and so its policy, gate, task store
  and stop state.
- **Layout.** Every file has the repo-relative path it has in a tracked setup, so no schema changes
  (a transcript in `evidence.json` stays `.aletha/evidence/<N>/P1.txt`):

| Path in the local folder    | What                                                     |
| --------------------------- | -------------------------------------------------------- |
| `.aletha/policy.json`       | The policy (`tracker.adapter: "local"`, `base`)          |
| `.aletha/gate.json`         | The gate config the local judge reads                    |
| `.aletha/corrections.jsonl` | The correction queue                                     |
| `.aletha/baseline.json`     | The ratchet baseline                                     |
| `.aletha/evidence/<N>/`     | A task's frozen criteria, proofs, transcripts and review |
| `.aletha/.cache/`           | Stop state, blocked markers, locks, pages, drive output  |
| `.aletha/tasks/`            | The task store                                           |
| `.agents/skills/`           | The repository's skills                                  |
| `eslint.config.ratchet.mjs` | The ratchet's ESLint config                              |

`aletha local path` prints the folder of the current repository (exit 0) or says why there is
none (exit 1); it writes nothing.

## The state root

One function (`stateRoot`) decides where a work tree's Aletha files are; every command that reads
or writes them goes through it instead of joining a repo-relative constant to the git top level.

| Work tree holds `.aletha/policy.json` | Local folder holds `.aletha/policy.json` | State root   |
| ------------------------------------- | ---------------------------------------- | ------------ |
| yes                                   | any                                      | work tree    |
| no                                    | yes                                      | local folder |
| no                                    | no                                       | work tree    |

Only the file's presence counts, not whether it parses. Repo files win: a repository with tracked
Aletha files behaves exactly as before local mode, byte for byte. What a command measures (branch,
change key, a proof's working directory, the files a check judges) stays the work tree's.

## Policy

- `tracker.adapter: "local"` names the product's task store (`.aletha/tasks/`) and makes `board`
  optional; a `board` that is present is checked as before (it can name the GitHub repository for
  `aletha task pr`). Without the local tracker `board` stays required. Both readers
  (`parsePolicy` and Stage 0's `validatePolicy`) are pinned by `fixtures/policy/cases/`.
- `base`: a full ref name (`refs/…`), default `refs/remotes/origin/main`. A task branch starts
  from it and the change key, the stop hook and `gate run --changed` measure against it. A
  repository without a remote sets `refs/heads/<branch>`. Where it is read: `aletha evidence`
  (`run`, `rerun`, `check`) takes it from the policy it reads for the branch prefix (under the
  gate the judge's), `aletha hook stop` from the work tree's policy, `gate run --changed` and the
  built-in `aletha/map-drift` from the judge's `.aletha/policy.json`
  ([gate-runner.md](gate-runner.md)).
- This repo's `tools/ticket.mjs` refuses the local tracker: it stays on GitHub.

## Gate

In local mode the judge is the local folder and the judged tree is the work tree: the split
`aletha gate run --root` already has ([gate-runner.md](gate-runner.md)). A `gate run` without
`--root` and `--config`, in a work tree whose state root is its local folder, reads the local
folder's `.aletha/gate.json`, runs every check in the work tree's top level, and sets
`ALETHA_GATE_JUDGE` (local folder) and `ALETHA_GATE_ROOT` (work tree). `--fix` is allowed there; its
refusal with `--root` stays for an explicit `--root`, a judge that must not write the tree it judges. The built-ins read the
state root: `aletha/corrections` its queue, `aletha/skills` its skills, `aletha/map-lint` the maps
of its `verify-*` skills, `aletha/evidence` its bundle. `aletha/map-drift` is red in local mode
with its reason (above).

## Hooks

The repository gets no hook file, so the hooks live in the harness's user-level files and run in
every session on the machine:

- `aletha hook stop --harness <name> --local` and `aletha hook edit --harness <name> --local`.
- With `--local` the hook gates only a repository whose state root is its local folder. It lets
  the session end silently (the harness's allow verdict, nothing on stderr) outside a git work
  tree, in a work tree that holds `.aletha/policy.json` (its own project-level hook gates it), and
  in a repository without a local folder.
- Otherwise it judges as `hook stop` does, every file it reads or writes under the local folder:
  policy, gate config, `.aletha/.cache/stop-state.json`, the marker `.aletha/.cache/blocked-<N>`
  (the default next step names its absolute path there), the usage and rounds files. The gate runs
  as `gate run` without `--config` does in local mode: the local folder judges the work tree
  (`--changed` against the local policy's `base`). Since work trees share the folder, a session in
  a second work tree counts as a new session, as a saved state with another session id does.
  `aletha hook start` has no `--local`, so a session that changed nothing is gated like any other.
- A relative `ALETHA_HOME` leaves open whether there is a local folder: the stop goes through with
  one stderr line naming it, and the edit hook names it on stderr. `--local` excludes `--config`.
- Without `--local` both commands behave as before.
- `aletha usage record` reads the state root's policy and appends to the usage file under it.
- No repository hook means no pre-push: `gate run --record pre-push` records rounds only in a
  tracked setup; the stop hook's rounds land in the local folder.

## Skills

- The repository's skills (`create-verification-skill`, `verify-<app>`, `groom-task`,
  `work-task`, `review-task`) live in `<local folder>/.agents/skills/`; `aletha verify` and
  `aletha skills lint` default to the state root's skills.
- One pointer skill `aletha-local` at user level, in the harness's skills folder: run
  `aletha local path`; exit 1 means the repository is not in local mode; otherwise read
  `<path>/.agents/skills/<name>/SKILL.md`.
- Nothing is committed; a feature map's `covers` globs are paths of the work tree as always.

## Tasks

A task is two files under `.aletha/tasks/`:

- `<N>.md`: the first non-blank line `# <title>`, then the sections `## Goal`,
  `## Proof criteria`, `## Scope`, `## Blocked by`, `## Playbook`. The user's and the agent's to
  edit. A `Ready` task passes `lintTaskBody` (`packages/core/src/task.ts`), the grammar of this
  repo's ticket lint without `## PRD` and `## Related`:
  - each of the five sections once and not empty; fenced code and HTML comments are no content;
  - `## Proof criteria`: every top-level bullet is `- [ ] **P<n>** <behavior>` (a ticked box
    counts), ids unique, at least one;
  - `## Scope`: every non-blank line is ``- `<glob>` [note]``; the glob uses only `*` and `?`
    within a segment and `**` as a whole segment, holds no whitespace, does not start with `/`
    and has no empty, `.` or `..` segment; a bare `none` is refused;
  - `## Blocked by`: `none` or one line `#1, #2`;
  - `## Playbook`: `feature`, `bugfix` or `chore`.

  Each problem is one message naming its line in the file.

- `<N>.json`: written only by the CLI, through a temp file and a rename (`parseTaskRecord`,
  strict):

| Key          | Value                                                |
| ------------ | ---------------------------------------------------- |
| `schema`     | `1`                                                  |
| `id`         | `<N>`, the number of the file                        |
| `status`     | `Backlog`, `Ready`, `In progress` or `Done`          |
| `priority`   | `P0`, `P1`, `P2` or `null`                           |
| `size`       | `XS`, `S`, `M`, `L`, `XL` or `null`                  |
| `parent`     | the number of the task it was sliced from, or `null` |
| `needsHuman` | `true` while the task waits for the human's answer   |
| `question`   | that question, or `null`                             |
| `branch`     | the task branch once started, or `null`              |
| `createdAt`  | ISO 8601 time of `task new`                          |

`task new` takes the highest number plus 1 (from 1) by linking the complete record into place, so
a number is never given twice, then writes the body. Every command reads the whole folder and
refuses, naming the file, an entry that is no task file, a record that does not parse, and a body
or a record without its other half, so a half-written task is never counted wrong.

A `Backlog` task is a requirement to groom. `<N>` is the number of the branch
`<branchPrefix><N>-<slug>`, so evidence, stop gate and usage work unchanged. Commands:

- `aletha task new <file.md>`: files a requirement (`Backlog`) or a linted task (`--status Ready`), prints `#<N>`.
- `aletha task list`: one line per task with status, priority, size and title.
- `aletha task show <N>`: fields, the path of `<N>.md`, the body.
- `aletha task set <N>`: changes status (`Backlog`, `Ready`), priority or size; `Ready` is linted and answers a block.
- `aletha task next`: one decision: continue, start, groom or nothing, plus the tasks waiting for the human.
- `aletha task start <N>`: freezes the criteria into `.aletha/evidence/<N>/criteria.json`, creates the branch from `base`, marks it `In progress`; resumes one that is.
- `aletha task done`: clean tree, frozen criteria, a proof per criterion, every proof re-run, the whole gate green; then `Done`. The branch stays local and unmerged.
- `aletha task block <N> "<question>"`: writes the blocked marker, moves the task to `Backlog` with `needsHuman`, so the stop hook lets the session end.
- `aletha task pr`: pushes a `Done` branch and opens (or updates) a draft pull request with goal, criteria, proofs and review; the only command of the flow that goes online.

## Review

`aletha review hash` prints the branch's change key; `aletha review check` brings this repo's
`review.json` rule ([review.md](review.md)) into the product: off a task branch or for a
Markdown-only change it is not required, otherwise `.aletha/evidence/<N>/review.json` under the
state root must parse and match the change key now. The built-in `aletha/review` runs it, and the
local gate config holds its row, so `aletha task done` requires a current review for a change
beyond Markdown. The skill `review-task` has a second agent review the diff; the writing session
never reviews itself.

## What local mode does not enforce

- **No clean-checkout re-run.** Proofs re-run in the author's work tree with `aletha task done`, not
  on a fresh checkout in CI.
- **No protected paths.** Nothing outside the session holds a code-owner approval; the policy's
  `protectedPaths` have no enforcer.
- **The agent can change its own gate.** An agent that may write the local folder can edit the
  policy, gate config and records that judge it (PRD principle 7 is not enforced).
- **Sandboxes.** A harness sandbox that confines writes to the work tree must allow the local
  folder (`ALETHA_HOME` or `~/.aletha`): `aletha evidence run` and `aletha task` write there.
- **No level, no metrics, no auto-merge.** They start when the team adopts Aletha in the repository.

## Built so far

Each ticket of #918 adds its line here.

- #922: `cli/src/local` (`localFolder`, `stateRoot`) and `aletha local path`; nothing reads the state root yet.
- #928: `aletha drive web` writes its default output to `.aletha/.cache/drive/<session>/` under the state root and prints paths relative to it.
- #923: the policy's `base` replaces the fixed `refs/remotes/origin/main` in `aletha evidence`, `aletha hook stop`, `gate run --changed` and `aletha/map-drift`.
- #927: `aletha verify install|new|list|doctor|drive|cleanup` and `aletha skills lint` default to the state root's `.agents/skills` (`localSkillsRoot`, [verify-skill.md](verify-skill.md#local-mode-927)); the generator skill has a section on local mode.
- #924: `aletha gate run` without `--root` and `--config` in a work tree whose state root is its local folder judges the work tree with the local folder's gate config (`ALETHA_GATE_JUDGE` the local folder, `ALETHA_GATE_ROOT` the work tree, `--fix` allowed); `aletha/corrections`, `aletha/skills` and `aletha/map-lint` (`aletha map lint --root`) read the local folder's files; `aletha map drift` is refused in local mode ([gate-runner.md](gate-runner.md)).
- #925: `aletha evidence run|check|rerun|summary|artifacts|page` keep bundle, transcripts, lock and page under the state root and measure the work tree; an artifact path under `.aletha/` is looked up in the state root, so the media `aletha drive web` writes there register; under a local gate `aletha/evidence` judges the local folder's bundle ([evidence.md](evidence.md)).
- #929: `aletha correct add|check|report` default to `.aletha/corrections.jsonl` under the state root; `correct collect` and `correct propose` without `--file` are refused in local mode, naming `--file` ([correction-loop.md](correction-loop.md)).
- #930: `aletha init --local [--root] [--base] [--cli]` writes the generator skill, the policy (`localPolicy`: tracker `local`, no `board`, `base` from `--base`, `origin/HEAD` or the current branch), the gate config (`localGateConfig`: script rows, `skills`, `corrections`, `feature-map`, `evidence`) and an empty correction queue into the local folder, and leaves the work tree and `.git/config` unchanged; it prints the user-level hook commands to add by hand ([init.md](init.md#init---local)).
- #926: `aletha hook stop --local` and `aletha hook edit --local` gate only a repository whose state root is its local folder, with policy, gate config, stop state, blocked marker, usage and rounds there, and are silent in every other session; `aletha usage record` reads and writes under the state root ([self-hosting.md](self-hosting.md)).
- #932: the task store `.aletha/tasks/` under the state root and `aletha task new|list|show|set` (`cli/src/task`); the body grammar and the record schema are pure in `packages/core/src/task.ts`; every `task` command is refused unless the state root's policy says `tracker.adapter: "local"`.
- #933: `aletha task next` (continue, start, groom or `nothing to do`, then a `waiting:` line per task that waits for the human; the rule `nextTask` is pure in core) and `aletha task start <N>`: refused with nothing changed for a status other than Ready or In progress, a body the lint refuses, a blocker that is not Done, the WIP limit, a dirty work tree, a missing `base` or an existing branch; otherwise the branch `<branchPrefix><N>-<slug>` from `base` (`--no-track`, nothing fetched), the criteria frozen into `.aletha/evidence/<N>/criteria.json` under the state root with Stage 0's record and normalisation (`normaliseTaskCriteria`, `parseFrozenCriteria`), and the record `In progress`; an In progress task is resumed on its branch, its frozen criteria left as they are.
