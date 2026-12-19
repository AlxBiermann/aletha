## Summary

Run `aletha decide doctor` to check access to the optional decision model without sending repository content. The command asks one fixed question only when a policy selects a provider. Nothing in this repository enables a model, and help, policy checks and gates stay offline.

## Changes

- Use the work tree's policy before the local folder's, even from a subdirectory. A missing policy or omitted `decisionModel` prints `decision model: not configured` and exits 0; an invalid policy fails instead of falling back.
- Print the configured provider and model, then show the answer and the model that actually answered. `yes`, `no` and `unsure` all prove access and exit 0.
- Return 1 on missing access or a failed probe, with a reason and a next step. For hosted access the command names `TYPESAFE_API_KEY`, not its value.
- Drive the real CLI against a temporary loopback server and check the exact keyless request, the answering model and the refusal on HTTP 503.

## After merge

none

## Risks and deviations

An explicit probe of a configured hosted provider can incur a charge. This change does not refresh the bundled CLI or add a provider to this repository's policy.

## Untested until merge

No live provider or real credentials were used. Tests intercept hosted access with the key absent and use synthetic replies or a loopback server for local probes.
