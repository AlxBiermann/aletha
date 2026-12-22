---
name: review-pr
description: Get an independent review of a ticket branch before ship and record it in review.json. Use when the gate check `review` is red, before `node tools/ticket.mjs ship` on a branch that changes more than Markdown, or when asked to review an Aletha PR or diff.
---

# Review a ticket branch

A second agent reads the diff with the repo checklist before `ship`. The gate check `review`
proves that this happened on the current diff and that every blocker and major finding was
answered. It does **not** prove the review was good: the reviewer's care is the only control on
that.

Required when the branch changes a file outside `.aletha/evidence/` that does not end in `.md`.

## Who reviews

Never the session that wrote the code, and never you writing findings for your own diff.

- **omp:** a plain `task` subagent (default agent type; never `reviewer`, which runs a slower model) whose task text is the brief below: the path of the printed file, or its content.
- **Claude Code:** a subagent through the Task tool.
- **No subagent mechanism:** a fresh session that gets only the brief below.

## What the reviewer gets

Commit your work first, so the diff equals what the hash covers. Then print the brief, outside the
repository, and note the commit and change key it names: they identify what the reviewer saw.

    dir=$(mktemp -d)
    gh issue view <N> --json body --jq .body > $dir/ticket.md
    node tools/review.mjs brief --ticket $dir/ticket.md > $dir/brief.md

Hand the reviewer the brief as it is and add nothing: no rationale, no expected verdict. It holds the
ticket, the committed diff, the checklist, the summary for the owner
(`.aletha/evidence/<N>/summary.md`), earlier findings and the reviewer's instructions: targeted
tests, never the ticket-wide gate, and code that changes files only through
`node .agents/skills/verify-aletha/scripts/with-copy.mjs [--git] -- '<command>'` (#102). The
checklist, `.agents/skills/review-pr/references/checklist.md`, is always `origin/main`'s, also on a
branch that changes it. A review of a branch that changes the brief itself runs the main checkout's
copy: `node <main checkout>/tools/review.mjs brief --root <worktree> …`.

The summary lives in the evidence folder, outside the hash: fixing it after the review makes the
review neither stale nor due again, but the next round's brief shows the new text.

### Two passes for a change at a trust boundary

`brief` decides by `origin/main`'s policy: a change that needs a human merge (a protected path or
one outside `agentPaths`, either side of a rename) gets two passes, everything else one. Add
`--escalate` when an ordinary path holds a permission, merge or gate decision. Nothing lowers it
for a first review; "Review again" says when a later round needs only the change since.

1. **Independent pass.** On such a change the brief above says "pass 1 of 2" and holds neither
   the summary nor earlier findings. Give it to a fresh reviewer, and do not mention what was
   withheld. It answers with one JSON object: the change key and its findings, each with trigger,
   consequence and place, or an empty list. Save the answer unchanged as `$dir/first.json`.
2. **Reconciliation.** Run `brief` again with `--assessment $dir/first.json` and give the result to
   the same reviewer, or to a fresh session when the harness cannot resume one: the brief holds the
   first assessment and everything else, so nothing depends on the session. Its verdict and
   findings are the review. Every finding of the first pass is in it; one it rejected is recorded
   with the resolution `wontfix: <the reviewer's reason>`.

A missing, malformed or outdated first assessment stops the second brief. When the change key
moved, discard the assessment and start with a fresh reviewer. Keep all of these files in the temp
folder, never in the evidence folder. A design can be challenged with a first pass before you
build; that does not replace the review of the finished diff.

### Optional: advice about the proofs

When the base policy names a decision model, you may add what a model thinks of the committed
proofs. Only a person's consent sends transcripts to a hosted provider: never pass
`--allow-hosted-transcripts` for someone, ask for a key or commit proofs early for this. Run the
installed, trusted CLI, not this branch's build, on the committed snapshot:

    { node tools/review.mjs brief --audit-context && aletha evidence audit <N>; } > $dir/audit.txt
    node tools/review.mjs brief --ticket $dir/ticket.md --audit $dir/audit.txt > $dir/brief.md

