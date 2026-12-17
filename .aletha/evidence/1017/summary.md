## Summary

Remove ten swallowed-error findings from the session hooks without changing what the harness sees. The hooks now distinguish bad input and unreadable files from unexpected errors. A session still needs a matching fingerprint to skip the stop gate.

## Changes

- Treat unreadable input, including a stream too large for a string, as empty. Decode edit input once and keep separate messages for invalid JSON and a valid non-object. Start and stop still treat either as an empty event.
- Read the same session record at start and stop. Keep the first valid fingerprint and clean up temporary files after failed writes.
- Run the gate when git fails or a listed file cannot be read. An aborted Cursor stop still clears the loop state outside a work tree.
- Remove only the ten targeted counts across seven files. There was no target drift. Both feature maps already had the date of the successful drives, so their descriptions were refreshed without changing coverage.

## After merge

none

## Risks and deviations

The fingerprint reader reports failed git commands as plain errors. The stop hook recognizes their current message format; a change to that format would need a matching update.

Main lowered the line count for `packages/core/src/gate-config.test.ts` from 674 to 667. One stop went red on `ratchet` before merging main brought in that reduction. The stop hook wrote the round to `rounds.jsonl`, which the repository's evidence reader does not yet accept (#870). The record was retained in the local cache rather than added to the bundle.

## Untested until merge

none
