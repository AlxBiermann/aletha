## Summary

The ticket asked for 11 identity checks to distinguish expected failures from bugs. The launcher
and doctor keep the same refusals and tier decisions for missing files and bad settings. An
unexpected failure of a filesystem probe now stops the check without printing the raw error.

## Changes

- Keep skipping unavailable `gh` candidates and refusing a missing clone. Resolve existing parent
  directories before judging whether a key path is inside the checkout.
- Keep treating an existing netrc file that cannot be read as a possible login for GitHub.
- Let the doctor report no App source for unreadable or invalid settings. Check the selected file
  for readability separately, without reading its contents.
- Keep the HTTP status when an API reply is empty or malformed, without quoting the reply.
- Remove the 11 `aletha/no-swallowed-catch` counts and add a recipe for these checks. The four
  existing suites and their assertions are unchanged.

## After merge

none

## Risks and deviations

No baseline drift in the five targets. Only their counts changed; none had measured values.
The checks used isolated fixtures, not a live App, owner credentials or a running container.

## Untested until merge

none
