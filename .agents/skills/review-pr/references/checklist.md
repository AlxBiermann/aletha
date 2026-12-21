# Review checklist

Merged from the two reviews of `887fb27`. Each item is a question about the diff; a "yes" to a
risk question is a finding. Cite file and line, and name the fix.

Run code that changes files in the repo (a proof, a repro, a changed command) only through
`node .agents/skills/verify-aletha/scripts/with-copy.mjs [--git] -- '<cmd>'`; read-only checks and
the documented test commands (`pnpm exec vitest run …`, which writes only its gitignored cache)
may run in the working tree. `drive.mjs doctor` imports every driver and so runs its top-level
code: on a branch that changes a driver, run doctor and that driver only through with-copy. Never
build a copy by hand that links `node_modules`: a `pnpm` command in it re-points this repo's
workspace links into it (#102).

## Trust boundary

1. Does any decision (protected or not, auto-merge, policy) read policy or code from the PR head
   where the base branch is required? In workflows: no `${{ }}` in `run:`, no PR checkout under
   `pull_request_target`, minimal permissions, and a token only on the steps that need it.
2. Does the diff add or change a file that a tool discovers or that defines the runtime
   (`eslint.config.*`, `.prettierrc*`, `.editorconfig`, `.npmrc`, `.pnpmfile.*`, `.nvmrc`,
   `CLAUDE.md`, `.mcp.json`, nested `AGENTS.md` or `.gitattributes`, `package.json` scripts,
   `pnpm-lock.yaml`)? Does any path differ only by case from a protected one?
3. Do changes to `AGENTS.md`, skills or `docs/` add instructions to run commands or fetch URLs, or
   relax a rule?
4. Do new `gh`/`git` call sites pass untrusted text only as argument values, never through a shell?
   Do new guard rules also deny the wrapped, keyword-prefixed, variable-indirected and
   flag-reordered forms?

## State and idempotence

5. Is every state set before a verdict (auto-merge, status, label, marker, comment) undone on every
   later failure path, and is a rerun after a partial failure safe?
6. Does a new skip condition key on an environment variable, a branch name or a file that the agent
   can set?

## Validators and tests

7. Does every new check or CLI entry fail when it did nothing, and fail closed on input it does not
   recognise?
8. For a changed validator: is there one rejecting test per constraint, and is its twin
   (`tools/lib` vs `packages/core`) updated against the shared fixtures? Do glob patterns use only
   `*`, `?` and `**`?
9. Is new decision logic a pure exported function with tests, not buried between spawns? Do the
   tests read the real artifact rather than a private copy? Does a new `AGENTS.md` row with a path
   enforcer name a test with a rejecting case?
10. For a changed or new driver `.agents/skills/verify-aletha/drivers/<feature>.mjs`: does every
    case that its feature map's "Driving it with the CLI harness" section names appear with the
    asserted exit code and output, and does every claim of the map have a case that asserts it?
    Would any assertion already hold before the action it is meant to prove? Does the driver throw
    `DriveFailure` for a failed case, make temp dirs only through `makeTempDir`, `copyFixture` or
    `withFixtures`, and never print `drive <feature>: ok`, call `process.exit` or set
    `process.exitCode` itself?

## Process output

11. For a new parse of process output: is it stdout only, with a guarded `JSON.parse`, a refusal
    with a next step, and a normalised environment (`NO_COLOR`, `CI`)?
12. Does each proof command assert its claim (exit code and output) and include a rejecting case?
    Is it free of colour, TTY, time and shared temp directories, and does it leave tracked files
    untouched?
13. Does the evidence folder hold only `evidence.json`, `P<n>.txt`, `review.json`,
    `criteria.json`, `summary.md` and `usage.jsonl`, with no secrets in transcripts? Does a change of
    `criteria.json` come only from `start` or `ship --criteria-changed`, never from a hand edit?

## Boundaries

14. Is a policy value (`agent/`, `main`, `.aletha/evidence`) hard-coded elsewhere, or a new
    constant already defined somewhere?
15. Does every new export have an importer? Does a new spawn on a hot path (`gate`, stop hook,
    `next`, `ship`) fetch data that is already in hand?
16. Does a new package or module boundary ship with its dependency-cruiser rule and a proof that
    the rule fails on a violating fixture, for all `npm*` dependency types?

## Tests that went away

17. Run `node tools/review.mjs test-delta` (advice, exit 0 with and without findings). For each
    deleted test file, removed case and lost assertion it lists: where is the replacement, or what
    is the reason (G-5), and which defect could now pass? A justified deletion is no defect; one
    without a reason is a finding. A report without signals says nothing about how strong the
    remaining assertions are, and a report that fails is not a clean one.

## Summary for the owner

<!-- `review.mjs brief` finds this section by its heading and leaves it out of the independent pass. -->

18. Do `summary.md` and its `After merge` and `Untested until merge` lists match the diff and the
    ticket: does every step the owner must take after the merge (a command, a setting, a probe)
    appear with its exact command or UI path, and does nothing claim more than the proofs show? A
    wrong or missing owner step is a `major` finding.
