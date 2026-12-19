## Summary

Use the new tracked-repository guide when a pinned linter change raises a rule the baseline already knows. It shows owners how to enable review first, approve the proposal alone, then apply exactly the reviewed change in a second green PR. This PR changes no generated gate, default setting, threshold or allowance.

## Changes

- Link the ordinary new-rule instructions to the owner controls, fresh snapshot commands, cancellation and re-planning steps in `docs/architecture/ratchet.md`.
- Exercise the real CLI and ESLint in temporary Git checkouts: the original judge rejects a local increase, while the approved threshold records exactly `[5, 4]`.
- Record Ruff 0.17.6 with both exclusions on the same tracked tree and Ruff 0.5.7 and 0.6.0 on the same module and notebook. The tests replay the reports offline.
- Check the static and exec rows separately against the shared baseline, including wrong, failed and missing reports, a branch changing its own gate or approval, extra source, padding, reuse and later growth.

## After merge

none

## Risks and deviations

- The consumer tests run the CLI, ESLint and Aletha rules live. Ruff and Clippy use real SARIF recordings, not live installs in CI. The older Ruff logs omit unused rule descriptions, not findings. Recording commands are in `fixtures/sarif/ruff/upgrade/README.md`.
- Host enforcement and tool coverage require independent owner checks. The generated PR workflow runs static only; consumers with exec inputs need a separate required, unprivileged exec job before opting in.

## Untested until merge

none
