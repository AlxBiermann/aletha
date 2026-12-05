## Summary

When omp sends no derived paths, the edit hook reads the file names from the edit's own text. Those
names are relative to the folder the omp session works in. The hook now accepts that folder from
omp (`cwd`) and looks the files up there, so it is ready for a hook that runs in another folder than
the session. The hook file `aletha init` writes already runs the hook in the session's folder, so it
gains nothing today; it sends `cwd` so the event describes itself. This repo's own extension runs the
hook at the checkout root (`tools/hooks/edit.mjs`) and benefits once it sends `cwd` too.

## Changes

- `aletha hook edit --harness omp` reads an optional `cwd` field and resolves relative file names
  (from the edit's headers and from `path`/`paths`) against it. A `cwd` that is not an absolute path
  is ignored, as before.
- The omp hook file `aletha init` writes sends `cwd: ctx.cwd` to the edit hook.
- Tests for both, one more drive case, and the architecture doc and the `hook-edit` feature map
  describe the new field.

## After merge

none

## Risks and deviations

The drive script `.agents/skills/verify-aletha/drivers/hook-edit.mjs` is outside the ticket's Scope;
it gained one case (a relative header with a subfolder `cwd`) at review's request. This repo's own
omp extension (`.omp/hooks/pre/aletha.ts`, protected) does not send `cwd` yet; the ticket leaves that
to the next promote ticket.

## Untested until merge

A live omp session was not run; the tests and the drive feed the hook the event it would get.
