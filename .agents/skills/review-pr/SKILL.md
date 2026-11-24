---
name: review-pr
description: Get an independent review of a ticket branch before ship and record it in review.json. Use when the gate check `review` is red, before `node tools/ticket.mjs ship` on a branch that changes more than Markdown, or when asked to review a Trellis PR or diff.
---

# Review a ticket branch

A second agent reads the diff with the repo checklist before `ship`. The gate check `review`
proves that this happened on the current diff and that every blocker and major finding was
answered. It does **not** prove the review was good: the reviewer's care is the only control on
that.

Required when the branch changes a file outside `.trellis/evidence/` that does not end in `.md`.

## Who reviews

Never the session that wrote the code, and never you writing findings for your own diff.

- **omp:** a plain `task` subagent (default agent type; never `reviewer`, which runs a slower model) whose task text is the reviewer brief: the inputs under "What the reviewer gets", the instructions after them, and the return format under "What it returns".
- **Claude Code:** a subagent through the Task tool.
- **No subagent mechanism:** a fresh session that gets only the three inputs below.

## What the reviewer gets

Commit your work first, so the diff equals what the hash covers. Note `node tools/review.mjs hash`
and `git rev-parse HEAD` now: they identify what the reviewer saw. Then give the reviewer exactly:

1. The ticket: `gh issue view <N> --json body --jq .body`.
2. The diff: `git diff origin/main...HEAD -- . ':(exclude).trellis/evidence'`.
3. The summary for the owner: `.trellis/evidence/<N>/summary.md` (step "Summary for the owner" of
   the `work-ticket` skill), when the branch has one.
4. The checklist: `.agents/skills/review-pr/references/checklist.md`. It is a protected path, so a
   branch that changes it waits for the owner, and its review uses the checklist of `origin/main`
   (`git show origin/main:.agents/skills/review-pr/references/checklist.md`).

The summary lives in the evidence folder, outside the hash: fixing it after the review makes the
review neither stale nor due again, but send the new text along with the next round.

Ask it to check every checklist item against the diff and the ticket's Goal, read surrounding code
where the diff is not enough, and change nothing. Code it runs that changes files in the repo (a
proof, a repro) runs only through `node .agents/skills/verify-trellis/scripts/with-copy.mjs [--git] -- '<command>'`,
never in a copy it builds by hand that links this repo's `node_modules`: a `pnpm` command there
rewrites this repo's install (#102). Ask it to return its verdict and findings in the format under
"What it returns".

## What it returns

A verdict, `approve` or `changes-requested`, and a list of findings, each with:

- `severity`: `blocker` (must not merge: security, data loss, a gate that can be bypassed),
  `major` (wrong behaviour or a missing rejecting case), `minor`, or `nit`;
- `file` and `line` (`null` when the finding has no single line);
- `summary`: one sentence naming the defect and the fix.

## Record it

Write `.trellis/evidence/<N>/review.json` with the hash you noted when you handed over the diff:

    { "schema": 1, "issue": <N>, "reviewer": "<harness> <agent type or id>",
      "changedHash": "<the noted hash>", "verdict": "<as returned>",
      "findings": [{ "severity": "major", "file": "tools/x.mjs", "line": 12,
                     "summary": "<as returned>", "resolution": "fixed" }] }

Copy findings and verdict as returned; never drop or soften one. Then answer each finding with a
`resolution`, required for `blocker` and `major`, optional for `minor` and `nit`:

- `fixed`: you changed the code (commit it);
- `ticket:#<n>`: out of scope; file it with `node tools/ticket.mjs new <file.md>` and a
  `## Related` line `- #<N> (follow-up-of): <why>`;
- `wontfix: <reason>`: the finding is wrong or not worth it; say why in one sentence.

A `fixed` finding whose fix needs its own proof (a new rejecting case, a sharper command) changes
the frozen proof criteria: add or edit the criterion in the issue, capture it, and finish with
`node tools/ticket.mjs ship --criteria-changed "<finding and what changed>"`, so the change shows
in the PR body. Never drop or weaken a criterion to answer a finding.

`node tools/review.mjs check` validates the file; `pnpm gate --only review` runs the same check.

## Review again

`changedHash` is the branch's own change: its hunks with 3 lines of context
(`tools/lib/change-key.mjs`). It goes stale, and the check red, when that change differs from the
reviewed one: a fix or any other edit of yours, a merge of `main` that changed a line inside or
within 3 lines of one of your hunks, or a conflict you resolved by hand. A merge of `main` that
changed other files, or other parts of your files further away, keeps the review current: no new
round. When it is stale, commit, note the new hash and commit, and send the reviewer the ticket,
the checklist, the current `summary.md`, the earlier findings with your resolutions, and
`git diff <reviewed commit>..HEAD -- . ':(exclude).trellis/evidence'`, naming the hunks that came
from `main`. Record its new verdict, its new findings and the new hash; keep the answered findings.
Repeat until a review needs no further code change. A fix you make without sending it back is
unreviewed code.
