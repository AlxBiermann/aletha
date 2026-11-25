## Summary

The ticket asked the product CLI to give proof commands the same App configuration as Stage 0. A proof captured with `trellis evidence run` or `rerun` now always sees `TRELLIS_APP_CONFIG=/dev/null/trellis-agent-app.json`, whatever the shell that started it sets. So a proof can no longer mint a GitHub App installation token through `tools/identity/app-token.mjs`, not even from the default config under `HOME`. Everything else in the proof environment stays as it was.

## Changes

- `proofEnv` in `packages/cli/src/evidence/proof.ts` sets `TRELLIS_APP_CONFIG` to the same path below `/dev/null` as `tools/evidence.mjs`, used by `run` and `rerun` alike.
- A table test over variable names (exact token names, prefixed and suffixed names, other case, the fixed colour and CI values) checks every row against Stage 0's `proofEnv` too, so for the names in the table the two cannot drift apart unnoticed.
- The `evidence` feature map lists the proof environment variable by variable.

## After merge

none

## Risks and deviations

- Before `start` I tightened P1 (the table over names) and P2 (the parent sets all four token variables and the App config, the proof prints its whole environment through `run` and then `rerun`, and the proof counts the matching lines).
- The bundled CLI in `tools/vendor/trellis.mjs` is not re-promoted here; #401 carries it.
- Both proof environments still let some credential routes through that the agent-session launcher closes (other `GH_*TOKEN` names, `GIT_CONFIG_PARAMETERS`, `SSH_AUTH_SOCK`, the owner's `gh` login under `HOME`); filed as #414 for both sides.

## Untested until merge

- P1 and P2 on the Linux runner (`gate-exec`): run here on macOS with a scrubbed environment only.
