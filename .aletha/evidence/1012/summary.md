## Summary

Remove eight ratchet violations from correction collection and proposal path checks without changing the commands. `correct collect` keeps the same queue order and source links. `correct propose` still rejects invalid files before running a check.

## Changes

- Count added lines and review findings before filtering them, so source links keep their original numbers.
- Keep the literal Git path when its quoted bytes cannot be decoded as UTF-8.
- Handle failed file lookups separately from the decisions to create a queue, keep a symlink target's mode or refuse a proposal.
- Record the scan recipe and clarify both feature maps after running their drivers.

## After merge

none

## Risks and deviations

No target drift: the eight violations matched the ticket across seven file and rule pairs. Both maps already had the verification date, so their notes changed while the date stayed the same.

## Untested until merge

none
