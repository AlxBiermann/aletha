# Delos receipt check

`aletha receipt check [--min-isolation <level>]` (#875, decided in #585) judges the Delos receipt
of the ticket branch checked out in the tree it runs in, the way `aletha evidence check` judges the
evidence record. The gate's built-in `aletha/delos-receipt` runs it (#881). The rules are Delos's
(AlxBiermann/delos `docs/architecture/receipt.md`); Aletha implements them from that spec alone and
imports nothing from Delos.

- Pure part: `packages/core/src/delos-receipt.ts` (`checkReceipt`, `receiptReport`): schemas,
  canonical form, the rules in order, the report line.
- File, git and crypto access: `packages/cli/src/receipt/` (`read.ts`, `crypto.ts`, `check.ts`).
- Delos's cases: `fixtures/delos-receipt/`, copied unchanged from the commit `source.json` names;
  `packages/cli/src/receipt/cases.test.ts` judges each of them with the Node adapter.

## Which branch

Inside an evidence run (`ALETHA_EVIDENCE_RUN`) it passes with `receipt ok: inside an evidence run`;
off a ticket branch with `receipt ok: branch "<b>" is not <prefix><N>-…`. The branch rule is
`evidence check`'s (`ticketBranch`): under the gate (`ALETHA_GATE_JUDGE`) the branch prefix comes
from the judge's policy, so the judged tree cannot rename its branch out of the check. Exit 0 on
every green line, 1 on a red one; a refusal (no git repository, an unusable policy) is
`receipt check: <reason>` with exit 1.

## Enabling it in a repository

A repository opts in with one row in its protected `.aletha/gate.json`:

```json
{ "id": "delos", "use": "aletha/delos-receipt", "minIsolation": "container" }
```

`minIsolation` is one of `none`, `process`, `container`, `gvisor` or `microvm` (default `none`)
and is refused on any other row. Like every built-in the row is `static` and runs in full under
`--changed`, so the same check runs in `gate run`, `pre-push`, CI's static job and the stop hook.
A repository that wants it only at push time puts its id in `stop.skip`. Since the row lives in
the protected config, an agent cannot lower `minIsolation`. Red, the gate shows the receipt line
and the fix `follow the fix in the receipt line above; for a new receipt run delos run or MCP verify_run, then commit .delos/receipts/<N>.*`. This
repository adds no such row: it runs no Delos and pins no key (#585).

## What it reads, and from where

| Input                          | From                                                  | Read how                                                                                                                                 |
| ------------------------------ | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| receipt                        | `.delos/receipts/<N>.json` in the working tree        | every path part `lstat`ed first; absent is missing; no regular file (a symlink, a directory) or over 16 384 bytes is invalid, never read |
| bundle                         | `.delos/receipts/<N>.bundle.json` in the working tree | the same, cap 33 554 432 bytes                                                                                                           |
| `board.repo`, `protectedPaths` | `.aletha/policy.json` at `refs/remotes/origin/main`   | sized with `git cat-file --batch-check`, at most 1 MiB, must pass `parsePolicy`                                                          |
| key of `keyId` `<o>:<name>`    | `.delos/keys/<o>/<name>.pub` at the same commit       | sized first; absent is missing, no blob or over 16 384 bytes invalid                                                                     |
| current change key             | `branchChangeKey` of the checkout                     | computed only when the rule `stale` is reached                                                                                           |
| CI's repository                | `GITHUB_REPOSITORY`, only with `GITHUB_ACTIONS=true`  | compared with the bundle's `repo` like `board.repo`                                                                                      |

The working-tree files are opened without following a link and judged again by `fstat`, so a file
swapped in after the `lstat` is never read past its cap. The command first drops the variables
`gitEnv` names (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, …) from its own environment, so every
git call, the branch and the change key included, judges the tree it runs in and never the
repository an inherited hook variable names. The check never
fetches. Signatures are checked with `node:crypto` alone: the key must be one SPKI PEM block of the
algorithm's type (`ed25519`, or `ec` on `prime256v1` for `ecdsa-p256-sha256`); ECDSA signatures
are IEEE P1363 `r‖s`, and one with a high `s` (above n/2) is refused.

## Rule order

The first broken rule is the verdict, each with its fix: `base-missing` (`git fetch origin main`),
`receipt-missing`, `receipt-invalid`, `bundle-missing`, `bundle-invalid`, `bundle-hash`,
`receipt-mismatch`, `key-missing` and `key-invalid` (pin the key on main), `signature`, `repo`,
`issue`, `stale`, `verdict`, `isolation` (run `delos run` or MCP `verify_run` again). A missing
base ref is never reported as `key-missing`. A green line names the bundle, the issue, the signing
key (`locally signed` for a `local:` key), the isolation and the report URL as an unsigned link.
Every line is one line: control, bidi and format characters from the receipt or the branch name
are written as `\u{…}`.

## Trust anchors on the base ref

The keys and `board.repo` come from the commit `refs/remotes/origin/main` points at, never from the
branch or its merge base. A branch that brings its own key pair fails `key-missing`; one that
forges an existing `keyId` fails `signature`; a branch on an old `main` does not keep a key that
`main` has removed since (it counts from the checkout's next `git fetch origin`; CI fetches fresh).
`repo` and `issue` count together: a key is not bound to a repository, and a second repository
with the same diff on the same base has the same change key.

Pinning a key must need a human merge, so the base ref's policy must protect the keys: when no
`protectedPaths` pattern of that policy covers `.delos/keys/<origin>/<name>.pub` (matched as
`protectedFiles` matches, case ignored, with both names as placeholders only a wildcard covers),
the check is refused on stderr before any receipt is read, with
`receipt check: .delos/keys/** is not a protected path in .aletha/policy.json on refs/remotes/origin/main. Fix: add ".delos/keys/**" to protectedPaths and merge it`,
exit 1. The branch's own policy is not read, so a branch cannot drop the pattern and pass, and
adding it on the branch helps only once it is merged. An explicit `protectedPaths` pattern is
required even when `agentPaths` already leaves the keys out: that allowlist is matched
case-sensitively and changes for other reasons, so the check fails safe and never consults it (a
probe of placeholder names could not be judged against it anyway). The pure part is
`keysUnprotected` in `packages/core/src/delos-receipt.ts`.

## Honest limits

- A `local:` key proves only that someone with access to its key file signed; an agent on the same
  machine can read that file.
- Locally the base ref is the checkout's `refs/remotes/origin/main`, which an agent with a shell can
  move (`git update-ref`) to a commit with its own key or policy. Locally the check guards against
  mistakes, not against a deceiving agent; the pin holds only where the base is fetched fresh and
  out of the agent's reach, in CI.
- The parent folders `.delos/` and `.delos/receipts/` are checked with `lstat` before the file is
  opened; one swapped for a symlink in between is followed. Only the file itself is opened without
  following a link. Whoever can swap folders in the working tree while the check runs can also
  write the receipt, so this gives no more than writing it does; the file's cap still holds.
- A repository that wants evidence an agent cannot produce pins only instance keys and sets
  `minIsolation`.
- A policy changed after `aletha init` keeps its own list under `aletha update`, so a repository
  initialized before `aletha init` protected `.delos/keys/**` (#884) adds it to `protectedPaths` in
  `.aletha/policy.json` itself; until then the check refuses, naming that fix.
