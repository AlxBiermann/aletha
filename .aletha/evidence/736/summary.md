## Summary

On a public repository anyone can comment on an issue, also where `block` asks "Answer here", and
agents read every comment with `gh issue view <N> --comments`. A new command,
`node tools/ticket.mjs answers <N>`, prints only the code owner's comments on an issue, and the
`work-ticket` skill now tells agents to read an answer to a block, and any issue comment, only
through it.

## Changes

- `node tools/ticket.mjs answers <N>` prints each comment by `codeOwner` (login compared without
  case), oldest first, as `--- @<login> <createdAt>` and its body; a stranger's or the App's
  comment never appears, also when it quotes the owner.
- An owner's comment GitHub reports as edited gets `(edited)` on its header line: anyone with
  write access can edit a comment without changing its author.
- Without such a comment it prints `answers: no comment by @<codeOwner> on #<N>` and exits 0.
- Without `codeOwner` in `.aletha/policy.json` it refuses with `next: set codeOwner in .aletha/policy.json`; a missing or extra argument is a usage error (exit 1).
- The `work-ticket` skill says, after its `block` paragraph, that comments are read only with
  `ticket.mjs answers`; `docs/architecture/ticket-tracker.md` describes the command and why it
  filters.

## After merge

none

## Risks and deviations

- The skill tells agents to use the command; nothing stops an agent that runs
  `gh issue view --comments` anyway. That enforcement belongs to the later slices of #673.

## Untested until merge

none
