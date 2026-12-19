## Summary

Read advisory call records alongside existing Claude Code and omp session snapshots before any producer starts writing them. The source CLI now validates the whole ticket file, including calls with unknown usage, without treating a call as a session. No advisory writer is enabled.

## Changes

- Keep the latest totals per harness and session in first-seen order. Stop and session scans append only changed snapshots, even after a call without a trailing newline.
- Accept only a local UUID, ticket number, UTC time, provider and either the answering model with both reported token counts or an explicit unknown measurement. Reported zeros remain distinct from unknown usage.
- Count identical imports once in the reader, keep distinct IDs and reject conflicting reuse. Reject repeated fields and numbers that could round into integers. Report malformed calls by line without repeating their data.
- Check the containing ticket in evidence, stop, session scans and historical metrics. A bad file contributes no session totals to metrics and prevents appending, without changing the stop verdict.

## After merge

none

## Risks and deviations

- Scope was extended before editing to carry the ticket through the shared stop recorder and the metrics reader, including their tests and the two metrics maps. Metrics still count sessions only. Advisory totals, import and promotion of the protected reader precede writer activation in separate tickets.
- A valid model identifier can resemble private text. Producers must also screen private echoes at source; this reader does not have the original request or credentials.
- Review expanded P2 to cover duplicate keys, numeric rounding and private keys in malformed calls. Its command and all existing assertions remain in place.

## Untested until merge

none
