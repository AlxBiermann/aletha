## Summary

Review a proposed lint upgrade without raising the baseline. The new `aletha ratchet plan-upgrade` command compares scratch snapshots from the old and new pinned tools and prints the exact configuration edits and new findings for an owner to inspect. It does not run the tools, change files or grant an admission.

## Changes

- Require a clean, committed candidate with only edits to existing protected linter configs, manifests or pins. The base must already protect `.aletha/ratchet-upgrade.json` and contain no previous proposal.
- Check the old run against every count and measurement on the base, combine the new phases without rule collisions, and retain cleared rules in the derived baseline.
- Require a real count increase for a known rule. When a measured count grows, keep every old value and identify only the extra measurements.
- Print one bounded JSON proposal on stdout and list additions on stderr. A refusal prints no proposal.

## After merge

none

## Risks and deviations

Snapshots cannot prove that a tool with no findings actually ran. Before approving a proposal, reproduce all pinned invocations and inspect the whole config and pin diff, including manifest scripts. This change adds no gate authorization or baseline writer.

## Untested until merge

none
