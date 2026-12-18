# Independent review

## Product rule

Commit the change, then note `git rev-parse HEAD` and `aletha review hash`. The hash covers the
work tree, including uncommitted changes and untracked files, against the merge base with the
policy's `base`. It is the same key a proof stores as `changeHash`. Evidence and Delos receipts
do not count. A local tracker kept in the work tree also excludes its own numbered task JSON
records so that marking the task Done or saving a pull request URL does not invalidate the review
or proofs. Task bodies still count. An empty change has nothing to review (`hash` exits 1).

`aletha review check` passes off a task branch or if no keyed file except Markdown (`.md`)
changed. Otherwise it requires `.aletha/evidence/<N>/review.json` in the state root: the local
folder in local mode, the work tree for tracked files. The record must parse for this task,
resolve every blocker and major finding and have the current key in `changedHash`. Follow
`review-task` to get an independent verdict and findings. If stale, send the reviewer the diff
since the reviewed commit before recording another hash.

New local gates put `{ "id": "review", "use": "aletha/review" }` after evidence. This static
check runs `review check` with the judge's branch prefix and base, requiring exit 0 and a line
starting `review ok: `. `aletha task done` runs the gate before marking the task Done.
`aletha task pr` checks an existing record before pushing and shows its verdict, findings and
resolutions after the evidence. Keep secrets out of both.

## This repository

- **Independent review.** On a ticket branch that changes a keyed file not
  ending in `.md`, the check `review` requires `.aletha/evidence/<N>/review.json`: a second agent
  (skill `review-pr`) reviewed the diff with `references/checklist.md` (protected since #344, so a
  PR cannot change the rules of its own review without the owner; a branch that changes the
  checklist and needs a review is reviewed with `origin/main`'s copy), and the author recorded its
  verdict and findings and resolved every `blocker` and `major` one (`fixed`, `ticket:#<n>` or
  `wontfix: <reason>`).
  `changedHash` is the change key (`changeKey` in `tools/lib/change-key.mjs`, #263), the value a
  proof run records as `changeHash`: the branch's own hunks with 3 lines of context, so a later
  edit to them, or a merge of `main` that changes a line inside or within 3 lines of one, makes
  the review and the proofs stale, while a merge of `main` that changes other files or other parts
  of a shared file does not. This repository still uses `tools/review.mjs` for its own record
  (`hash`, `check`, validation, PR-body section). The gate row is
  `node "$ALETHA_GATE_JUDGE/tools/review.mjs" check --root "$ALETHA_GATE_ROOT"` (#395; before,
  Stage 0's `run.mjs --row review`): the judge's script and branch prefix (its
  `.aletha/policy.json`), the judged tree's branch (`GITHUB_HEAD_REF` in Actions), record and
  change key against the judged tree's `refs/remotes/origin/main`; off a ticket branch or with
  only Markdown changed it prints the reason and passes. `check` without `--root` (agents by
  hand) and `ship` work as before. **Limit:** the check proves that
  a review took place on the current diff and that its findings were answered; it cannot prove
  that the review was good, that the reviewer was really a different agent, or that the author
  copied every finding. Those rest on the skill and the human reading the PR's `## Review` section.
