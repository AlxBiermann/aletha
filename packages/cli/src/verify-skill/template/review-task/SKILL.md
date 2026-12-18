---
name: review-task
description: Get an independent review of a task branch before finishing it. Use when a task changes more than Markdown, the review check fails, or you are asked to review a task.
---

# Review a task branch

The reviewer is **never the writing session**. Use a read-only subagent or a fresh session.
If neither is available, ask for a reviewer. Never write your own verdict.

## Prepare the review

Commit the work first. Note `git rev-parse HEAD` and `aletha review hash` together. The latter
is the change key, not the commit ID. A change to Markdown files alone needs no review. If the
command says there is nothing to review, do not invent a hash.

Give the reviewer these inputs:

1. The output of `aletha task show <N>`.
2. The diff against the policy's `base` (default `refs/remotes/origin/main`). Read the ref from
   `.aletha/policy.json` under the state root. With that ref in `base`, run the diff from the
   repository root, not just the current directory:
   `git -C "$(git rev-parse --show-toplevel)" diff "$base"...HEAD -- . ':(exclude).aletha/evidence' ':(exclude).delos/receipts'`.
3. This skill's `references/checklist.md`.

Ask the reviewer to check every item against the goal and diff, read surrounding code as needed,
change nothing and return `approve` or `changes-requested` plus every finding. Each finding needs
`severity` (`blocker`, `major`, `minor` or `nit`), `file` (a path), `line` (a positive line number
or null) and `summary` (one sentence naming the problem and fix).

## Record and check

The author writes `.aletha/evidence/<N>/review.json` beside the proofs. The state root is the
folder printed by `aletha local path` in local mode, or the work tree for tracked files.
Use schema 1 with the numeric task number in `issue`, the harness and reviewer identity in
`reviewer`, the **noted** hash in `changedHash`, the returned `verdict` and the `findings` array.
Copy the verdict and findings exactly. Use `[]` for no findings; `changes-requested` needs at
least one. Do not include secrets: `aletha task pr` publishes the review.

Add a `resolution` to every blocker and major finding (optional for minor and nit):

- `fixed`: commit the fix and send it back for review.
- `ticket:#<n>`: name an existing follow-up or file one with `aletha task new <file>`.
- `wontfix: <reason>`: explain why in one sentence.

Run `aletha review check`. If stale, commit outstanding changes, note the new commit and hash,
and give the reviewer the task, checklist, previous findings with resolutions and the diff since
the reviewed commit, again from the repository root. Keep answered findings and record the
new verdict, findings and noted hash.
Repeat until the check passes. Never refresh the hash without a new review.
