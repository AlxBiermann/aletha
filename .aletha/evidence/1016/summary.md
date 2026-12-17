## Summary

Remove three catch exceptions from the baseline without changing how GitHub commands handle bad input. The client and gate publisher now distinguish malformed input from unexpected failures. Their messages and exit codes for malformed input stay the same.

## Changes

- Keep the full encoded path and query in a diagnostic when a percent escape is malformed.
- Report a non-JSON success without quoting the body and keep the HTTP status text for a non-JSON error.
- Refuse a results file that is not JSON before publishing any check, without printing its contents.
- Let unexpected decoding and parsing failures surface instead of reporting them as bad input.

## After merge

none

## Risks and deviations

The ratchet update removed exactly two exceptions from the GitHub client and one from gate publication. Since #937, `task pr` also uses the client. I added its missing feature map to the ticket scope and ran `node .agents/skills/verify-aletha/scripts/drive.mjs task-pr` alongside the two listed drives. All three maps already had the date of the new drives.

## Untested until merge

none
