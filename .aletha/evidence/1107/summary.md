## Summary

The `correct` skill now tells an agent recording a correction that, only when `decisionModel` is
configured and it has caller access, it may ask `correct suggest` for a class hint. The agent
still checks the queue, picks `--class` itself and records by hand on a skip or no match. Nothing
else in the skill changes, and nothing is enabled or sent by this change.

## Changes

- `.agents/skills/correct/SKILL.md`: one line under "Record, every time", after the class-reuse
  instruction, names `correct suggest --note "<one sentence>" [--file <path>]` as an optional hint.

## After merge

none

## Risks and deviations

- The skill entry is a protected path, so this PR waits for the owner's merge.
- The hint is one long physical line so the opt-in, the caller's choice and the manual fallback
  stay together (P1 reads the line whole).

## Untested until merge

none
