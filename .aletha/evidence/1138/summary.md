## Summary

Count each request from `aletha correct suggest` once for the checked-out work ticket. Both class orders and their companion questions share a single request, so even a disagreement or veto counts once. The command leaves the queue and evidence unchanged, and you still choose the class.

## Changes

- Stage the answering model and reported input and output tokens privately for `aletha usage record`. Two identical requests keep distinct IDs; importing twice does not double the count.
- Count a request without reliable usage as unknown, not zero. Nothing is staged before a request or off a ticket branch.
- Keep the same advice, decision trace and exit status if staging fails. Only `correct suggest: usage not staged` is added on stderr.
- Explain private staging in the command help and correction guide.

## After merge

none

## Risks and deviations

- Expanded the ticket scope to `packages/cli/src/correct/index.ts` and `docs/architecture/correction-loop.md` to correct the old promise that nothing is written. The shared command registration also required the `correct-fetch.md` and `correct-propose.md` maps. Both drives passed unchanged.
- A call is not in committed history until its usage is imported and committed. The queue selected by `--file` never determines which ticket gets the call.

## Untested until merge

none
