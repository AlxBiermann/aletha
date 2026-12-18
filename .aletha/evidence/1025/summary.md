## Summary

Remove nine exceptions for ignored errors in the verify commands without changing their messages or exit codes. A file the system cannot inspect still counts as unavailable, and invalid JSON still fails verification. Unexpected failures in the code that checks a record no longer look like missing files.

## Changes

- Keep missing roots distinct from files, refuse existing installs and never pick a default skill from an incomplete directory listing.
- Keep hashing the app and driver bytes and the map without its status and date. A failed run still removes the previous record before marking the map as a draft.
- Check file type and ownership together. Cleanup still requires a matching owner marker and process record, and checks the group leader's identity before stopping it.
- Document the directory lookup rule and refresh the three verify feature maps.

## After merge

none

## Risks and deviations

No baseline drift: the six files had all nine listed counts. The ratchet removed only those counts; there were no measured values for them. The install and lint maps already carried the drive date, so their wording now spells out the existing refusal and record rules.

## Untested until merge

none
