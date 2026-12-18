## Summary

Keep `aletha receipt check` from mistaking unexpected failures for bad input. Malformed files and unusable public keys still fail at the same rule, without printing parser messages or key material.

## Changes

- Report malformed receipt or bundle JSON by file path and check valid JSON against the schema.
- Reject keys the decoder cannot read before checking signatures. Only keys on the protected base ref count.
- Remove two catch allowances from the baseline and record the refactoring recipe.

## After merge

none

## Risks and deviations

No drift in the two targeted counts. The feature map already had the date of the new drive, so its date stays the same.

## Untested until merge

none
