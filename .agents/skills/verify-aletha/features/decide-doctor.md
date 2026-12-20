---
covers:
  - "packages/cli/src/decide/**"
  - "packages/core/src/decision.ts"
last_verified: 2026-12-20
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

## How to get to it (user POV)

Run `aletha decide doctor` anywhere inside a Git work tree. For a hosted model, set
`TYPESAFE_API_KEY` in your environment. A local model needs no key and must serve System One
on loopback. The command does not write policy or affect a gate verdict.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs decide-doctor`. In fresh Git repositories
with isolated homes, the driver starts from `fixtures/decide/doctor-policy.json`, checks the off
line and exit 0, then supplies a loopback server on an OS-assigned port. It compares each POST
with `doctor-request.json`, checks the path and absence of authorization, and serves
`doctor-reply.json` for success (exit 0) or an HTTP 503 for refusal (exit 1 with a fix).

## Gotchas

`no` and `unsure` both prove access. The name in the decision line can differ from a configured
alias. A redirect is a refusal, not permission to try a different endpoint. `decide/contract.test.ts`
(`-t "access boundary"`) holds `decisionAccess` to `decide`'s verdict on the same policies and
keys; #1135 factored both through one resolution and the `decide-doctor` drive ran again
unchanged.
