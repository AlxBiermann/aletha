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
   refuses, fix the cause it names. In a session started in the ticket's own worktree (the
   directory `start <N> --worktree` printed), this `start` resumes it; work and `ship` there.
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
   skill exists, drive the feature through it. No proof runs the test suite: the exec gate runs
   it once (`gate-exec` in CI, the pre-push hook in `ship`), and `run` refuses a `pnpm gate` that
   selects the `test` check (neither `--phase` nor `--only`, `--phase exec`, or an `--only` list
   with `test` and no `--phase static`) and vitest without a file filter. Prove the ticket's tests
   by path:
   `pnpm exec vitest run --config vitest.config.ts <path> -t "<name>"` with
   `--expect-output 'Tests +[1-9][0-9]* passed'`. A frozen criterion that names such a command is
   captured with the replacement the refusal names (`pnpm gate --phase static`, the `--only` list
   without `test`, or tests by path): no criteria change, since `coverage` compares proof ids and
   the frozen criteria text, not commands. Say so in `summary.md` under "Risks and deviations".
6. **Summary for the owner.** When the branch changes more than Markdown, write
   `.trellis/evidence/<N>/summary.md` before the review. `ship` puts it at the top of the PR; the
   owner reads only that to decide what to do and to merge. Write for him: plain words, the action
   first, exact button names and commands. Exactly these sections, in this order:
   - `## Summary`: 2–5 sentences: what the ticket asked for and what changes for someone using the
     repo. No file lists.
   - `## Changes`: 1–8 bullets, one behaviour each.
   - `## After merge`: steps only the owner can do, one bullet each, with the exact command or UI
     path (`node tools/setup/github.mjs --apply`), or the bare word `none`. A code block goes
     indented under its bullet. `ship` lists the steps under "What you need to do" after how to
     merge, which it works out itself: do not repeat that.
   - `## Risks and deviations`: where you departed from the ticket, what you decided without
     asking, known limits, or `none`.
   - `## Untested until merge`: what could not run before merge (workflows that run from the base
     branch, live GitHub behaviour), or `none`.

   No `TODO`, `TBD` or `<…>` placeholders, no HTML comments, no "closes/fixes/resolves #n". The
   gate lints the file; it lives in the evidence folder, so editing it makes neither the review
   nor the proofs stale. Never add notes to the PR with `gh pr edit` after `ship` (that restarts
   CI and is lost when you stop): put them here, then ship again. While origin/main's
   `tools/lib/evidence-bundle.mjs` does not name `summary.md`, CI rejects the file and `ship`
   refuses it: delete it, and `ship` writes a generated summary instead.

7. **Get an independent review** when the branch changes more than Markdown: commit, then follow
   the `review-pr` skill. A second agent reviews the diff and `summary.md`; you record
   `review.json`, resolve every blocker and major finding, and send changed files back until the
   gate check `review` is green. The static-gate proof (`pnpm gate --phase static`) includes
   `review` and passes only after this step: capture it last.
8. **Commit** small conventional commits (`feat(core): …`), then `node tools/ticket.mjs ship`.
   On a red check it prints the failing log; fix and ship again. `ship` re-runs every proof but
   rewrites a transcript only when the branch's own change (its hunks with 3 lines of context,
   `tools/lib/change-key.mjs`) is no longer as it was when the proof ran (your edit, a merge of
   `main` that changed a line inside or within 3 lines of a hunk, a conflict you resolved), the
   exit code or the `--expect-output` verdict changed, the run has no `changeHash` yet, or it holds
   the content key of #155 while `main` already has the change key
   (`node tools/evidence.mjs rerun --refresh` rewrites all). So a
   re-ship of an unchanged branch pushes nothing, and a merge of `main` that changes other files or
   other parts of your files keeps every proof and the review current. `ship` waits up to 10 min
   for CI to start, printing a line per minute. When `main` moves while an armed PR waits, `ship`
   updates the PR on GitHub's side and keeps waiting
   (`ship: main moved; updated PR #<n> to <sha7> (<k>/3)`), as long as `main` changed none of your
   files, or a trial merge keeps the change key of every record
   (`ship: main changed <files> away from this branch's hunks; proofs and review stay current`).
   Otherwise `ship` merges `origin/main` here without pushing, re-runs the proofs and stops: do
   the re-review round it names, then ship again. After three updates it stops with auto-merge
   still armed; ship again once the other merges landed.
9. **Reflect** (five minutes at most):
   - A human corrected you, or the same gate or tool failure hit you twice: record it with the
     `correct` skill.
   - You needed a repo fact that was slow to find: put it where the next agent looks first (a
     clearer error message, a check, a skill reference), `AGENTS.md` last.
   - Follow-up work: `node tools/ticket.mjs new <file.md>` with a `## Related` line
     `- #<this ticket> (follow-up-of): <why>`. Do not widen this ticket.

Blocked on an irreversible or scope-changing decision:
`node tools/ticket.mjs block <N> "<question, options, your recommendation>"`, then stop.
