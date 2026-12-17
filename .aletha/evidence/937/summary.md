## Summary

Run `aletha task pr` to share a verified local branch as a draft pull request on GitHub. If the branch already has an open pull request, the command replaces its description and keeps its title. Local work stays offline until you choose to publish.

## Changes

- Checks the Done task, checked-out branch, clean tree, proof results, current change, destinations and token before pushing. Run `aletha task done` again after changing the branch or evidence, or for tasks verified before this release.
- Pushes without forcing. For a local base, pass `--remote origin`. Use `--repo owner/name` when neither the policy nor the remote URL names the GitHub repository.
- Includes the goal, criteria and changes, proof table, transcripts and actual local verification date. Long descriptions omit transcripts from the end and name the omissions.
- Saves the URL for `aletha task show`. GitHub writes are never retried automatically.

## After merge

none

## Risks and deviations

- Proof output is published without redaction. Keep secrets out of it. A GitHub API failure can leave the branch pushed; run `aletha task pr` again to look up the open pull request.
- Added `packages/core/src/task.ts` to the ticket scope to validate the saved URL and reuse its task section reader. `packages/core/src/task-pr.ts` validates the verification metadata. Existing records remain readable. Older edited criteria may no longer have the initial hash; the description says when it was not recorded.

## Untested until merge

- Live GitHub permissions, authentication and repository push rules. The exercise used local bare Git repositories, a stub fetch and a loopback API only.
