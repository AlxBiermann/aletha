## Summary

Use `fixtures/verify-generated/angular/verify-reference-app/` to verify the Angular reference app in Chromium. The installed generator found the production build and launch steps in a fresh copy of the fixture without an Angular template change. All three features have recorded passes, and the committed skill matches the scratch output byte for byte.

## Changes

- Check the counter after two clicks and a reload, and check blank input, task order and reset in Todos.
- Check the dark mode box and both page colours before and after reloads with the setting on and off.
- Serve the production files on a free loopback port after `NG_CLI_ANALYTICS=false pnpm run build`. The doctor rejects a missing install and a missing or stale build.
- Document the generated skill next to the Angular fixture. The fixture itself stays unchanged.

## After merge

none

## Risks and deviations

Angular rejected Node 24.14.1. The local drives used Node 24.23.0 and the CLI from `node packages/cli/src/bin.ts`. The scratch repository ignores `.aletha/.cache/`; only the generated verification skill and its records belong here. CI checks the records rather than repeating the local browser drives.

## Untested until merge

none
