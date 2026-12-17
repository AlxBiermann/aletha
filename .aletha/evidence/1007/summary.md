## Summary

Stop background Git maintenance from racing copies and cleanup of temporary repositories in the identity and ticket tests. The tests now disable automatic maintenance in each repository rather than relying on environment variables that a child process can lose. This does not change Git settings in your checkout.

## Changes

- Configure temporary repositories, including seeds and bare origins, before tests start committing or pushing.
- Configure independent clones separately because Git does not copy local settings from the source.
- Check both local settings in the catch-up test's origin, seed, local checkout and server clone.
- Reuse setup and refusal checks across the launcher and ticket tests without dropping cases.
- Lower the recorded line limits for the four shortened tests to their measured sizes.
- Update the fixture notes without changing the historical gate timings.

## After merge

none

## Risks and deviations

The scope now includes `.aletha/baseline.json` because #979 requires recording the reductions.
No limit increased.

Until #870, the repository's evidence reader rejects `rounds.jsonl`. The one untracked stop
record is archived outside the checkout with its SHA-256 verified, not included in this PR.

## Untested until merge

none
