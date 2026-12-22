/** What `renderPullRequestTemplate` needs to know of the repository. */
export interface PullRequestTemplateInput {
  /** The Aletha CLI's command line in the repository, for example `pnpm exec aletha`. */
  readonly cli: string;
}

/**
 * The text of `.github/pull_request_template.md` (PRD "Gates": a template that demands the
 * evidence). The guidance is in HTML comments, so what is left of it does not show in the pull
 * request. It has no checkbox: nothing would enforce one, and each section says what enforces it and
 * when, or that nothing does. Pure: the same input gives the same bytes.
 */
export function renderPullRequestTemplate({ cli }: PullRequestTemplateInput): string {
  const line = cli.trim();
  return `## Goal

<!-- What changes for a user of this repository, and the ticket it belongs to. -->

## Proof

<!--
Paste the output of \`${line} evidence summary\` here: one line per proof criterion, with the
command that proved it. Capture a missing one first:

    ${line} evidence run <P-id> "<claim>" -- <command>

Enforced on a ticket branch once the workflow of \`${line} gate workflow\` runs here: the check
aletha/evidence fails while the bundle is missing or a proof is older than the code, and the job
aletha/proofs runs each proof again. Without that workflow nothing reads this section.
-->

## Protected paths

<!--
The changed files that protectedPaths of .aletha/policy.json names, and why each had to change, or
"none". This lists them:

    git diff --name-only origin/main... | ${line} gate protected-paths --files-from /dev/stdin

No check of Aletha reads this section: a code owner's review decides.
-->

## Look here first

<!--
Where a reviewer should start: the riskiest part of the diff, what no proof covers, and what you
left out. No check reads this section.
-->
`;
}
