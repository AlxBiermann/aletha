# Self-hosting: `.aletha/gate.json`, the stop hook and the edit hook

- **Self-hosting (#25).** This repo moves its own gate from Stage 0 to the product runner in
  steps, and every step keeps the rule that the judging job never runs the judged tree's code.
  `.aletha/gate.json` (#245) was first the product config that mirrored Stage 0 (since #404 every
  row is pinned whole and the runner is gone, step 3): one `run` row per entry of `CHECKS`, same
  id, order and phase, whose command only named the check and whose `fix` was Stage 0's, so
  nothing about a check's behaviour lived in two places; a row swapped out of Stage 0 (step 3
  below) was pinned whole instead. From #381 the command was
  `node "$ALETHA_GATE_JUDGE/tools/gate/run.mjs" --row <id> --root "$ALETHA_GATE_ROOT"`: the
  judge's Stage 0 runner (the directory `aletha gate run` runs from, whose config is in use)
  judged the judged tree, so under `--root` no row ran the judged tree's `tools/` (before, a tree
  whose own `tools/gate/checks/corrections.mjs` always passed was judged green with a broken
  queue line); without `--root` both are the working directory, so the stop hook judges and loads
  what it did before. `--row` ran exactly one check and printed only its own output (a red
  check's output, a skip's reason), no status, `fix:` or `gate:` line; it refused `--only`,
  `--phase`, `--durations` and a second id (and `--fix`, which went in #393). `budgetSeconds` 150
  is the limit Stage 0's
  stop hook gave the whole gate, `stop.next` is that hook's next step with `{issue}`, and
  `stop.handoff` (#379) is the hand-over step that ends the last red round's reason: stop fixing
  and run
  `node tools/ticket.mjs block {issue} "<what each round tried; what is still red; what you need decided>"`,
  the command that comments on the issue under "Blocked: needs a human decision", labels it
  `needs-human`, sets it back to Backlog and writes the marker that lets the session stop; so
  every hand-over ends in a decision the owner can answer. `stop.rounds` stays unset, so the
  product's 3 rounds apply (PRD H-1). A red row's report is Stage 0's report of that check line
  for line: the row's output under `✖ <id>`, then the row's `fix:` line, which the 40-line cap
  cannot hide, and one `gate: RED (<ids>)` line, the last. Before #381 each red row nested
  Stage 0's whole report: 5 extra lines and a second `gate: RED` line per red check, which a
  reader of the first such line (`ship`'s catch-up reads Stage 0's report that way) would take
  for the gate's. One visible difference: a check Stage 0 skips (`evidence` off a ticket branch)
  exits 0, so the product lists it as `✔`; the verdict is the
  same. Until #404 `tools/gate/gate-json.test.mjs` held the file to `CHECKS`: a check without its row, a
  row without its check, another order, phase, command (the old `--only` form, `tools/` relative
  to the working directory, the judge's runner without `--root`) or fix is red, as is an
  `autofix` on a row that is not `format` or `lint`, or other than the pinned one there (#385:
  the commands Stage 0's `--fix` ran, Prettier `--write` and ESLint `--fix` with the check's own
  config), and so is a budget or next step other than
  Stage 0's stop hook's (pinned in the test as they were before #246), and a `stop` other than
  exactly `{ next, handoff, skip }` in that order with both pinned texts and `skip` `["test"]`
  (a missing or changed hand-over, a `stop.rounds` of its own, a missing, empty or other `skip`
  list, or `skip` before the other keys; #561), so a gate run over the file
  cannot lose a check `pnpm gate` has or run it in the other phase; a new Stage 0 check brings
  its row in the same PR. The test cannot load the product's schema (`tools/` never imports
  `packages/`); the parity proofs of #245 show the source CLI accepts the file, and a refused
  file is a red gate. The vendored bundle reads it since #287.
  The order:
  1. Done in #246: the stop hooks run `aletha hook stop` over it. `tools/hooks/stop.mjs`, the
     entry both harnesses run (`hook:stop` in the rule table of `AGENTS.md`), keeps no gate logic:
     it runs `node tools/vendor/aletha.mjs hook stop --harness omp` with its own checkout's top
     level as working directory and the harness's stdin unchanged, and prints the verdict in the
     calling harness's format. It always asks in omp's format, which prints a verdict for allow
     too (`{"block":false}`), so a bundle that exits 0 without judging is not read as Claude Code's
     silent allow. When the bundle gives no verdict (missing, a non-zero exit, more than 170 s, no
     verdict on stdout) it holds a fresh stop with the cause and the fix and lets a continuation
     go, so a broken bundle never traps a session; a usage error exits 2 at a fresh stop, which
     both harnesses hold. The omp extension sends
     `session_id` and holds a fresh stop the same way when the launcher gives no verdict; it keeps
     omp's advisory `{ continue: true, additionalContext }` return, so omp's cap of 8 is a second
     end to a loop next to the product's loop guard (feature map `hook-stop`). Since the promote of
     #378 the bundle's loop guard (#361) gives a red ticket branch `stop.rounds` blocks in a row
     (unset here: 3): the first two end with `stop.next`, the third is the hand-over round, which
     ends with `stop.handoff` (since #379 the `ticket.mjs block` step above; before, the
     product's default, "Round 3 and the gate is still red: stop fixing. Hand over to a human:
     …", which names no command), and the stop after it goes through, whether the report repeats
     or changes; the session's own `ticket.mjs block` writes the marker that lets every later
     stop through. Before, a repeated report was let through silently at the third stop and a
     changing one was blocked up to 8 times. The hooks are an advisory local layer that runs from
     the working tree, as Stage 0's did; what they load of it (launcher, bundle, config, the
     Stage 0 scripts the rows name) is protected, and they never run the working tree's
     `packages/` source. Since #561 the stop gate runs the 17 `static` rows within
     `budgetSeconds` 150: `.aletha/gate.json` sets `"stop": { …, "skip": ["test"] }` (pinned in
     `tools/gate/gate-json.test.mjs`), so `test`, the whole suite, runs where nothing merges
     without it, in the pre-push gate (`tools/gate/launch.mjs`, every row, `--budget 1200`) and in
     the required check `gate-exec`; a failing test no longer blocks a stop but blocks the push.
     Before, the stop gate ran all 18 rows, and under load the suite alone outran the budget. Since
     the promote of #571 (#209) a run cut off before any check that finished was red lets the stop
     through with a stderr line naming the checks that did not finish and counts no round. Only
     the bundle reads `stop`: `gate run` (pnpm gate, pre-push, `gate-exec`, and since #387 CI's
     `gate` job with `--phase static --root pr`) checks that each `skip` id is a row and runs
     every row its flags select anyway; Stage 0's runner, run by hand, ran its own `CHECKS` and
     did not read the file (deleted in #404).
  2. `pnpm gate`, pre-push and CI run the bundle's `gate run` (#247). Done in #385 for `pnpm gate`
     (so also `gate-exec`'s `pnpm gate --phase exec --durations`) and `.githooks/pre-push`: both
     run `tools/gate/launch.mjs`, which runs this checkout's bundle over its config with
     `--budget 1200` and fails closed ([One command](one-command.md)); the `format` and `lint`
     rows carry Stage 0's `--fix` commands as `autofix`, so `pnpm gate --fix` keeps working (and
     since #393 Stage 0's own `--fix` is gone).
     Done in #386 for `ship`'s own gate runs (the launcher, read by its last `gate: ` line) and
     the proof-command rule (every form of the gate, [`gate-exec` time](gate-exec-time.md)).
     Done in #387 for CI's judging job `gate`: both its gate steps run
     `node base/tools/gate/launch.mjs --phase static [--only repo-files] --root pr`, so launcher,
     bundle, config, policy and the Stage 0 scripts the rows call come from `base/` (the rows run
     judge code since #381: `ALETHA_GATE_JUDGE` is `base/` and no row runs the PR's `tools/`), and
     the bootstrap that let a PR's own `tools/` judge is gone (#77). `gate:agents-md` resolves
     `gate:<id>` against the row ids of both `.aletha/gate.json` files instead of `CHECKS`
     ([Base judges PR](base-judges-pr.md)). `tools/gate/run.mjs` stayed while rows called it and
     the owner's local check of a worktree ran it with `--root`; that check runs
     `node tools/gate/launch.mjs --root <dir>` since #392, and #404 deleted the runner.
  3. Row by row, Stage 0 checks are replaced by product checks or standalone repo scripts, each
     swap owner-merged (#248, #249); `tools/gate/run.mjs` went when no row named it (#404). Done in #392
     for `feature-map` and `map-drift`: their rows are
     `{ "id": "feature-map", "use": "aletha/map-lint", "group": "feature-map" }` and
     `{ "id": "map-drift", "use": "aletha/map-drift", "group": "feature-map" }`, so the CLI that
     runs the gate (the judge's vendored bundle) runs `map lint` and `map drift` in the judged tree
     itself, with the fix texts of the former Stage 0 checks as its defaults; both left `CHECKS`,
     and `tools/gate/checks/feature-map.mjs` is gone. Before the swap both forms gave the same
     report and exit code, clean and red, also with `--root` in CI's layout. A swap judges only
     the PRs after its own: CI's `gate` judges a PR with the default branch's config (#387).
     Done in #393 for the checks that are plain tool runs, which stay this repository's commands
     for good: `format`, `lint` and `boundaries` run the judged tree's
     `node_modules/.bin/prettier`, `eslint` and `depcruise` with their config named, as Stage 0
     did; `typecheck` and `test` run the judge's scripts
     `node "$ALETHA_GATE_JUDGE/tools/gate/checks/typecheck.mjs" --root "$ALETHA_GATE_ROOT"` and
     `… checks/test.mjs …` (the `exec` row, still in `stop.skip`), so a PR that rewrites either
     script is judged by the default branch's; `phase`, `fix` and `autofix` stayed, and the three
     tool rows' fixes now say that a missing binary reads as the shell's `not found` (exit 127),
     where Stage 0 printed `… not found; run pnpm install in <root>`. Before the swap old and new
     rows were run side by side, clean and with one planted defect each, locally and in CI's
     layout (`summary.md` of #393).
     Done in #394 for `dead-code`, `repo-files`, `secrets` and `actions-pinned`, which stay this
     repository's scripts for good: each row is
     `node "$ALETHA_GATE_JUDGE/tools/gate/checks/<id>.mjs" --root "$ALETHA_GATE_ROOT"`, the
     module that held the Stage 0 check, now run on its own through `tools/gate/checks/tool.mjs`
     (the shared helper of #393's two scripts, which also maps a Stage 0 result to the row's
     output for `run.mjs --row`); `phase` and `fix` stayed, and the four are `script` entries of
     `tools/gate/checks/dead-code.json`. CI's step `Repo files, before install` runs the same
     `repo-files` script of `base/`, which needs nothing installed. Before the swap old and new
     rows gave the same report and exit code, clean, with one planted defect per rule and on a
     tree of hostile names and contents, locally and in CI's layout with a `pr/` whose own scripts
     always pass; only a check that throws differs, in the stack frames under the same error line
     (`summary.md` of #394).
     Done in #395 for `agents-md`, `ratchet` and `review`, which stay this repository's scripts
     for good: the rows run the judge's `tools/gate/checks/agents-md.mjs --root …`,
     `tools/gate/checks/ratchet.mjs check --root …` and `tools/review.mjs check --root …` through
     the same `tool.mjs`, which takes the arguments after a subcommand; each reads what its
     Stage 0 check read (`agents-md` the row ids of both `.aletha/gate.json` files and the judged
     tree's harness files, `ratchet` the judged tree's ESLint, config and baseline with the
     judge's bundles, `review` the judged tree's git and record with the judge's policy).
     `phase`, `group` and `fix` stayed. Old and new rows gave the same report and exit code on
     the same cases, locally and in CI's layout with git worktrees (`summary.md` of #395).
     Done in #593 for `codeowners` and `corrections`: the rows are
     `{ "id": "codeowners", "use": "aletha/codeowners", "fix": … }` and
     `{ "id": "corrections", "use": "aletha/corrections", "fix": … }` with the former checks' fix
     texts (the built-ins' defaults would name `aletha`, not this repository's
     `node tools/gate/checks/codeowners.mjs --write`); `tools/gate/checks/corrections.mjs` is gone
     and `codeowners.mjs` keeps only its renderer behind `--write`, pinned to the product's by
     `fixtures/codeowners/`. Old and new rows gave the same verdict and exit code side by side,
     locally and in CI's layout, but for wording (`codeowners: ` before `codeowners`' lines, other
     read and policy errors) and for a file name that is not valid UTF-8, which only Stage 0's
     `codeowners` refused and which `dead-code`, `repo-files`, `secrets` and `actions-pinned`
     still refuse (`summary.md` of #593). In CI's layout the built-in renders `pr/`'s own policy,
     as Stage 0 did: a PR that changes the policy and regenerates `CODEOWNERS` is consistent here,
     and `protected-paths` judges it with `base/`'s policy. `skills` was meant to go with them
     (#398) and stayed: the built-in then accepted a frontmatter value that starts with a YAML
     indicator, which Stage 0's reader refused (#594, then a promote).
     Done in #599 for `skills`: the row is
     `{ "id": "skills", "use": "aletha/skills", "fix": "correct the SKILL.md frontmatter" }`;
     `tools/gate/checks/skills.mjs` and its test are gone. Side by side, locally and in CI's
     layout, old and new rows gave the same exit code on 33 cases but six, where the product
     reads the YAML and Stage 0 did not: a folded, literal or `>-` block-scalar description and a
     `- item` line without indent under an empty key (Stage 0 red, built-in green); an indicator
     in an indented line and a key that starts with a digit (Stage 0 green, built-in red). A
     description that is only a ` # comment` differed too until #606 and its promote #607
     (`summary.md` of #599).
     Done in #403 for `evidence`: the row is
     `{ "id": "evidence", "use": "aletha/evidence", "group": "evidence", "fix": … }`, and this
     repository's process rules over the record (the frozen `criteria.json`, the proof-command
     rule over stored runs, `summary.md`) run as the new row `proof-rules` right after it, the
     judge's `tools/gate/checks/proof-rules.mjs` (the former `checks/evidence.mjs` without the
     rules the built-in has). Each rejecting case of the former check is red in one of the two
     rows (`summary.md` of #403). With `CHECKS` empty, #404 deleted the runner and its tests:
     `tools/gate/gate-json.test.mjs` pins every row whole and in its place (`PINNED`) and holds
     each to the form that keeps judging safe: a `run` row runs code the judge has
     (`"$ALETHA_GATE_JUDGE/…"` with `--root "$ALETHA_GATE_ROOT"`) or a `node_modules/.bin` tool
     with its `--config`, and every row has a `phase` or is a built-in. A row this test does not
     pin, a pinned row that changes, or one out of form or out of its place is red.

- **Per session start (#734, tracker #646).** When a session starts, both harnesses run
  `tools/hooks/start.mjs` (`hook:start` in the rule table of `AGENTS.md`): Claude Code as a
  `SessionStart` hook (every source: startup, resume, clear, compact; timeout 30 s), omp from the
  extension's `session_start` and `session_switch` handlers (a synchronous `spawnSync` with a 30 s
  limit and `{"session_id": …}` on stdin, the id `session_stop` sends later; the result is
  ignored). The launcher keeps no logic: it runs
  `node tools/vendor/aletha.mjs hook start --harness omp` in its own checkout with the harness's
  stdin unchanged (both harnesses send `session_id`), prints nothing on stdout, which Claude Code
  would add to the session's context, and on a missing bundle, a non-zero exit or more than 25 s
  one line on stderr; it never blocks a session. The bundle records the work tree's fingerprint
  per session id (`docs/architecture/session-start.md`), and its stop hook lets a session whose
  tree is unchanged since that record stop on a ticket branch without running the gate: a session
  that only reads or answers no longer inherits the red gate of the ticket another session works
  on. A session without a record (a start hook that failed) is gated as before.
  The same record gives a session its age for the reminder to reflect (`stop.reflect`, #1206,
  [correction-loop.md](correction-loop.md)). The bundle in
  `tools/vendor/` knows the key since the promote of #1268. This repository does not set it: whether
  a long session here gets the reminder is the owner's decision.

- **Per edit (#624, PRD J2 step 3).** After every tool call that writes files, both harnesses run
  `tools/hooks/edit.mjs` (`hook:edit` in the rule table of `AGENTS.md`): Claude Code as a
  `PostToolUse` hook on `Write|Edit|MultiEdit|NotebookEdit` (timeout 30 s), omp from the extension's
  `tool_result` handler on `edit` and `write` (`ast_edit` only previews; a synchronous
  `spawnSync` with a 30 s limit, as the stop gate). Like the stop launcher it keeps no gate
  logic: it runs `node tools/vendor/aletha.mjs hook edit --harness <harness>` in its own checkout
  with the harness's stdin unchanged and prints the bundle's answer, the findings as context for
  the agent; it never blocks, the edit has happened. A bundle that is missing, fails or runs over
  25 s (above the bundle's own budget of 20 s, below both harnesses' 30 s) gives no context and
  one stderr line, and the stop gate judges the tree as before. The bundle runs the `edit`
  commands of `.aletha/gate.json` over the edited files (`gate run --edited`, #621): `format`
  runs Prettier `--check --ignore-unknown {files}`, `lint` ESLint `--max-warnings 0
--no-warn-ignored {files}`, both with their config, and `ratchet`
  `tools/gate/checks/ratchet.mjs check --root "$ALETHA_GATE_ROOT" --files {files}`: ESLint with
  the threshold config over the edited source files under `packages/` and `tools/` (not
  `tools/vendor/`; a file ESLint ignores is left out), then the bundle's
  `ratchet check --files` (#622), each file against its own baseline entries; the base
  comparison and the slack check stay with the whole-tree row at stop. `gate-json.test.mjs` pins
  the three `edit` commands and holds each to the form of a `run` with `{files}` last. Measured
  on an Apple M4 (three runs each, warm caches, the whole hook from stdin to answer):

  | Edited file                        | Claude Code | omp       |
  | ---------------------------------- | ----------- | --------- |
  | `packages/core/src/gate-config.ts` | 2.4–2.7 s   | 2.6–3.1 s |
  | `tools/gate/checks/ratchet.mjs`    | 1.2–1.6 s   | 1.2–1.5 s |
  | `docs/architecture/ratchet.md`     | 0.6–0.9 s   | 0.7–0.8 s |

  A TypeScript file costs most: typescript-eslint parses it for both `lint` and `ratchet`. For a
  Markdown file all three rows run: Prettier checks it, ESLint starts but its config lints no
  `.md` file (`--no-warn-ignored`, about 0.5 s), and the ratchet script returns before it starts
  ESLint. The omp extension resolves `path` and `paths` against the session's working directory
  before it hands them on, since the bundle runs in the checkout's top level.

- **`--local` (#926, [local-mode.md](local-mode.md#hooks)).** `aletha hook stop` and
  `aletha hook edit` take `--local` for a hook in a harness's user-level files, which runs in every
  session on the machine. With it the hook gates only a repository whose state root is its local
  folder: outside a git work tree, in a work tree that holds `.aletha/policy.json` (this repo:
  its project-level hooks above gate it) and in a repository without a local folder it answers
  with the harness's allow (stop) or empty answer (edit) and writes nothing, stderr included.
  Otherwise the policy, the gate config, the stop state, the blocked marker (the default next
  step names its path there), the usage and the rounds file are the local folder's, and the gate
  judges the work tree as `gate run` does in local mode. `--local` excludes `--config`. This repo
  keeps its Aletha files in its work tree, so its hooks never pass `--local`.
