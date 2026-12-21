---
covers:
  - "packages/cli/src/decide/**"
  - "packages/core/src/decision.ts"
last_verified: 2026-12-21
status: verified
---

# Check access to the optional decision model

## Sub-features

- The work tree's `.aletha/policy.json` wins over the repository's local folder, even when the
  file is invalid. With no policy or no `decisionModel`, the command prints
  `decision model: not configured`, makes no request and exits 0.
- Only `decide doctor` asks the configured provider one fixed yes/no question. The probe sends
  no repository content. Help, policy validation and gates never ask the model.
- A matched answer prints the configured provider and model, then one decision line with the
  question, value and answering model. A failed diagnostic exits 1 with a reason and a next step.
- `decisionAccess(policy, env)` (#1135) is the entry's non-sending check: `decide`'s own steps up
  to the provider's target, returning the provider or the reason it would skip
  (`not configured`, `invalid policy`, `no access`), never a client, URL, header or credential,
  without a request or an accounting event; a `local` model reads no hosted key. The doctor does
  not use it and still probes; the private review-context capture of `correct fetch` does.
- The output is exactly those lines. The token counts a reply reports, which #1127 lets a caller
  of the decision client observe, are never printed by the doctor.
- The doctor is the first command on the bound invocation (#1133, `invocation` in
  `decide/index.ts`): on a ticket branch (`branchPrefix` + `<N>-…`) the probe's POST is staged
  for ticket N, measured with the answering model and both counts, or unknown after an HTTP error;
  `aletha usage record` alone imports it into the ticket's usage file. Off, no access and any
  other skip before a POST stage nothing; off a ticket branch (or on a detached HEAD) nothing is
  written. A probe that could not be staged keeps its exit code and lines and adds one stderr line,
  `decision model: usage not staged`; nothing is sent again.

## How to get to it (user POV)

Run `aletha decide doctor` anywhere inside a Git work tree. For a hosted model, set
`TYPESAFE_API_KEY` in your environment. A local model needs no key and must serve System One
on loopback. The command does not write policy, evidence or a usage file and does not affect a
gate verdict; on a ticket branch run `aletha usage record` (as `ship` does) to record the probe.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs decide-doctor`. In fresh Git repositories
with isolated homes, each committed on `main` and then on ticket branch `feature/7-doctor-probe`,
the driver starts from `fixtures/decide/doctor-policy.json`, checks the off line and exit 0, then
a hosted model without a key (exit 1, no access), then supplies a loopback server on an
OS-assigned port. It compares each POST with `doctor-request.json`, checks the path and absence of
authorization, and serves `doctor-reply.json` for success (exit 0) or an HTTP 503 for refusal
(exit 1 with a fix). Two more answered runs change the setting: one on the ordinary branch
`topic`, one with `.aletha/.cache/usage/pending` made a file, which adds only the stderr line
`decision model: usage not staged` to the same exit and lines. After each run it counts the
staged calls, then runs `aletha usage record --allow-none` on the ticket branch and checks ticket
7's `.aletha/evidence/7/usage.jsonl`: absent after off, no access, the ordinary branch and the
refused staging (nothing staged, and no request for the first two), one measured call
(`kev-1.0`, 9 in, 2 out) after the answer, one unknown call after the 503, and no request from
any import.

## Gotchas

`no` and `unsure` both prove access. The name in the decision line can differ from a configured
alias. A redirect is a refusal, not permission to try a different endpoint. `decide/contract.test.ts`
(`-t "access boundary"`) holds `decisionAccess` to `decide`'s verdict on the same policies and
keys; #1135 factored both through one resolution and the `decide-doctor` drive ran again
unchanged.

`invocation(context, privateTexts)` (#1196) lets a caller name private text beyond one request:
a model ID that repeats it is recorded as unknown. A model ID is no copy where the policy's own
model name holds the same letters, so a model named `…-instruct` is measured although a question
says "instructions". `doctor` names no private text; the `decide-doctor` drive ran again
unchanged.
