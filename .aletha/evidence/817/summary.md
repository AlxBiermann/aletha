## Summary

Verify that the gate `aletha init` plans for the Angular reference app checks its components and templates. The new tests run that gate on temporary copies of the app. The original sources pass the Angular preset unchanged.

## Changes

- Check that `ratchet`, `feature-map` and `map-drift` start red and that creating the first baseline turns `ratchet` green.
- Add comments to the copied root template and the todo component’s inline template. Require `aletha/no-comments` to name both files.
- Add a subscription in the copied root component’s constructor. Require `aletha/no-unmanaged-subscribe` to flag `src/app/app.component.ts`.
- Check that `aletha init detect` reports Angular and TypeScript from the reference app’s dependencies.

## After merge

none

## Risks and deviations

The ticket scope now spells out both template checks and the TypeScript expectation. Unlike the other reference apps in the detection drive, Angular declares `typescript`, so its expected third line is `typescript: yes (dependency typescript)`.

## Untested until merge

none
