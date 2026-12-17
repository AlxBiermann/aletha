## Summary

Stop Git from starting background maintenance while tests copy temporary repositories. The affected CLI tests now disable automatic maintenance in each scratch repository, including the bare clone used for local paths. This changes neither Aletha commands nor the user's Git settings.

## Changes

- Use the shared Git setup for snapshot, init, local, task and verification tests.
- Configure the bare clone before adding its linked work tree and check that the clone stays bare.
- Check that the local task fixture disables both automatic maintenance settings and starts clean on `main` with no `.aletha` folder in the work tree.
- Refresh eight feature maps and clarify when `init` needs `--repo` and where local tasks are stored.

## After merge

none

## Risks and deviations

The init tests cover refusal of an enclosing repository's remote and a non-GitHub remote. The CLI driver covers missing and GitHub remotes, not those two refusals.

## Untested until merge

none
