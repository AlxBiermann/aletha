## Summary

One developer can now follow the README from `aletha init --local` to a verified branch without GitHub. Run `node .agents/skills/verify-aletha/scripts/drive.mjs local-mode` to see the same journey in a temporary copy of the Vite React app. The drive checks the real local gate and leaves the repository clean except for the new task branch.

## Changes

- The quick start explains the setup steps, where to find local files, when to ask a second agent for review and what the local checks cannot guarantee. The example launcher uses `ALETHA_CHECKOUT` for source code so `ALETHA_HOME` stays available for local data.
- The drive files a requirement, starts its only slice and runs the Stop command from Claude Code's written user settings. Missing evidence and review block the stop. A blocked task lets the session end without another gate round.
- After resuming, the drive checks that `aletha task done` refuses a missing proof and then a missing review. With two proofs and a current review, the stop goes green and both tasks finish. Only the task branch is added. No remote or Git configuration change is needed.

## After merge

none

## Risks and deviations

- The ticket's command list omits the linter setup required since #940 and the app skill required by the feature map check. For offline replay the drive links this checkout's ESLint and plugin into the local folder, runs the printed baseline command and copies the Vite app's existing verification skill. It does not change the generated gate or this repository's baseline.
- Since #938 the first stop also reports missing review. A second agent reviewed the fixture task and committed diff. Replays use that verdict only if `aletha review hash` matches the reviewed change. A different change needs a new review.

## Untested until merge

- The drive supplies Claude Code's stop input itself. It does not start a live harness, install from npm or launch a browser. The optional GitHub draft pull request has its own `task-pr` drive and is not part of this offline journey.
