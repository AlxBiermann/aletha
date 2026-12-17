## Summary

Stop background Git maintenance from racing copies and cleanup of temporary repositories in the identity and ticket tests. The tests now disable automatic maintenance in each repository rather than relying on environment variables that a child process can lose. This does not change Git settings in your checkout.

## Changes

- Configure temporary repositories, including seeds and bare origins, before tests start committing or pushing.
- Configure independent clones separately because Git does not copy local settings from the source.
- Check both local settings in the catch-up test's origin, seed, local checkout and server clone.
- Update the fixture notes without changing the historical gate timings.

## After merge

none

## Risks and deviations

none

## Untested until merge

none
