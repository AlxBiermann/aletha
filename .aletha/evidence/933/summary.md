## Summary

Asked: in local mode, a command that says which task to work on next, and a command that begins the
work on one task. After this change `aletha task next` prints one decision (continue, start, groom
or `nothing to do`) plus the tasks waiting for you, and `aletha task start <N>` creates the task's
branch from the policy's `base`, freezes its proof criteria in the local folder and marks it
`In progress`; a second `start` resumes it. Nothing is fetched, and in local mode nothing is
written into the repository's work tree or `.git/config`.

## Changes

- `aletha task next`: continue the lowest In progress task once `wip.maxInProgress` is reached;
  else the first Ready task without an open blocker and not waiting for you; else the first
  Backlog requirement nobody sliced yet; else `nothing to do`. Ready and Backlog go by priority,
  then number. A `waiting: #<N> <title>: <question>` line follows for each task that waits for you.
- `aletha task start <N>` is refused with one line each and nothing changed: unknown task, a status
  other than Ready or In progress, a body the lint refuses, a blocker that is not Done, the WIP
  limit, uncommitted or untracked files, a missing `base`, a branch that exists already, an
  invalid `criteria.json`, or one a failed start left with other criteria than the task's.
- On start, the branch `<branchPrefix><N>-<slug>` is created from `base` with `--no-track` (so
  `.git/config` gets no upstream) and checked out.
- The `## Proof criteria` section is normalised as `tools/ticket/criteria.mjs` does and frozen into
  `.aletha/evidence/<N>/criteria.json` under the state root, with Stage 0's record shape. The
  rules (`nextTask`, `startRefusals`, `taskBranch`, `normaliseTaskCriteria`, `parseFrozenCriteria`)
  are pure in `packages/core/src/task.ts`; the sha256 is passed in.
- A task that is already In progress is resumed on its branch, and its frozen criteria stay as
  they are.
- The `verify-aletha` driver and the map `task.md` cover `next` and `start`, including
  `aletha evidence run` on the new branch.

## After merge

none

## Risks and deviations

- `start` refuses a Ready task whose branch name exists already (a leftover branch). The ticket
  does not name this case. Resuming such a branch after `aletha task block` is #935's job.
- An In progress task whose branch was deleted gets a new branch from `base` on resume. Also
  not named by the ticket.
- The branch slug drops accents before it replaces other characters (`Über` becomes `uber`), as
  this repo's `tools/ticket` slug does. The ticket says only "runs of other characters as one `-`".
- A repository that keeps its Aletha files in its work tree and still sets
  `tracker.adapter: "local"` gets `.aletha/tasks/` and `.aletha/evidence/<N>/criteria.json` in its
  work tree, uncommitted. `start` does not count those two folders as uncommitted changes, so a
  hand edit of a committed file in them does not stop `start` either.
- If writing the task record fails after the branch was switched (a disk error), the task stays
  Ready on its new branch, and the next `start` is refused because the branch exists. Nothing
  undoes that.

## Untested until merge

none
