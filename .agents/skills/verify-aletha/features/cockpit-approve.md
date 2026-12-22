---
covers:
  - "packages/cli/src/cockpit/approve*"
  - "packages/cli/src/cockpit/fetch-pull.ts"
  - "packages/cli/src/cockpit/serve-actions.ts"
  - "packages/core/src/cockpit-approval*"
  - "packages/core/src/cockpit-forms.ts"
  - "packages/core/src/cockpit-review.ts"
  - "fixtures/cockpit/live.ts"
last_verified: 2026-12-22
status: verified
---

# cockpit approve

## Sub-features

- The evidence view in `aletha cockpit serve` offers `Approve` and `Request changes` while the queue's
  rule finds nothing missing. Each opens a dialog that says what will be sent.
- Before sending, the server reads the token's account, the pull request, its checks, reviews, paths and
  evidence, and the default branch's policy from GitHub again and asks the same rule.
- The approval is one GitHub review of exactly the head that was shown. It starts with
  `<!-- aletha:evidence-review -->` and names the criteria and the digest of the evidence.
- A request for changes needs one sentence and shows the `aletha correct add` line for it.
- Refused, with the reason and a link to GitHub: a moved head or base, a clone whose base branch is older
  than GitHub's, missing or broken evidence, a red
  check, a protected path, the reviewer's own pull request, a closed or draft one, an App's token, a rate
  limit. When GitHub gives no clear answer to the last call, the page says that
  nobody knows whether the review is there.
- It never merges.

## How to get to it (user POV)

`aletha cockpit serve`, open a pull request of the queue, press `Approve` and confirm it in the dialog.

## Driving it with the CLI harness

`node .agents/skills/verify-aletha/scripts/drive.mjs cockpit-approve` does it in Chromium against a GitHub
stub that keeps what it is sent. It asserts that a head that moved is refused, that one approval with the
marker names the head that was shown, that the queue leaves the pull request out then, that a request for
changes carries its sentence, and that no diff was opened, nothing merged and the token is on no page.
Screenshots: `.aletha/.cache/drive/cockpit/approve-<step>.png`.

## Gotchas

- The clone has to hold the head: the proofs are read from git. The page names the `git fetch`.
- A pull request that changes the policy is judged by the policy of the default branch.
- An approval in the cockpit is a real one. Try it against the stub, never on a pull request.
