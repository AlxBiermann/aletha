## Summary

`aletha evidence audit` now accounts for every request it sends to the decision model, through
the bound invocation of #1133. Each request is staged as call metadata only (time, provider,
answering model, token counts, or `unknown`) for the issue whose committed evidence was audited,
and only when that ticket's branch is checked out; `aletha usage record` imports it once. The
advice itself, its stdout, exit 0, consent, scan and skip rules are unchanged, and the audit
still changes no evidence file, review, check or verdict.

## Changes

- `program.ts` injects `invocation` from `decide/index.ts` into `evidenceCommand`; the evidence module, which the gate imports, only gets a typed dependency and still imports nothing of `decide`.
- The audit creates one invocation after the snapshot is prepared, with the prepared issue as the explicit ticket; a skip before that (missing consent, failed scan, gate, proof run, CI) creates none and sends nothing.
- Another ticket's branch, an ordinary branch or a detached HEAD still get the advice; their requests are counted for no ticket, even after switching back.
- A request that could not be staged adds one fixed stderr line, `evidence audit: usage not staged`; stdout and exit code stay the same and nothing is sent again.
- `auditEvidence` of `@aletha/cli` keeps its signature and stages nothing.
- The `evidence-audit` drive now checks the staged records' exact fields and privacy, unchanged files and `evidence check` output across each audit, and a double `usage record` import that adds four calls once without any request.

## After merge

none

## Risks and deviations

- P4 reruns the existing `decision isolation` tests unchanged; the composed CLI itself is accepted by the real `gate:boundaries` run in P6. `packages/cli/src/decide/boundaries.test.ts` is outside this ticket's Scope.
- `docs/architecture/evidence.md`, "Evidence audit", is outside Scope and not updated: it still calls the advisor "#228's `decide`" (now that `decide` through #1133's bound invocation), says nothing of per-request usage staging or unattached runs, and lists stderr as only `decision:` lines, without `evidence audit: usage not staged`. `docs/architecture/usage.md` already names evidence audits as a caller of the invocation; the command's help and `features/evidence-audit.md` describe the new behaviour.

## Untested until merge

none
