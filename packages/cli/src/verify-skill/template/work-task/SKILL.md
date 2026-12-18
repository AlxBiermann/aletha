---
name: work-task
description: Take one local task from Ready to a verified branch. Use when asked to implement or resume a task, or when aletha task next names one to start or continue.
---

# Work a local task

One task, one branch. Run commands in the repository. `aletha local path` prints the local
folder that holds the tasks, skills and evidence. Commit only the repository changes.

1. **Read and tighten.** If no number was given, run `aletha task next`. If it says to groom
   a requirement, use `groom-task` instead. Read `aletha task show <N>` and the affected code.
   Before the first start, edit the Markdown file it names so Scope covers every path you need
   and each criterion has one command with an observable result. Include a rejecting case per
   validator. No proof runs the gate or the whole suite.
2. **Start.** From a clean work tree run `aletha task start <N>`. It creates the task branch
   and freezes the criteria, or resumes the recorded branch with its original freeze. Resolve
   any refusal before editing code. Restate each criterion's exact command, expected exit
   code and any output to match.
3. **Build.** Open the task's Playbook here: `references/feature.md`, `references/bugfix.md`
   or `references/chore.md`. Work in small steps. Run `aletha gate run --changed` and commit
   each working step. Fix failures at their cause; a missing proof needs a capture, not a
   weaker check. The review row stays red until step 5 for changes beyond Markdown.
4. **Prove.** For every criterion run `aletha evidence run <id> "<claim>" -- <command>`.
   Use its actual ID, such as `P1`. Put `--expect-exit 1` for an expected rejection and
   `--expect-output '<regex>'` for the measured result before `--`. Match the specific reason
   for a rejection, not just a nonzero exit. Where a `verify-<app>` skill exists, read it in
   the local folder's `.agents/skills/` and capture the relevant drive through it. Keep each
   command repeatable and leave the work tree clean.
5. **Review.** Commit any remaining changes. Follow `review-task` in the local folder's
   `.agents/skills/` to get an independent review for changes beyond Markdown. Run
   `aletha review check`. If a fix changes the diff, refresh the proofs and review again.
6. **Verify.** Run `aletha task done` on the task branch. If a
   frozen criterion had to change, preserve its intent, edit the task Markdown, capture the
   revised proof and use `aletha task done --criteria-changed "<what changed and why>"` instead.
   Never edit the freeze. This reruns the proofs and the full gate. Done means the command
   printed `verified:`. Otherwise fix the cause and retry. The branch stays local and unmerged.
7. **Reflect.** For a repeated mistake, run
   `aletha correct add --class <kebab-case> --source "<task or commit>" --note "<what went wrong>"`.
   File follow-up work separately with `aletha task new <file>` from a Markdown file starting
   with `# <title>`.

Blocked on a human decision? Run `aletha task block <N> "<question>"` with the options and
your recommendation on one line, then stop. Once the human answers and returns the task to
Ready, resume with `aletha task start <N>`.
