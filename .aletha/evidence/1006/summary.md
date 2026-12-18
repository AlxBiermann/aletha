## Summary

Stop Git from changing temporary repositories while tests copy them after a commit. All 16 affected CLI test files now disable automatic maintenance in each scratch repository before use. The CLI and your Git settings are unchanged.

## Changes

- Use the shared Git setup for gate, map, ratchet, receipt, rules and skill tests, including the admission and SARIF command lists.
- Keep the gate runner’s default `main` and `origin/main` base separate from the `trunk` case with no remote, including when a different directory supplies the judging policy.
- Check that the gate fixture starts on a clean `feature` branch at the base commit with both automatic maintenance settings off.

## After merge

none

## Risks and deviations

none

## Untested until merge

none
