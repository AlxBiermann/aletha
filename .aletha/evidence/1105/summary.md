## Summary

Run `aletha correct suggest --note "<one sentence>"` to get advice on which existing class of the correction queue a new mistake belongs to. The ticket asked for this one explicit action on top of the paired questions of #1104 and the `decide` entry of #1078. The command asks the optional decision model only when someone runs it and only when the policy names a `decisionModel`; it prints one line, writes nothing, and `aletha correct add` still takes the `--class` you choose. Nothing in this repository enables a model, and no other `correct` command, hook, skill or gate asks one for class advice.

## Changes

- Print exactly one line on stdout and exit 0: `<class> p=<p>` when the model picks the same queued class in both orders, `no class fits` when it answers without agreement, or `skipped: <reason>` when there is no usable answer (`not configured`, `no access`, `timeout`, `HTTP 503`, `invalid JSON`, `invalid response`).
- Find the policy as `aletha decide doctor` does: the work tree's `.aletha/policy.json` before the local folder's, from any subdirectory. Without a policy or a `decisionModel` the command skips before it reads the queue. `--file` selects a queue, never a policy.
- Exit 1 before anything is sent for a missing, blank or unquoted `--note`, an unusable policy and an unreadable or invalid queue. The queue refusal names `aletha correct check` instead of quoting the parser, whose message repeats the broken line; the refusal of an unquoted note counts the extra words instead of printing them (a word that looks like an option is read by commander first: an unknown one such as `--force` is refused and named, and `-h`, `--file` or `--note` is taken as that option).
- Send one request for both orders: the note and the shortlisted class names with their notes, nothing else. The help and `docs/architecture/correction-loop.md` ("Class advice") say what a hosted provider receives and that a local provider keeps it on loopback.
- Under a printed class, write four `decision:` lines to stderr with the model that answered. The model name shows as `[redacted]` unless it is a plain model ID that repeats nothing the command sent. The note, queue notes, raw errors and endpoints are never printed.
- Return the answering model and the input token count once per answered request, also for `no class fits`, for the shared accounting of #1102. Nothing is recorded yet.
- Say in the help of `aletha correct fetch` and in the `correct` and `correct-fetch` feature maps that `fetch` is the only `correct` command that calls GitHub, no longer the only one that goes online.
- Add the `correct-suggest` feature map, driver and synthetic fixtures, and drive `correct`, `correct-fetch` and `correct-propose` again.

## After merge

none

## Risks and deviations

- `no class fits` prints no `decision:` line. The ticket asks for records of decisions acted on and forbids rejected recommendations; in an abstention every class the model named is rejected, so only the usage carries the answering model.
- The answering model is returned to the caller as the provider sent it. Whoever records it for #1102 must validate it first; this command only decides whether to print it.
- `p` is printed as the number the model reported (`0.7`, `0.8333333333333334`), not rounded.
- `docs/site/corrections.html` still calls `aletha correct fetch` "the only correct command that goes online" and does not list `correct suggest`. The public website is a protected path outside this ticket's Scope; #1160 is filed for it.
- The `correct-suggest` feature map covers the command, the pure selection and agreement, and the fixtures, as the ticket lists them, not `packages/cli/src/decide/**`. A change to the shared client does not mark this map as drifted; `suggest.test.ts` pins the lines the drive checks.
- The promoted bundle `tools/vendor/aletha.mjs` is not refreshed here, so the repository's own `aletha` has no `correct suggest` until the next `pnpm promote`.

## Untested until merge

No live provider and no real key were used. The tests and the drive use a loopback stub on a port the OS picks; the hosted path is tested only with the key absent and every `fetch` trapped.
