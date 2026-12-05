## Summary

When omp sends no derived paths, the edit hook reads the file names from the edit's own text. Those
names are relative to the folder the omp session works in. The hook now gets that folder from omp
(`cwd`) and looks the files up there, so a session in a subfolder gets feedback on the right file.

## Changes

- `aletha hook edit --harness omp` reads an optional `cwd` field and resolves relative file names
  (from the edit's headers and from `path`/`paths`) against it. A `cwd` that is not an absolute path
  is ignored, as before.
- The omp hook file `aletha init` writes sends `cwd: ctx.cwd` to the edit hook.
- Tests for both, and the architecture doc and the `hook-edit` feature map describe the new field.

## After merge

none

## Risks and deviations

This repo's own omp extension (`.omp/hooks/pre/aletha.ts`, protected) does not send `cwd` yet; the
ticket leaves that to the next promote ticket. It already makes `path`/`paths` absolute, so only the
header fallback stays relative there until then.

## Untested until merge

A live omp session in a subfolder was not run; the tests feed the hook the event it would send.
