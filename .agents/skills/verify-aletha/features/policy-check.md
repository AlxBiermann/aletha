---
covers:
  - "packages/core/src/policy.*"
  - "packages/cli/src/policy/**"
last_verified: 2026-12-22
status: verified
---

# policy check

## Sub-features

- Validates `.aletha/policy.json` in the working directory against schema version 1.
- Takes an optional path argument to validate another policy file.
- The code-owner keys are optional and come as a pair: `codeOwner` (a GitHub login: 1 to 39
  letters, digits or inner single hyphens) and `agentPaths` (a non-empty list of globs with the
  restrictions of `protectedPaths`). One without the other is invalid, naming the missing key
  (`agentPaths: required with codeOwner`).
- The optional `identity` key (#125) holds `agent`: `"shared"` (the ticket tools act as the
  ambient login, also when the key is absent) or `"app"` (they act as the agent GitHub App). Any
  other value is invalid, naming `identity.agent`; a non-object `identity` names `identity`.
- The optional `tracker` key (#127) holds `adapter`: `"github-labels"` (issue labels; also when
  the key is absent) or `"github-project"` (a GitHub Project). Any other value is invalid, naming
  `tracker.adapter`; a non-object `tracker` names `tracker`. `board.owner` and `board.number` are
  checked when present and required only with `"github-project"`, naming the missing key
  (`board.owner: required with tracker.adapter "github-project"`).
- The optional `usage` key (#635) is `"commit"` (the stop hook records token usage in the
  ticket's evidence bundle; also when the key is absent) or `"local"` (only under
  `.aletha/.cache/usage/`). Any other value is invalid, naming `usage`. Stage 0's validator does
  not check it until #637.
- `decisionModel` (#1073) is optional and advisory only. `provider` is `typesafe` (no
  `baseUrl`, no moving `jev-latest` or `jev-preview` alias) or `local` (requires an HTTP(S)
  `baseUrl` on literal `127.0.0.1`, `localhost` or `[::1]`, optionally with port 1–65535).
  Both require a non-blank `model` and reject extra fields, including credentials. Validation
  names the bad key without printing its value and never contacts a provider.
- The optional `overrides` key (#356) is a list of dated overrides of a rule, each with `rule`,
  `grantedBy`, `grantedAt` and `until` (real `YYYY-MM-DD` dates), `reason` and `see`, all
  required. An entry without `until` is invalid, naming its index (`overrides.0.until`); so is one
  whose `until` is not after `grantedAt` (`must be after grantedAt`) or more than 14 days after it
  (`must be at most 14 days after grantedAt`). A passed `until` is no error.
  A `rule` that starts with `level:` must be `level:0` to `level:4`, the maturity level it puts in
  force (#1209); any other rule is free text.
- The optional `level` key (#1209) is the maturity level the tech lead confirmed: `confirmed` (a whole
  number from 0 to 4), `confirmedBy` (not empty) and `confirmedAt` (a real date), all required. Absent
  means none is confirmed. `aletha level` reads both.
- `autoMerge.override` (`grantedBy`, `grantedAt`, `reason`) is required while `autoMerge.enabled`
  is `true` and the policy names no level that unlocks auto-merge (#463, #1216: `level.confirmed` of 3 or 4,
  or an `overrides` entry `level:3` or `level:4`), and optional otherwise: a policy with auto-merge off and no override
  is valid, one with auto-merge on, no such level and no override is invalid, naming `autoMerge.override`. An
  override that is present is checked either way (an empty `reason` is invalid with auto-merge off
  too).
- Valid policy: prints `policy ok: .aletha/policy.json` and exits 0.
- Invalid policy: prints `policy invalid: .aletha/policy.json`, then one indented line per problem
  starting with the dotted key path (for example `protectedPaths: …`), and exits 1.
- Missing file or malformed JSON: prints `policy invalid` with the read or parse error and exits 1.

## How to get to it (user POV)

From the root of a repo that has a `.aletha/policy.json`, run `aletha policy check`. During
development the command is `node packages/cli/src/bin.ts policy check`, run inside the repo being
checked. A user sees a single `policy ok` line, or `policy invalid` followed by the keys to fix.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs policy-check`. It copies
`fixtures/policy/valid/` and `fixtures/policy/invalid/` (the second lacks `protectedPaths`) into
`aletha-verify-*` temp directories, runs `policy check` in each, and asserts exit 0 with
`policy ok` for the valid copy and exit 1 naming `protectedPaths` for the invalid one. In the valid
copy it then checks `fixtures/codeowners/policy.json` (accepted, `policy ok: code-owner.json`) and
that policy without `agentPaths` (exit 1, `agentPaths: required with codeOwner`), then two of the
shared cases under `fixtures/policy/cases/`: auto-merge off without an override (accepted,
`policy ok: auto-merge-off.json`) and auto-merge on without one (exit 1, naming
`autoMerge.override`). Finally it adds a local `decisionModel` to the valid copy (exit 0,
`policy ok`), then changes only its base URL from IPv6 loopback to `localhost.example` (exit 1,
naming `decisionModel.baseUrl`). Every transcript is printed; the temp directories are removed
afterwards.

## Gotchas

- The default path is relative to the working directory, not the repo root: run the command from
  the repo you want to check.
- Error lines come from zod, so the text after the key path (for example
  `Invalid input: expected array, received undefined`) can change with a zod upgrade; assert on the
  key path only.
- The CLI resolves its dependencies relative to `packages/cli`, so `pnpm install` must have run in
  this checkout even when the working directory is a temp copy.
- `aletha gate protected-paths` reads the policy through the same `readPolicyFile` and prints the
  same `policy invalid` lines: a change to the reading or the report shows in both features, so
  drive both.
