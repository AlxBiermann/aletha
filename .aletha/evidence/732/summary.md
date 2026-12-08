## Summary

`aletha hook stop` now gates only the sessions that changed the work tree (#646). A session that only answered a question in a checkout on a ticket branch no longer gets that ticket's red gate, its next step and, in the third round, the order to hand the ticket over: when its start record (`aletha hook start`, #731) is there and the work tree's fingerprint still equals the recorded one, the stop goes through with a note on stderr. Every other session is gated exactly as before. Nothing calls `aletha hook start` yet (#733 wires it in `aletha init`, #734 in this repository), so until then every stop is gated as today.

## Changes

- On a ticket branch without its `blocked-<N>` marker, the stop hook reads the record of the stop's session and compares fingerprints before anything else runs. Equal: allowed in the harness's allow format, stderr `hook stop: this session changed nothing in the work tree since it started, so the gate of #<N> is left to the session working on it; the stop goes through.`
- Such a stop runs no gate, leaves the loop guard's state file byte for byte (it may be the working session's) and records no token usage line for the ticket.
- Gated as before: no session id on stdin, no record, an invalid record or another session's, any change since the start (an edit through any tool, a commit, a branch switch), and a fingerprint that cannot be taken (git fails, a listed file cannot be read).
- The fingerprint is compared before the usage line of a gated stop is written, since the usage file is in the work tree.
- Docs: `docs/architecture/session-start.md` (how the stop hook uses the record, and its limits), `docs/architecture/usage.md` (no usage line for a session that changed nothing); the `hook-stop` feature map has the new cases and its driver drives them.

## After merge

none

## Risks and deviations

- A change another session makes while this one runs makes this one look changed too: a stop of the working session in between appends to `.aletha/evidence/<N>/usage.jsonl` in the tree, and the session that only answered a question is then gated as before. Documented under "Still open" in `docs/architecture/session-start.md`; the decision errs on the gated side.
- A session that changed files and changed them back counts as having changed nothing, by definition.
- The record has the trust of the `blocked-<N>` marker: an agent could write one matching the tree it leaves. It only lets a session stop; pre-push and CI still gate the merge.

## Untested until merge

- A live Claude Code or omp session: no harness calls `aletha hook start` before #733 and #734; the tests and the driver call both hooks from sources.
