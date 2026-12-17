## Summary

Stop Git from removing temporary files while the evidence tests copy a repository. The affected tests now turn off automatic maintenance in their own repositories before the first commit, without changing your Git settings.

## Changes

- Use the same local setup for temporary repositories in the release, evidence, gate, hook, Git, packaging and review tests, including bare destinations, a nested repository and a fresh clone.
- Check that both evidence copies inherit the settings and that committing in one leaves the other’s HEAD and index untouched.
- Clean up each evidence copy when its test finishes, including when setup or an assertion fails.

## After merge

none

## Risks and deviations

Added `.aletha/baseline.json` to the ticket scope because sharing cleanup reduced the measured line count of `tools/evidence.test.mjs` from 764 to 694. The gate requires lowering the allowance to match.

## Untested until merge

none
