# Refactoring recipes

Read this when a ticket lowers `.aletha/baseline.json`, the counts `gate:ratchet` allows per file
and rule. The thresholds live in `eslint.config.ratchet.js`: `complexity` 10, `max-depth` 3,
`max-params` 4, `max-lines-per-function` 60, `max-lines` 400 (blank lines and comments not
counted). Behaviour stays unchanged: the file's existing test passes without an edit (new cases may
be added, none changed), then `node tools/gate/checks/ratchet.mjs update` lowers the baseline and
the diff of `.aletha/baseline.json` shows the counts that went. Append the recipe you used as one
more section below, with `- **Shown in:** #<ticket>`.

## Extract a module along a seam

- **Smell:** `max-lines` on a file holding two jobs, e.g. `tools/hooks/command-guard.mjs` at 670
  lines: the shell parser and the rules that judge its output, joined only by `parse(cmd)`'s
  return value.
- **Recipe:** find the narrowest interface between the jobs (one function in, plain data out);
  move that job with its constants into `<file>-<job>.mjs` next to it, with a header comment naming
  the file it was split off from; import only the exported entry points back; keep the existing
  test file pointed at the old module, so the test proves the move.

## Turn closures over shared locals into a state object and a handler table

- **Smell:** `complexity` 33 and `max-lines-per-function` 124 in one function: a character loop
  with a long `if … else if` chain and nested closures (`endWord`, `captureParen`, …) that mutate
  the function's `let` variables.
- **Recipe:** move the `let` variables into one state object `s` (`{ cmd, i, word, segment, … }`);
  lift each closure and each branch body to a top-level function taking `s`; replace the chain with
  an ordered array of `[predicate, handler]` pairs, where the loop runs the first handler whose
  predicate matches and the old `else` becomes the fallback. Every function stays under 10 and 60
  lines, and the order of the array keeps the order of the old branches.