A score of `supported` never waives a check, and `unsure` or `not shown` only says which proof to
look at first: the reviewer still checks every proof's command, asserted output and rejecting
cases, and every claim of the summary. Advice sets no verdict and creates or settles no finding.
`brief` shows it in an ordinary review and in the reconciliation, never in the independent pass.
It drops advice that does not match the ticket, commit, change key and committed proofs, says so on
stderr, and the review goes on without it. That is the normal case: proofs are often not committed
yet. Capture it again for every round.

## What it returns

A verdict, `approve` or `changes-requested`, and a list of findings, each with:

- `severity`: `blocker` (must not merge: security, data loss, a gate that can be bypassed),
  `major` (wrong behaviour or a missing rejecting case), `minor`, or `nit`;
- `file`: always a path, never `null`: the file the finding is about,
  `.aletha/evidence/<N>/summary.md` for the summary, and for a finding about the diff as a whole
  the file where the fix belongs; `line`: the line, or `null` when there is no single line;
- `summary`: one sentence naming the defect and the fix.

## Record it

Write `.aletha/evidence/<N>/review.json` with the hash you noted when you handed over the diff:

    { "schema": 1, "issue": <N>, "reviewer": "<harness> <agent type or id>",
      "changedHash": "<the noted hash>", "verdict": "<as returned>",
      "rounds": [{ "kind": "two-pass", "commit": "<the noted commit, 40 characters>",
                   "changedHash": "<the noted hash>" }],
      "findings": [{ "severity": "major", "file": "tools/x.mjs", "line": 12,
                     "summary": "<as returned>", "resolution": "fixed" }] }

`rounds` lists every round, oldest first, and ends with the one this record is about: `two-pass`
(independent pass and reconciliation), `one-pass`, or `delta` ("Review again"). Add a round, never
rewrite one: the next brief checks each commit against its hash, and the PR body shows the list.

Copy findings and verdict as returned; never drop or soften one. Then answer each finding with a
`resolution`, required for `blocker` and `major`, optional for `minor` and `nit`:

- `fixed`: you changed the code (commit it);
- `ticket:#<n>`: an existing ticket covers it; file a new one (`node tools/ticket.mjs new <file.md>`
  with a `## Related` line `- #<N> (follow-up-of): <why>`) only for a defect you reproduced or for
  work an MVP requirement needs;
- `wontfix: <reason>`: not changed here; say why in one sentence: the finding is wrong, or not
  worth it, or outside the ticket's Scope and written under `## Risks and deviations` in
  `summary.md`, which is where every other out-of-Scope finding goes.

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
round. When it is stale, commit and print the brief again: it shows the earlier findings with your
resolutions and the current summary.

On a change with two passes, `brief` decides what the round is and says so on stderr:

- **"a delta round":** the brief holds what changed since the last round. Give it to the same
  reviewer (or a fresh session when it cannot be resumed) and record the round as `delta`.
- **"a fresh pass is due":** a fresh reviewer starts with the independent pass, then the
  reconciliation, as in a first review. Due when the change since the last two-pass review touches
  a path in `review.freshPassPaths` or is larger than `review.freshPassLines` lines, both in
  `origin/main`'s `.aletha/policy.json`, or when `rounds` names no two-pass review that checks out.

Ask for a fresh pass yourself, with `--escalate`, when a small fix on another path changes what a
token reaches, what crosses between jobs, what counts as a passed check or what may merge.

On a change with one pass, add `git diff <reviewed commit>..HEAD -- . ':(exclude).aletha/evidence'`
and name the hunks that came from `main`; the round is `one-pass` again.

Record the new verdict, the new findings, the new hash and the round; keep the answered findings.
Repeat until a review needs no further code change. A fix you make without sending it back is
unreviewed code.
