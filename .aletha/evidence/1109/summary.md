## Summary

The ticket asked for the read-only step of the evidence audit (#232) between the pure question builder of #1108 and a later send (#1110): collect a ticket's committed proof runs as audit questions, but only when the repository opts in on its base, only from one commit, and only after a complete secret scan. `@aletha/cli` now exports `prepareEvidenceAudit`. No command calls it yet, so nothing changes for a user of the repo: no request is sent, no proof runs, and evidence, gate and review verdicts stay as they are.

## Changes

- `prepareEvidenceAudit({ cwd, env, issue?, authorizeHosted?, extraScan? })` returns one question per committed run with `issue`, `commit`, proof ids, a sha256 `digest` over the exact record and transcript bytes and the `destination` beside them (none of it inside a request), or `{ skipped }` with a fixed reason that never quotes an input or an error.
- Only the policy committed at `refs/remotes/origin/main` counts: it must parse, protect `.aletha/policy.json` and name a `decisionModel`. A branch that adds or swaps a provider changes nothing. A proof run, the gate, CI and the local tracker skip. A hosted provider also needs `authorizeHosted: true` for the call; the loopback provider does not.
- The issue is the caller's positive decimal number or comes from the base policy's branch prefix. `HEAD` is resolved once, and every input is read as git objects of that commit. Work-tree files, staged changes, symlinks and later commits never count. Git runs without global or system config, inherited `GIT_*` variables, replace refs or any transport, so a partial clone's missing object is never fetched. A tag named like the base ref and a bare repository committed inside the work tree are never used.
- A missing, oversize, symlinked, binary or invalid UTF-8 input, a missing blob, a stray entry or a bundle that `parseEvidenceBundle` refuses skips the whole result. So does a stored pattern that is too long, does not compile, holds a backreference or runs longer than 100 ms.
- Before anything is returned, the raw bytes, the decoded claims and commands, the control-stripped transcripts and every outgoing request are scanned with Stage 0's secret families. One finding or a failed scan suppresses the whole result. `audit-scan.test.ts` checks that the copied scanner finds what Stage 0's `findSecretsInBytes` finds on examples of every Stage 0 family, so a family added there fails that test until it is copied.
- `docs/architecture/evidence.md` ("Evidence audit inputs") describes the trust boundary and the scan limits; the evidence feature map lists the new entry point.

## After merge

none

## Risks and deviations

- The scan finds only the known token shapes of `gate:secrets`. A clean scan is no permission to disclose a transcript, and the docs say so.
- The time limit of a pattern search depends on the machine, so on a slow machine a borderline pattern can be refused where a fast one evaluates it. A refusal only skips the audit.
- A pattern search that fails with an error other than its time limit makes the call throw instead of skipping. Nothing is returned then and no input is quoted. Catastrophic patterns over a 1 MiB text tried during review all hit the time limit; none raised another error.
- The gate's environment name `ALETHA_GATE_JUDGE` is written again in `audit-source.ts` instead of reusing the constant in `packages/cli/src/evidence/repo.ts`, which is outside this ticket's Scope.

## Untested until merge

none
