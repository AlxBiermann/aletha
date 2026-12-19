## Summary

Suggest a correction class only when it wins in both presentation orders, so a preference for the first option cannot decide the result. This adds the request builder and reply reader to `@aletha/core` for the future `correct suggest` command. It makes no model calls and changes no command, queue, proposal or gate.

## Changes

- Reject a blank new note and build no request when the queue has no eligible classes.
- Ask about the same shortlist in opposite orders, even for one class. Each order has its own check that any class fits. Numeric names keep their order on the wire.
- Include only the new note and the selected names and example notes as JSON data, keeping repeated examples without their queue metadata.
- Require both fit answers above 0.7 and both selected probabilities at least 0.7. Return the agreed class and the lower probability, not the model's confidence.
- Distinguish a valid disagreement or veto from a failed or mismatched batch, which stays a skip.

## After merge

none

## Risks and deviations

The reader expects a reply matched to the request by `parseDecisionResponse`. The proofs use synthetic replies and do not measure model accuracy.

## Untested until merge

none
