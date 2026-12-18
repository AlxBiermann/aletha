## Summary

Both planned decision-model providers need the same way to validate text questions and match replies. `@aletha/core` now returns a complete, validated batch or no advice at all. It makes no requests, enables no provider and changes no gate or merge decision.

## Changes

- `decisionRequestSchema` validates text state, model and named Noul, Choice and Score questions. It rejects assets, unsupported question types and unexpected fields.
- `parseDecisionResponse` matches answers by exact name and type regardless of order, including names such as `__proto__`. Any missing, extra or malformed answer returns `undefined` for the whole batch.
- Choices must be offered and probability keys must match every option or score level. Scores may be fractional and must fit the original zero-based legend.
- A valid result keeps the answering model ID and reports the billable input count as `inputTokens`.

## After merge

none

## Risks and deviations

none

## Untested until merge

none
