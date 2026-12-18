## Summary

Remove five ratchet violations without changing which inputs pass. The baseline update lowered four file and rule pairs by five violations in total, exactly as listed in #1020. All 244 tests in the five unchanged suites passed, as did the ratchet CLI drive.

## Changes

- Compare both sides in file and rule order, counting missing entries as zero. Keep the count report before any base comparison failure.
- Resolve named files through the nearest real parent when a filesystem lookup fails.
- Report invalid SARIF bases and malformed file paths at the keys that supplied them. Keep remote hosts out of the count.
- Document SARIF path errors in the feature map and add a refactoring recipe.

## After merge

none

## Risks and deviations

No drift in the targeted counts or measured values. The feature map already had the date of the successful drive, so only its description changed.

## Untested until merge

none