- **Shown in:** 4cc3d20a (#551)

## Replace branches by a rule table

- **Smell:** `complexity` 11 from `else if (name === "x" && …)` arms that differ only in data
  (which words, which value flags, which reason), e.g. `resolveProgram` with an arm per package
  runner.
- **Recipe:** put the varying data into a `Map` keyed by the word (`RUNNERS`, `GH_DENIED`) and
  write one pure function that looks the word up and applies the entry (`commandStart`,
  `ghRule`); the caller keeps one arm that calls it. A new case is then a table row, not a branch.
- **Shown in:** abbf471c (#541)

## Parse options through a table of value parsers

- **Smell:** `complexity` 16 in an argument parser: a `for` loop with one `if` arm per flag, each
  with its own validation, inside the function that also reads the positional arguments.
- **Recipe:** move the flag loop into its own function (`parseRunFlags`); hold one parser per flag
  in an object keyed by the flag (`RUN_FLAGS`), each throwing the usage error that names it; the
  loop checks `Object.hasOwn`, calls the parser and collects values in a `Map`. The caller
  destructures the result.
- **Shown in:** 2034a2d5 (#533)

## Split a mode out with an early return

- **Smell:** `complexity` or `max-depth` from a flag tested inside a loop body
  (`if (check) { …; return r; }` within `runs.map`), so every iteration carries both modes.
- **Recipe:** give the mode its own function (`rerunCheck`) and call it before the loop with
  `if (check) return rerunCheck(stored);`; a message both modes print becomes a small shared
  function (`noLongerMatchLine`) so the text stays identical.
- **Shown in:** 2034a2d5 (#533)

## Turn a line loop with carried state into a state table

- **Smell:** `complexity` 15 and `max-depth` 4 in a loop over lines that carries `let` state
  between iterations (an open block, a pending value) and tests it in nested `if … continue` arms,
  next to a value parser with one `else if` arm per first character (`complexity` 21), e.g.
  `workflowProblems` and `parseValue` in `tools/gate/checks/actions-pinned.mjs`.
- **Recipe:** hold the carried variables in one state object (`{ block, scalar }`) that every
  handler takes and returns with its finding (`{ state, problem }`), copied, never mutated; list
  `[predicate, handler]` pairs in the order of the old arms (`LINE_STATES`), the last one always
  true, so the loop body is `find`, call, push, assign. For the parser, key one reader per value
  kind by its first character in a `Map` (`VALUE_KINDS`), each returning `{ token }` or
  `{ error }`, and keep what all token kinds share (text after the token) in one function. Message
  texts move into constants so each arm stays one line.
- **Shown in:** #874 (`tools/gate/checks/actions-pinned.mjs`)

## Classify each argument word instead of nesting `if`s in the scan loop

- **Smell:** `complexity` 20 and `max-depth` 5 in an argument scan: one `for` loop over the words
  with an `if` per option, and inside it a second loop over a short-option cluster (`-fo`, `-anm`)
  whose `break` and `i++` decide what the outer loop skips.
- **Recipe:** write one classifier per kind of word (a long option, a short-option cluster, a
  positional) that returns a small frozen record: the denial (`{ reason }`), how many following
  words it takes as its value (`{ skip: 1 }`), or `POSITIONAL`; the loop only applies the record.
  Checks on what the scan collected (the refspecs of a push) and a separate pre-scan (git's global
  options) become functions of their own, and a `switch` on the subcommand becomes a `Map` of
  verdict functions. Move the lot into `tools/hooks/command-guard-git.mjs`, returning a reason key
  that the old file turns into its message.
- **Shown in:** #867

## Give each kind of argument word its own reader that returns what it adds

- **Smell:** `complexity` 13 and `max-depth` 4 in a generic option splitter (`scanArgs`): one loop
  over the words with an `if … else if` per kind of word, a nested loop over a short-option cluster
  whose `break` and `args[++i]` decide which words the outer loop skips.
- **Recipe:** write one reader per kind of word (`--`, a long option, a short-option cluster, a
  positional), each returning the same record `{ positional, options, skip }`: the words it adds
  and how many following words it took as a value (`--` takes the rest); the cluster walk is the
  cluster reader. A dispatcher picks the reader in the order of the old arms, and the loop only
  appends the record and adds `skip`. Moved with its callers into
  `tools/hooks/command-guard-gh.mjs`, whose verdict functions return a reason key the guard turns
  into its message.
- **Shown in:** #872

## Distinguish transcript noise from a broken usage record

- **Smell:** a catch around parsing and filtering treats every failure as a malformed line. A
  parser's message can also quote private transcript text.
- **Recipe:** put only `JSON.parse` inside the `try` and handle only `SyntaxError`. Skip that line
  in a live transcript, but collect `line <n>: not JSON` in a committed usage file. Check the
  parsed value outside the catch and rethrow unexpected failures.
- **Shown in:** #1024

## Distinguish a malformed pattern from a failed validator

- **Smell:** `aletha/no-swallowed-catch` in `compiles` in `packages/core/src/electron-boundaries.ts`:
  the validator reports every exception as a mistake in the caller's regular expression.
- **Recipe:** Put only `new RegExp(pattern)` in the `try` block. Return `false` for a `SyntaxError`
  so the schema reports the offending key with its usual message. Rethrow any other error.
- **Shown in:** #1027

## Separate token recognition from consumption and verdicts from display

- **Smell:** a glob compiler checks segment boundaries while escaping literals and advancing its
  cursor. A CLI check mixes its exit decision with printing names that may need quoting.
- **Recipe:** recognize a whole `**` segment in a predicate, leaving the loop to consume the
  following slash only for `**/`. Translate single characters separately. Give the CLI a hit
  printer and keep the decision to quote a name separate from escaping it.
- **Shown in:** #1014

## Keep the fallback specific to the input and the caller

- **Smell:** a catch around decoding or parsing treats every exception as malformed input.
  Printing the parser's message instead can leak the response body or the results file.
- **Recipe:** prepare the text first and protect only the conversion. Keep the original encoded
  path on `URIError`. On a `JSON.parse` `SyntaxError`, let the HTTP status decide how to report a
  non-JSON response, but refuse an invalid results file before sending anything. Rethrow other
  errors.
- **Shown in:** #1016

## Separate a read-only probe from a refusal to write

- **Smell:** a probe catches a whole chain of reads, filtering and sorting. A bug in that chain
  looks like a missing folder or an unwired hook.
- **Recipe:** protect only the filesystem call or `JSON.parse`. Keep the empty result for a path
  the system cannot inspect or list, then filter and sort outside the catch. Treat a `SyntaxError`
  as unwired when looking for a command, but refuse the same input with the file and fix when
  planning a merge. Rethrow unexpected errors in both cases.
- **Shown in:** #1018

## Keep source positions in the scan, not the collector

- **Smell:** one loop counts diff lines, recognises comments and builds queue entries. Filtering
  first would renumber the lines or review findings that their source links identify.
- **Recipe:** let the hunk reader consume the header's counts and the review reader walk the
  original findings. Pass each match and its position to a collector. Handle decoding and path
  lookup failures at the operation that can fail, outside the code that builds the entry.
- **Shown in:** #1012

## Keep missing evidence out of the session decision

- **Smell:** one catch covers reading a record, decoding it and deciding whether a session can
  skip the gate. A broken comparison looks like an unreadable file.
- **Recipe:** handle I/O errors at the file read or temp-file removal and `SyntaxError` at the
  JSON parse. Validate the session id outside those catches. Compare fingerprints only with a
  valid record, and run the gate when git or a file read prevents the comparison.
- **Shown in:** #1017

## Separate parsing from the decision to trust a metrics input

- **Smell:** a catch treats any failure as an unusable cache, a malformed API URL or failed
  evidence, even when the fault lies in the code that uses the input.
- **Recipe:** use `URL.parse` to distinguish a malformed URL from a parsed origin the caller
  refuses. Handle file errors at the cache read, keeping a missing file silent. Catch only
  `SyntaxError` at `JSON.parse`: explain a cache miss, but mark an evidence bundle as failed.
  Check the schema separately and let unexpected errors propagate.
- **Shown in:** #1019

## Keep the first failure when cleaning up a browser session

- **Smell:** a catch treats any exception as a bad browser reply, a missing executable or an
  unreadable recording. A second failure during cleanup can hide why the session never started.
- **Recipe:** catch only `SyntaxError` when decoding a reply and let each caller reject the wrong
  shape. Distinguish file errors from invalid recording data before discarding state. On a failed
  start, tolerate a failed Playwright close, remove the config and walk back up the newly created
  directories with `rmdir` until one cannot be removed. Never recurse into files left behind.
- **Shown in:** #1026

## Keep the location with the caller of a decoder

- **Smell:** a scalar reader treats every exception as a bad escape, and a Markdown loop decides
  whether each line belongs to the frontmatter while also checking section headings and content.
- **Recipe:** let the decoder translate only a `SyntaxError` from `JSON.parse` into a reason. The
  caller still knows the key, original line and raw text to keep. Track fences across the whole
  file, but send only unfenced body lines to the section reader. Likewise, let a failed path
  lookup report no path and leave the link's name and refusal to the caller.
- **Shown in:** #1022

## Keep the comparison order and the source of a refusal explicit

- **Smell:** a comparison builds the same sorted union twice, for files and for rules. A catch
  around an entire path conversion loses which input failed.
- **Recipe:** visit the sorted keys from both sides at each level, then compare missing counts
  as zero. For named files, walk up only when the filesystem lookup fails. For SARIF, separate
  `URL.parse` from percent-decoding and handle `URIError` only at the decoder. Keep each
  operation's original key path for the report.
- **Shown in:** #1020

## Keep decoding failures separate from signature failures

- **Smell:** a catch treats any exception as a bad receipt or an unusable key. Reporting the
  exception instead can quote the input.
- **Recipe:** return `undefined` only for `SyntaxError` from `JSON.parse`, so even JSON `null`
  reaches the schema. Handle OpenSSL errors only at `createPublicKey`, leaving the caller to
  report the bad key before checking the signature. Rethrow unexpected errors.
- **Shown in:** #1021

## Resolve only the links that matter to the caller

- **Smell:** a catch around a whole path comparison treats a bug like a missing file. Following
  every link would also make a symlink look like an edited regular file.
- **Recipe:** handle filesystem errors at each lookup, then inspect the result outside the
  catch. Resolve an edit's parent and use `lstat` on the last segment. For a protected file,
  use `stat` on both paths and compare device and inode only when both lookups succeeded.
- **Shown in:** #1015

## Classify how a child ended apart from what it printed

- **Smell:** `complexity` 11 in a synchronous runner that reads the child's streams, picks the
  exit status for a timeout, a spawn error or a signal, and builds the message in one function. A
  catch around `realpathSync` keeps the unresolved path for any failure, so a bug reads as a path
  that does not exist.
- **Recipe:** let one pure function map the spawn result to `[code, note]` in the order of the old
  arms (a timeout before any other spawn error), and one assembler build
  `{ code, stdout, stderr, out }` from both streams and the note. Share the assembler with the
  asynchronous runner so stream order and separators stay identical, and keep the timeout note on
  its own line even when nothing was printed. Keep the path fallback only for the codes of a path
  that cannot resolve (`ENOENT`, `ENOTDIR`, `ELOOP`, `EACCES`, `ENAMETOOLONG`, and
  `ERR_INVALID_ARG_VALUE` for a NUL byte) and rethrow the rest.
- **Shown in:** #1035

## Keep the meaning of a failed probe with its caller

- **Smell:** several callers catch the same lookup failure but need different answers. A catch
  around the whole comparison can also mistake a bug for two different records.
- **Recipe:** guard just `lstatSync` and return no stats for file errors. The artifact checker
  reports a missing file; the source hash skips the entry. Both still see links as links. For a
  record move, handle malformed JSON before rewriting transcript paths, then compare only if the
  first record could be rewritten. Two failed conversions must never count as a match.
- **Shown in:** #1013

## Keep an incomplete directory scan from choosing a target

- **Smell:** one catch covers listing, inspecting, filtering and sorting folders. Skipping a
  failed lookup instead could turn two candidates into one and select the wrong skill.
- **Recipe:** probe one filesystem operation at a time. If any candidate cannot be inspected,
  discard the whole list. For cleanup, check type and ownership on the same `lstat` result before
  reading a marker or record. Handle only `SyntaxError` at `JSON.parse`; keep schema checks,
  identity comparisons and hashing outside the probes.
- **Shown in:** #1025

## Keep snapshot recovery separate from the date cutoff

- **Smell:** a catch around parsing a snapshot and reading a date field treats every failure as
  missing metadata. The same field reader serves two different decisions.
- **Recipe:** return `null` for an absent snapshot before parsing. Catch only `SyntaxError` from
  `JSON.parse` and check for a string field outside the catch. Let the callers decide whether to
  end the rows yesterday or restore a longer snapshot after a rate limit.
- **Shown in:** #1036

## Keep the reason for a match with the item being checked

- **Smell:** a table scan counts lines while checking every token. A path scan decides which
  pattern wins while collecting and printing hits. Moving the checks can lose a line number or
  replace the first matching pattern with a generic refusal.
- **Recipe:** pass the original line number to the row checker. Distinguish an empty enforcer
  column from a valid token with no errors. For paths, recognise `**` only as a whole segment
  and return the first protected pattern before consulting the case-sensitive allowlist. Collect
  hits in input order and print them separately.
- **Shown in:** #1028

## Separate hook input failures from the decision to stop

- **Smell:** a catch around the whole argument reader turns a bug into a usage error. An empty
  answer can mean either no edit feedback or permission to stop.
- **Recipe:** handle read errors at the stdin read, usage codes at `parseArgs` and `SyntaxError`
  at `JSON.parse`. Check the harness and verdict shapes afterwards. Let unexpected errors reach
  the launcher without printing input. Keep edit and start advisory, but hold a fresh stop without
  a verdict and release a known continuation.
- **Shown in:** #1029

## Separate missing credentials from a failed probe

- **Smell:** a catch around the whole check can mistake a bug for a missing credential. Printing
  the failure can reveal file contents or an API reply.
- **Recipe:** guard one filesystem operation at a time. Let PATH skip a missing executable, but
  count an existing netrc file that cannot be read as a possible login. Give unreadable or invalid
  App settings a distinct error so the doctor reports no source only for those failures. Handle
  malformed JSON at the parser and report unexpected failures without quoting their messages.
- **Shown in:** #1030

## Wait for the state a test asserts, not for a turn of the event loop

- **Smell:** `aletha/no-imperative-timers` in a test that awaits `setImmediate` after its stub was
  called, guessing that one turn is enough for the code under test to finish. The stub's call
  proves the request was made, not that the file was replaced.
- **Recipe:** poll the state the next assertion reads: `await expect.poll(() => <read>)` with the
  same matcher. It retries until the value matches and fails at its deadline with the last value
  read. `expect` is already imported, so only the timer line goes. Keep the plain assertion after
  it, the stub's call count and the cleanup; do not trigger the work by hand.
- **Shown in:** #1031

## Run a validator's field checks from an ordered table

- **Smell:** `complexity` 11 to 16 in a record validator that tests each field in turn and pushes
  its message, with an `else if` for a second rule on the same field (a duplicate proof id, a
  `changedHash` that is well-formed but stale) and a loop over nested records, e.g. `validateRun`
  and `validateCriteria` in `tools/lib/evidence-bundle.mjs`, `validateFinding` and
  `validateReview` in `tools/review.mjs`.
- **Recipe:** keep the missing and not-an-object refusals as early returns in the validator. Give
  each field one check `(record, context) => error | list | null` whose early returns replace the
  `else if`, and list the checks in the order of the old `if`s (`RUN_CHECKS`, `REVIEW_CHECKS`);
  the validator is `CHECKS.flatMap((check) => check(record, context) ?? [])`, so the messages and
  their order stay byte for byte. A check over nested records returns their errors as a list, and
  a cross-record rule (a verdict without findings) stays in that check, after them.
- **Shown in:** #1032

## Keep a refusal on bad tracker output when narrowing its parse

- **Smell:** a catch around `JSON.parse(out).map(…)` or a GraphQL reply treats every failure as
  bad output, and a lint function carries one `if` per section. The catch also hides a bug in
  the code that reads the parsed value.
- **Recipe:** share one parser that returns `undefined` only for a `SyntaxError` and rethrows
  the rest. Check the shape outside it and refuse whatever the old `.map` would have thrown on (not
  a list, a `null` entry), so bad output still names the call. Give each section check its own
  function returning a list of errors and concatenate them in the old order. Find the first merged
  pull request with an early return and `find`, which stops at the same place as the old `break`.
- **Shown in:** #1033

## Keep the fail-closed answer for failures that cannot establish it

- **Smell:** a `catch` around a parse and its use returns the cautious answer for every error: a
  check list that is no JSON, an unknown review decision, a hook that is not executable, a
  change key that a trial merge did not keep. A bug in the code reads like one of those inputs.
- **Recipe:** parse with `parseJsonOrUndefined` of `tools/ticket/github.mjs` (#1033), which
  catches only a `SyntaxError`, and give the cautious value for `undefined`; check the shape
  afterwards and give the old answer for the shapes that used to throw. Mark a missing record with
  a value of its own (a `Symbol`), so that `undefined` stays "no JSON" and `null` stays JSON.
  Probe a path through `probePath` of `tools/identity/session-check.mjs`. When a helper outside
  the ticket throws a plain `Error` for its git failures, count only that exact class as the
  failure and let subclasses such as `TypeError` pass.
- **Shown in:** #1034
