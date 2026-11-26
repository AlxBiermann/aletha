# Level signals

Five criteria of the [maturity levels](maturity-levels.md) cannot be read from git history or a `aletha metrics fetch` snapshot. The owner decided on 2026-11-25 (#23) that each is read from the repository itself: from the files a repository has when it uses Aletha. `packages/core/src/repo-signals.ts` holds the five signals (#485). The level table reads each as the measure of one criterion (`{ signal, op, threshold }`, each `>= 1`), and `aletha level` reads them from the tree of the judged commit and prints them (#486).

- **A signal counts files, not settings.** Each signal is a number with one line of `detail`. On a signal, `met` means "the files are there", never "the setting is on": no signal asks GitHub, a harness or a developer's machine anything. `SIGNAL_LIMITS` holds, per signal, the one line that says what it does not show; the command prints it under the levels.
- **Only the product's own form is recognised.** Each signal looks for exactly what the product's planner or command writes. A repository that reaches the same effect another way (a wrapper script, a hand-written workflow, a hook that calls its own launcher) is not counted, and `detail` says what was looked for and in which file.
- **Pure.** `repoSignals(files, sha256)` takes `RepoFiles`: `paths`, the repo-relative paths of the regular files of one tree (a commit), and `texts`, the text of the files the signals read. `signalPaths(paths)` names those files, so the caller loads only them. `sha256` is the caller's hash of a text, because core imports no `node:` module. Nothing throws for a file that is missing, absent from `texts`, no JSON or invalid by its schema: that signal is 0 and its `detail` names the file and the first problem.
- **One line.** Every `detail` is one line of at most 600 characters, also when a path or a file's content holds a line break, another control character (a tab, an escape) or is very long: each run of control characters becomes one blank, and a longer line is cut and ends with `…`. The `value` is never cut.
- **Read at the judged commit.** `aletha level` lists the regular files of the tree of the commit `--ref` names (`readTreeFiles`: `git ls-tree -r`, no symlink, no submodule entry) and reads the blobs of the paths `signalPaths` picks from that listing (`readTreeTexts`: `git cat-file blob`), both in `packages/cli/src/metrics/git.ts`. The working directory is never read and a path never comes from a file's content. Bounds: a blob above 1 MiB is not read, and no more than 2000 blobs and 32 MiB in all, in the order of the listing; the signal of a file left out says `its text was not read`. The hash is the sha256 of the blob's text as UTF-8.
- **Printed with its limit.** A signal criterion prints as `[met] stop gate active: stop-hooks 1 (needs >= 1): <detail>`. Under the levels the command prints `repository signals are files at the judged commit; not shown:` and, per signal the table reads, one line `<signal>: <its text of SIGNAL_LIMITS>`: the "Does not show" line of each section below in one sentence.

## The five signals

| Signal              | Criterion                                | Value                                                    | Files it reads                                                                                                          |
| ------------------- | ---------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `verified-features` | the verify skill ran end to end          | features whose map is verified and backed by its record  | in every `.agents/skills/verify-<app>/`: `features/<id>.md`, `features/<id>.run.json`, `app.mjs`, `drivers/<id>.mjs`    |
| `ratchet-baseline`  | presets in baseline mode                 | 1 or 0                                                   | `.aletha/baseline.json`, `.aletha/gate.json`; of `eslint.config.ratchet.js`, `.mjs` or `.cjs` in the root only the name |
| `stop-hooks`        | stop gate active                         | harnesses whose hook file holds the stop command         | `.claude/settings.json`, `.omp/hooks/pre/aletha.ts`, `.cursor/hooks.json`, `.codex/hooks.json`                          |
| `gate-workflows`    | required checks active                   | workflow files that judge pull requests and publish      | every file directly under `.github/workflows/` that ends in `.yml` or `.yaml`                                           |
| `enforced-classes`  | ≥ 1 correction class enforced as a check | correction classes with a `gate:`, `ci:` or `hook:` rule | `.aletha/corrections.jsonl`                                                                                             |

### `verified-features`

- **Counts** each feature, over all folders `.agents/skills/<name>/` whose name matches `VERIFY_SKILL_NAME`, whose map `features/<id>.md` has frontmatter `status: verified` and whose run record `features/<id>.run.json` backs it: `verifyRecordProblem` returns null for the record's text, the map's `last_verified` and the hashes of `app.mjs`, `drivers/<id>.mjs` and the map (the map hashed without its `status` and `last_verified` lines). This is the check `aletha verify lint` makes ([verify-skill.md](verify-skill.md)), on the tree instead of the working directory. `features/README.md` is no feature.
- **Shows:** `aletha verify drive <id> --record` passed once on exactly these skill files, on the record's date.
- **Does not show:** which revision of the app that run drove, that the feature still passes, or that the command wrote the record: a record written by hand with the right hashes passes.
- **Not counted:** a `verified` map without a record; a record whose hash of a file differs from the file, or that names a file the tree lacks; a record with a `verdict` other than `ok`, another feature or another date than `last_verified`; a record beside a `draft` or `stale` map; anything in a skill folder whose name is not `verify-…`.
- **Text, not bytes.** The caller hashes the text it read. A skill file that is not valid UTF-8 does not give the hash the record holds, which was taken over the file's bytes, and its feature is not counted.
- **The blob, not the checkout.** `aletha verify drive --record` hashes the bytes in the working directory; `aletha level` hashes the blob of the commit. They agree while the checkout holds the bytes git stored. Where the checkout rewrites a skill file (`core.autocrlf`, an `eol=crlf` attribute, a clean filter), `aletha verify lint` passes on the working directory and the signal counts 0 for the commit.

### `ratchet-baseline`

- **Is 1** when all three hold: `.aletha/baseline.json` passes `parseBaseline`; a root file `eslint.config.ratchet.js`, `.mjs` or `.cjs` exists (`aletha init` writes the `.mjs`, [init-gate.md](init-gate.md)); `.aletha/gate.json` passes `parseGateConfig` and one of its checks has a `run` that holds the two words `ratchet check`.
- **Shows:** the three files that make up baseline mode are there and the two contract files are valid.
- **Does not show:** which rules or presets the ESLint config applies (it is code and is never run), that the row's command really reaches `aletha ratchet check`, or that the baseline came from a lint run of this tree.
- **Not counted:** no baseline, or one that breaks the schema; no ratchet ESLint config in the root; a gate config whose ratchet row runs another command; `ratchet check` only in a check's `fix` text.

### `stop-hooks`

- **Counts** the harnesses of `STOP_HOOK_HARNESSES` whose hook file holds the stop command as `planStopHook` writes it ([init-hooks.md](init-hooks.md)). Two functions beside the planner in `packages/core/src/init-hooks.ts` keep the file layouts in one place: `stopHookPath(harness)` and `stopHookWired(harness, text)`. Wired means: for Claude Code, Cursor and Codex a handler in the file's stop list (`hooks.Stop` or `hooks.stop`, a matcher group around it where the harness has groups) whose `command` ends with ` hook stop --harness <harness>`; for omp a line `const STOP_COMMAND = "…";` in `.omp/hooks/pre/aletha.ts` whose string ends so. What starts the command line (the CLI) is not judged.
- **Shows:** the repository carries a hook file that makes that harness call `aletha hook stop` when a session ends.
- **Does not show:** that anyone uses that harness, that it loads project hooks on a developer's machine (trust prompts, hooks switched off), that the command resolves there, or that a session was ever held by the gate. A handler's `timeout` is not judged either: one below the gate's budget counts. The omp module is matched by its first `STOP_COMMAND` line and no TypeScript is parsed, so that line counts also where it is inside a block comment or the module never uses the constant.
- **Not counted:** a stop hook that runs another command; the command under another event (`PreToolUse`); a file that is no JSON object (for text that is no JSON at all, one with a comment too, `detail` says `not valid JSON`); the command for another harness; a Cursor file without `version`, which `planStopHook` would still change.

### `gate-workflows`

- **Counts** the workflow files that, outside comment lines, hold a `pull_request` trigger (a line `pull_request:`, or `on:` with the word `pull_request` on the same line; `pull_request_target` is another word), a line with `gate run` and `--results`, and a line with `gate publish` and `--results`: the two commands of the workflow `renderGateWorkflow` prints ([gate-workflow.md](gate-workflow.md)). The text is matched by line; no YAML is parsed, so a command broken over several lines is not found and a line `pull_request:` that is no trigger is.
- **Shows:** the repository carries a workflow that judges pull requests with the gate and publishes the check runs `aletha/guardrails`, `aletha/evidence` and `aletha/feature-map`.
- **Does not show:** that a ruleset or branch protection requires those check runs (a repository setting, not a file: the criterion's word "required" is not proven), that Actions is enabled, or that the workflow ever ran or passed.
- **Not counted:** a workflow with `gate run --results` but no `gate publish`; one that triggers on `pull_request_target` only; the two commands only in comment lines; a file in a subfolder of `.github/workflows/` or without the `.yml` or `.yaml` ending.

### `enforced-classes`

- **Counts** the classes in `.aletha/corrections.jsonl` (`parseCorrectionQueue`), the reserved classes `unclassified` and `dismissed` left out, with at least one entry whose `rule` holds a blank-separated word that starts with `gate:`, `ci:` or `hook:` and goes on with a name ([correction-loop.md](correction-loop.md)).
- **Shows:** the queue names a gate check, a CI job or a hook as the enforcer of that class.
- **Does not show:** that the named check exists, that it runs, or that it fails on the cited mistake: the proof `aletha correct propose` runs for a proposal is not stored in the queue. The three prefixes are a naming convention and are not compared with `.aletha/gate.json`, the workflows or the hook files.
- **Not counted:** a class whose every `rule` is `null`; a `rule` that names a test file, a tool or a skill; a rule on an `unclassified` or `dismissed` entry. A queue with one line that is not valid gives 0, and `detail` names the line.

## This repository, measured

The signals read over this repository's tree at `e3e8f14` (2735 regular files, 76 of them read) give 0, 0, 0, 0 and 5:

| Signal              | Value | What `detail` names, and why                                                                                                               |
| ------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `verified-features` | 0     | all 32 maps of `verify-aletha` say `status: verified` and none has a run record `features/<id>.run.json`                                   |
| `ratchet-baseline`  | 0     | the baseline and `eslint.config.ratchet.js` are there; the `ratchet` row of `.aletha/gate.json` runs `tools/gate/run.mjs --row ratchet`    |
| `stop-hooks`        | 0     | `.claude/settings.json` and `.omp/hooks/pre/aletha.ts` run `tools/hooks/stop.mjs`, a wrapper, not `<cli> hook stop --harness <harness>`    |
| `gate-workflows`    | 0     | none of the 6 workflow files holds `gate run` or `gate publish`; `gate.yml` judges pull requests with `tools/gate/run.mjs`                 |
| `enforced-classes`  | 5     | of 19 classes, 5 carry a `gate:` or `hook:` rule; 11 name only a test file, a tool, a config file or a skill as their rule, 3 have no rule |

Four signals are 0 because this repository still reaches these effects through its Stage 0 tools under `tools/` ([self-hosting.md](self-hosting.md)), which is the "other way" a signal does not recognise, and because its feature maps were marked verified without `--record`. These values change when the repository uses the product's own forms, not by loosening a signal.

`aletha level --ref f35f907fb25d8a9804aacee368a2c472a38758b9 --until 2026-11-25` prints the same five values from the product's own reader and, with them, `reached: none (level 0 is open)`: levels 0 and 1 each hold a signal at 0 ([maturity-levels.md](maturity-levels.md#aletha-level)).

## What the tests show

- `packages/core/src/repo-signals.test.ts` holds, per signal, the counted form and each case of "Not counted" above with inline text, and `signalPaths`. One group pins planners and signals together: for every harness the content `planStopHook` returns is wired, the text `renderGateWorkflow` returns counts as one gate workflow, and the config name `initialGateConfig` passes to ESLint is one the signal looks for. A planner that changes its form makes that group red.
- `packages/core/src/init-hooks.test.ts` holds `stopHookPath` and `stopHookWired` per harness.
- `packages/cli/src/metrics/git.test.ts` holds the two readers of a commit's tree on temp repositories: a symlink and a submodule entry are not listed; the commit is read whatever the working directory and a later commit hold; a path the commit lacks and a blob above the bound give no text; CRLF and a BOM stay.
- `packages/cli/src/level/level.test.ts` builds a repository from the planners' output (`initialGateConfig`, `ratchetEslintConfig`, `planStopHook` for the four harnesses, `renderGateWorkflow`), a run record with real sha256 and a queue with one enforced class: the command prints 1, 1, 4, 1 and 1 and `reached: level 1 Guarded`, and the same for that commit while the working directory has lost the record. The `level` driver does the same end to end with the files of `fixtures/level/repo/`.
- **Not tested:** a repository that `aletha init` itself set up and `aletha verify drive --record` itself recorded, read by `aletha level` in one run; the tests join the planners' output and a record they compute.
