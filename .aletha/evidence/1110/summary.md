## Summary

The ticket asked for an explicit, advice-only `aletha evidence audit [<issue>]` that asks the
policy's decision model whether each committed proof transcript shows its claim. A repository
whose committed base policy names a `decisionModel` can now run it and gets one line per proof
(`P1 supported p=0.94`, `P2 unsure p=0.55`, `P3 not shown p=0.12` or `P4 skipped: <reason>`), or
one `skipped: <reason>` line, always with exit 0. No check, record, review, merge decision or gate
row changes. This repository stays opted out and prints `skipped: not configured`.

## Changes

- New command `aletha evidence audit [<issue>] [--allow-hosted-transcripts]` in
  `packages/cli/src/evidence/audit.ts`. It sends one request per committed proof, in numeric id
  order, using only what #1109 prepared from one commit. A failed call skips only its own proof.
- A hosted provider receives the claim, command and transcript excerpt only with
  `--allow-hosted-transcripts` on that call. A loopback provider needs no flag. Proof runs, the
  gate, CI and local task mode skip before any request leaves.
- `program.ts` passes #228's `decide` to `evidenceCommand`. `evidence/index.ts`, which the gate
  imports, does not import decision code, and `gate:boundaries` stays green.
- `auditEvidence` of `@aletha/cli` returns the unrounded scores with the commit and digest, plus
  the answering model and input tokens of each answered call, for #1102. No ledger is written.
- On stderr, one `decision:` line per score names the model that answered. A model ID that is not
  plain or repeats the request is shown as `[redacted]`.
- Help and `docs/architecture/evidence.md` ("Evidence audit") explain the three data fields, the
  consent flag, the limits of the secret scan and why to run a trusted CLI.
- New drive `evidence-audit` with a loopback stub, new map, and the synthetic replies in
  `fixtures/evidence/audit-replies.json`. The `evidence` map points to the new drive.

## After merge

none

## Risks and deviations

- Scope gained `packages/cli/src/evidence/audit-source.ts`, with the coordinator's approval and
  recorded in the issue. `decide` needs the whole policy, and #1109 returned only its
  `decisionModel`. Reading the policy again would break "no re-read between approval and
  dispatch". The new internal `prepareTrustedEvidenceAudit` hands the policy it already checked to
  the audit. The public `prepareEvidenceAudit` and its result are unchanged, and the policy is
  never printed, sent or returned.
- `decide`'s `not configured`, `no access` and `invalid policy` stop the whole audit with one
  `skipped:` line. They come before any request leaves, so no request is made.
- The model ID screen for the `decision:` lines (`shownModel`) is a copy of the one in
  `correct suggest`. Sharing it needs a module outside this ticket's Scope that neither command's
  imports pull `decide` through, so it is not shared here.
- Probabilities show with two decimals. The class uses the full number, so `0.7000000001` prints
  `supported p=0.70` and `0.7` prints `unsure p=0.70`.

## Untested until merge

No real provider was called. Every hosted request was caught by an injected transport, and every
loopback request went to a local stub.
