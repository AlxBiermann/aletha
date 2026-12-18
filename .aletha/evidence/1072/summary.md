## Summary

Record the decision in #227 that teams may ask a decision model for advice without giving it authority. The German PRD and English architecture principles now describe the limits of that advice. This PR does not add a provider, enable a model or change how commands work.

## Changes

- The first non-goal keeps Aletha model-free by default and allows teams to opt into hosted or local advice.
- The PRD limits hosted key access to the caller's environment without storage, limits shared text to what the use case names, keeps local text on the device and counts calls toward cost per merged PR.
- Principle 1 limits answers to probabilities for yes/no, choice and score questions. Advice cannot change gate verdicts, merges, levels or protected paths. Gates stay offline and deterministic, and the harness skill or a human still decides when advice is unavailable or uncertain.

## After merge

none

## Risks and deviations

none

## Untested until merge

none
