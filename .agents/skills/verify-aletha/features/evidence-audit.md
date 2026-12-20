---
covers:
  - "packages/cli/src/evidence/audit.ts"
  - "packages/cli/src/evidence/audit.test.ts"
  - "fixtures/evidence/audit-replies.json"
last_verified: 2026-12-20
status: verified
---

# evidence audit

## Sub-features

- `aletha evidence audit [<issue>] [--allow-hosted-transcripts]` asks the policy's decision
  model, once per committed proof run of a ticket, whether the run's transcript demonstrates its
  claim. Advice only: it exits 0 for every outcome, writes no file but the staged usage below,
  and changes no record, transcript, review record, check, merge decision, level or protection.
  No other command, hook,
  gate row, `ship` or workflow asks it; `run`, `rerun`, `check`, `summary` and help never reach
  the provider, whatever the policy says.
- Inputs: exactly what `prepareEvidenceAudit` (#1109, map `evidence.md`) released from the commit
  `HEAD` named when the call began, scanned before release; the issue is the argument (a positive
  decimal) or the one of the ticket branch under the base policy's `branchPrefix`. Nothing is
  read again before the requests leave, and no stored command runs.
- Opt-in and consent: only the `decisionModel` of the policy committed at `origin/main` counts, a
  branch that swaps it changes nothing. A hosted provider (`typesafe`) receives the transcripts
  only with `--allow-hosted-transcripts` on this call; nothing else (configuration, a key, the
  record, `CI`) implies it. A loopback `local` provider needs no flag and gets no
  `Authorization` header. Proof runs, the gate, CI and the local tracker skip.
- Requests: one `POST /v1/systemone` per proof, in numeric id order (P2 before P10), through #228's
  `decide` as #1133's bound `invocation`, which program.ts injects: `model` (the configured name),
  `state`
  (`{"claim","command","transcript"}` as JSON text; the excerpt of #1108) and the one Noul
  question `demonstrated` with fixed instructions. The proof id, pattern, hashes and paths stay
  out; each answer is read back to the proof its request was about.
- Output: one stdout line per proof, `<P-id> supported|unsure|not shown p=<p>` (classified on the
  full probability, above 0.7 and below 0.3; shown to two places) or
  `<P-id> skipped: <reason>` (`timeout`, `HTTP <status>`, `invalid JSON`, `invalid response`, or
  #1108's `claim does not fit` and its siblings). When nothing is asked, exactly one line
  `skipped: <reason>`: `not configured`, `no access`, `hosted provider not authorized`,
  `no issue`, `no committed evidence`, `secret-shaped text`, `local task storage`,
  `inside the gate`, `inside a proof run`, `in CI` and the other fixed reasons of #1109. No skip
  quotes a reply, an error, the state or a key.
- Diagnostics: per score, stderr has `decision: <P-id> demonstrated = yes|unsure|no (model: <id>)`
  with the model that answered, not the configured alias; a model ID that is not a plain ID or
  repeats the request shows as `[redacted]`. One more fixed line,
  `evidence audit: usage not staged`, when a dispatch could not be staged; stdout and exit stay.
- Usage (#1139, `docs/architecture/usage.md`, "Explicit CLI callers"): the invocation is created
  once the snapshot is prepared, with the prepared issue as its explicit `ticket`; a skip before
  that (consent, scan, gate, proof run, CI, …) creates none. Each request that left, answered,
  abstained, unsure or failed, is staged once under `.aletha/.cache/usage/pending/` with a fresh
  call ID: `measured` with the answering model and both counts, or `unknown`. Only when that
  ticket's branch is checked out; another ticket's branch, an ordinary branch or a detached HEAD
  gets the same advice and stages nothing. `aletha usage record` alone imports it into the
  ticket's `usage.jsonl`, once.
- Application result: `auditEvidence(input, advise)` of `@aletha/cli` returns the issue, the
  commit, the digest of the record and transcripts, the results in numeric order with unrounded
  probabilities, and `calls`, one per answered call (an `unsure` included) with the answering
  model and its input tokens. It stages nothing: only the command's invocation accounts.

## How to get to it (user POV)

In a repository whose committed base policy names a `decisionModel`, on a ticket branch whose
proofs are committed:

    aletha evidence audit
    aletha evidence audit 7 --allow-hosted-transcripts

prints for example `P1 supported p=0.94`, `P2 unsure p=0.55`, `P3 not shown p=0.12`. Without a
decision model it prints `skipped: not configured`; this repository is opted out. During
development the command is `node packages/cli/src/bin.ts evidence audit`. Consent, invocation,
output and limits: `docs/architecture/evidence.md`, "Evidence audit".

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs evidence-audit`. It starts a `node:http`
System One stub on `127.0.0.1` on a port the OS picks, closed at the end, and runs the real CLI
asynchronously in fresh repositories (`initScratchGit`) under homes of their own, with an
environment built from scratch: `PATH`, `HOME`, `ALETHA_HOME` under it, `GIT_CONFIG_NOSYSTEM`, an
empty `GIT_ALLOW_PROTOCOL`, `NO_COLOR` and a git identity; no `CI`, proof-run or gate marker of
the proof that runs the drive. The base commit on `main` holds
`fixtures/decide/doctor-policy.json` with or without a `decisionModel` and is `origin/main`; the
branch `feature/7-audit` commits the four runs of `fixtures/evidence/audit-replies.json` in the
order P2, P4, P1, P3. The stub answers a request with the fixture's reply of the run whose claim
the state holds: 0.94, 0.55 and 0.12 from `kev-1.0` for P1 to P3, an answer under a wrong name for
P4. Each case asserts stdout, stderr and exit 0 exactly, that no file under the home, git's
included, changed but the staged calls (the base commit ignores `.aletha/.cache/`), the number of
calls staged, and that `aletha evidence check` says the same before and after:

- off, the base policy without a model: `skipped: not configured`, no request;
- a hosted provider without the flag: `skipped: hosted provider not authorized`, no request;
- inferred issue on the ticket branch: the three scores and `P4 skipped: invalid response`, the
  three `decision:` lines naming `kev-1.0`, and exactly four keyless `POST /v1/systemone` in the
  order P1 to P4, each body exactly that run's model, claim, command, transcript and question;
  four staged calls with exactly #1124's fields, ticket 7, `kev-1.0`, the reply's input counts
  and distinct IDs, holding no claim, command, transcript line, question name, configured model
  or stub URL; then `usage record --allow-none` twice: four calls in `.aletha/evidence/7/usage.jsonl`
  once, nothing left staged, no request;
- off a ticket branch (`notes`) without an issue: `skipped: no issue`, no request;
- the explicit issue `7` on that branch and on ticket branch `feature/8-other`: the same lines and
  the same four requests, nothing staged;
- `CI`, `ALETHA_EVIDENCE_RUN` and `ALETHA_GATE_ROOT` set as a parent would pass them:
  `skipped: in CI`, `inside a proof run`, `inside the gate`, no request.

`packages/cli/src/evidence/audit.test.ts` covers the rest in this process with an injected
transport and the real bound invocation: per dispatch one staged call, an HTTP 500 as `unknown`,
imported once by two `usage record` runs; a refused staging (one fixed stderr line, no resend);
ticket 8's branch, a detached HEAD and a later switch back never charging; each missing access,
consent, model and issue, uncommitted evidence, an unsafe last
transcript, local task mode and every inherited context with zero dispatches; a consented hosted
request equal to the approved preparation; a branch that swaps the model; timeouts, HTTP errors,
malformed replies and wrong answer names; boundary probabilities; and that help, registration,
`summary` and `check` never ask, and that no answer changes what `check` says or the bundle's
bytes.

## Gotchas

- The stub and the CLI are two processes: the driver starts the CLI with an async `spawn`, since
  a blocking `spawnSync` would keep the stub from answering until `decide`'s 10 s deadline.
- A short transcript is sent whole as its lines: the newline that ends the last one is not in the
  state, so the expected body drops it.
- The driver copies #1108's fixed instructions to assert the body exactly; a change to them in
  `packages/core/src/evidence-audit.ts` fails this drive until the copy follows.
- The proof that runs this drive is itself a proof run with `CI=1`: the CLI only asks because the
  driver gives it an environment of its own, and the inherited markers are driven as their own
  cases.
- `evidence/index.ts` gets the bound invocation as an argument from program.ts, typed in
  `audit.ts`, and imports nothing of `decide`: the gate imports that module, and
  `gate:boundaries` keeps decision code out of its reach.
- A staged call lands in the work tree's `.aletha/.cache/`; a scratch repository without that
  ignore line shows it in `git status`.
