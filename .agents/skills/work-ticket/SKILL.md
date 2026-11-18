---
name: work-ticket
description: Take one Trellis board ticket from Ready to a merged PR with evidence. Use when asked to work on, implement, pick up, or continue an issue or ticket in this repo, or when given an issue number or URL.
---

# Work a ticket

One ticket, one branch, one PR. You are done when `node tools/ticket.mjs ship` prints `merged` or
`awaiting human merge`, not before.

1. **Start.** Read the ticket first (`gh issue view <N> --json body --jq .body`): `start` freezes
   its `## Proof criteria`. A criterion you cannot turn into a command is a ticket defect: tighten
   it now with `gh issue edit`, keeping its intent. Then `node tools/ticket.mjs start <N>`. If it
   refuses, fix the cause it names.
2. **Restate the proof.** For each criterion `P<n>`, write down the exact command whose exit code
   proves it before you write code. The criteria are frozen in `.trellis/evidence/<N>/criteria.json`.
   Change them after `start` only in the open: a criterion that still cannot become a command, a
   command that needs tightening, or a review fix that needs its own proof. Edit the issue (keep
   the intent; never weaken a criterion to get green), then finish with
   `node tools/ticket.mjs ship --criteria-changed "<what changed and why>"`; the reason and the
   changed lines appear in the PR body. Without the flag, `coverage` and `ship` refuse. Ticking
   boxes is no change.
3. **Open the playbook** the ticket names: `references/feature.md`, `references/bugfix.md`,
   `references/chore.md`.
4. **Build in small verified steps.** Run `pnpm gate` after each. A gate message names its fix;
   apply it at the cause. Never weaken a check or touch a protected path to get green unless the
   ticket is about that path.
5. **Capture evidence** against the real artifact for every criterion:
   `node tools/evidence.mjs run P1 "<claim>" -- <command>`. Commands must run from a clean checkout;
   CI executes them again. A proof that writes files or needs its own git branch runs in a scratch
   copy: `node .agents/skills/verify-trellis/scripts/with-copy.mjs [--git] -- '<cmd>'`, never a
   hand-built `mktemp` copy. Every proof runs with colour off, `CI=1`, and no GitHub tokens. Assert
   output with `--expect-output '<regex>'` (multiline, ANSI stripped) instead of a hand-built
   `grep` wrapper. Prove that a check rejects bad input with `--expect-exit 1`. If a `verify-*`
   skill exists, drive the feature through it.
6. **Get an independent review** when the branch changes more than Markdown: commit, then follow
   the `review-pr` skill. A second agent reviews the diff; you record `review.json`, resolve every
   blocker and major finding, and send changed files back until the gate check `review` is green.
   A proof that runs the whole `pnpm gate` passes only after this step: capture it last.
7. **Commit** small conventional commits (`feat(core): …`), then `node tools/ticket.mjs ship`.
   On a red check it prints the failing log; fix and ship again. `ship` re-runs every proof but
   rewrites a transcript only when the source, the exit code or the `--expect-output` verdict
   changed (`node tools/evidence.mjs rerun --refresh` rewrites all), so a re-ship of an unchanged
   branch pushes nothing; it waits up to 10 min for CI to start, printing a line per minute.
8. **Reflect** (five minutes at most):
   - A human corrected you, or the same gate or tool failure hit you twice: record it with the
     `correct` skill.
   - You needed a repo fact that was slow to find: put it where the next agent looks first (a
     clearer error message, a check, a skill reference), `AGENTS.md` last.
   - Follow-up work: `node tools/ticket.mjs new <file.md>` with a `## Related` line
     `- #<this ticket> (follow-up-of): <why>`. Do not widen this ticket.

Blocked on an irreversible or scope-changing decision:
`node tools/ticket.mjs block <N> "<question, options, your recommendation>"`, then stop.
