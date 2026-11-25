## Summary

The ticket asked to write down the facts that ticket agents kept stumbling over. The
`work-ticket` skill, which every ticket agent reads first, is now 59 lines instead of 101, in the
order an agent acts, and leaves out what the tools already say in their own messages. The
stumbling points it still needs are in a new `references/gotchas.md`, one section per step.

## Changes

- The skill's steps now run tighten and start, restate the proof, playbook, build and commit, capture, summary, review, the static gate proof last, ship, reflect.
- New gotchas: the static gate is red on `evidence` and `review` until steps 5 to 7; a pipe hides a gate's exit code; Scope lists no precautions and includes feature maps covering changed files; `start` refusing on overlap means trimming or waiting, not `--allow-overlap`.
- New gotchas: compound proofs go through a quoted heredoc; `--expect-output` must match a measured value; a merge conflict at `ship` needs a hand resolution, a re-review and another `ship`; dropping a key under `strictTypeChecked` lint.
- Removed text that tools now print themselves: the whole-suite proof refusal, the `summary.md` lint rules, the change-key and catch-up details of `ship`, and the obsolete note about `summary.md` on `origin/main`.

## After merge

none

## Risks and deviations

- `SKILL.md` is a protected path (`.agents/skills/*/SKILL.md`), so this PR waits for your merge, although the ticket first said it would merge by itself; the ticket was corrected before start.
- The diff is Markdown only, so the gate needs no review; a reviewer agent still checked every sentence against the tools, and the branch answers each of its findings.

## Untested until merge

none
