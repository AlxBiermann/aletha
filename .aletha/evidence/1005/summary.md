## Summary

Stop Git from changing temporary repositories while tests copy them after a commit. Hook and usage tests now turn off automatic maintenance before the first commit, without changing your Git settings or the Aletha CLI.

## Changes

- Use one shared setup for temporary repositories, including nested destinations and bare origins.
- Apply the same settings to scratch clones, which do not inherit local Git settings.
- Fail setup on Git errors instead of writing to an enclosing checkout.
- Check that an immediate copy keeps the original commit and both local settings.

## After merge

none

## Risks and deviations

none

## Untested until merge

none
