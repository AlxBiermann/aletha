## Summary

Let a caller of the shared decision client hear of each request that was really sent, once, for token accounting. `decide` keeps its parameters, its result and its wire; `decider(observer)` returns the same function with an observer attached. Nothing passes an observer yet, so no command stages or records a call.

## Changes

- One observation per POST handed to the transport, never for a skip before one (not configured, invalid policy, no access, invalid request). A batch is one dispatch; a second call with the same bytes and each retry after a 429 or 529 are dispatches of their own.
- An observation holds a random call ID and the time, both set at dispatch, the provider from the checked policy, and either the answering model with both reported token counts or an explicit unknown. It is a #1124 call without the ticket, which the recording caller adds.
- A reply that follows the wire contract is measured even when its answers do not match the request or the caller reads them as an abstention; the advice is still skipped as before. `parseDecisionUsage` in core does that projection.
- Unknown, never zero and never the configured model: a failed or rejected request, an HTTP error, a body that is no JSON, a missing or invalid count, the deadline, and a model that is no #1124 model ID or repeats what the caller sent (its key, state, question names, wording or option names), whole or with any 7 letters and digits in a row, whatever the case and the separators.
- A dispatch is settled once: a reply after the deadline changes nothing. An observer that throws or rejects cannot change advice, retries, backoff or the deadline, and nothing is printed.
- `docs/architecture/usage.md` gets the contract as one added bullet; the doctor map says the doctor never prints the reported counts, and was driven again.

## After merge

none

## Risks and deviations

- The observer is not a fifth parameter of `decide`: the ratchet allows four. `decide` is now `decider()`, a constant instead of a function declaration, with the same call signature; the doctor, `correct suggest` and the package entry use it unchanged.
- A real model ID, or 7 letters and digits in a row of one, that the sent text happens to hold reads as unknown, for example a local model called `local` and a state with `localhost` in it, or `llama-3-instruct` and a question that says `instructions`.
- Fewer than 7 shared letters and digits are not a copy, since question and option names such as `1` or `a` would otherwise turn every measurement unknown. A model that wraps a private name that short in other characters (`kev-acme-1` for a customer `acme`) stays measured and would reach the observer.
- Only letters and digits are compared, in lower case. A peer that abbreviates, reorders, transliterates or encodes private text into a well-shaped model ID is not detected.
- The review found three times that a copy of the key, state or question text stayed measured: with a prefix or suffix (`kev-key-marker`), with letters attached without a separator (`kev-syntheticq`, a key with one end character changed), and as a slug of short words (`acme-corp-q3-plan` for `acme corp q3 plan`). The rule above covers all three; P4 gained those cases, the 6 and 7 character boundary and a short model equal to a sent name, under its unchanged command.
- The model rule is #1124's, asked through `advisoryUsageLine` with a placeholder ticket number, because core exports no model check of its own and `advisory-usage.ts` is outside this ticket's Scope.
- `packages/core/src/index.ts` is in Scope but unchanged: it already re-exports everything in `decision.ts`.
- No baseline count changed.
- The merge of `main` (#1126, #1105) conflicted in `docs/architecture/usage.md`: `main`'s text is kept whole, and this ticket's bullet follows its `Rollout` line. A sixth review round covered the merge.
- No real provider was called, as the ticket asks: every test uses inline replies and an injected transport, and the doctor drive a loopback stub.

## Untested until merge

none
