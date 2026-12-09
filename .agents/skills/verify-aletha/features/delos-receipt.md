---
covers:
  - "packages/core/src/delos-receipt*"
  - "packages/cli/src/receipt/**"
  - "fixtures/delos-receipt/**"
last_verified: 2026-12-09
status: verified
---

# delos receipt

## Sub-features

- **Branch rule** (#875, `docs/architecture/delos-receipt.md`): `aletha receipt check` judges the
  ticket branch `<branchPrefix><N>-…` checked out in the tree it runs in, by the rule of
  `evidence check` (`ticketBranch`, `judgeRoot` of `packages/cli/src/evidence/`). Off a ticket
  branch it prints `receipt ok: branch "<b>" is not <prefix><N>-…`, inside a proof run
  (`ALETHA_EVIDENCE_RUN`) `receipt ok: inside an evidence run`, both exit 0. Under the gate
  (`ALETHA_GATE_JUDGE`) the prefix is the judge's policy's. It first drops the `gitEnv` variables
  (`GIT_DIR`, `GIT_WORK_TREE`, …) from its environment, so git always sees the tree it runs in. A
  refusal (no git repository, an unusable policy) is `receipt check: <reason>`, exit 1.
- **Files and caps**: the receipt `.delos/receipts/<N>.json` (at most 16 384 bytes) and the bundle
  `.delos/receipts/<N>.bundle.json` (at most 33 554 432 bytes) come from the working tree, every
  path part `lstat`ed first and the file opened without following a link: absent is `-missing`; a
  symlink, a directory or a file over its cap is `-invalid` and never read. Both files sit outside
  the change key (`.delos/receipts/` is excluded like `.aletha/evidence/`).
- **Trust anchors on the base ref**: `board.repo` of `.aletha/policy.json` and the public key of
  `keyId` `<origin>:<name>` (`.delos/keys/<origin>/<name>.pub`, at most 16 384 bytes, one SPKI PEM
  block of the signature's algorithm, Ed25519 or P-256) are read at the commit
  `refs/remotes/origin/main` points at, never from the branch: a key the branch pins for itself is
  `key-missing`. Signatures are checked with `node:crypto` alone over the canonical bundle (keys
  sorted at every depth) whose `signature` is `{ alg, keyId }`.
- **Rule order**: the first broken rule is the verdict: `base-missing`, `receipt-missing`,
  `receipt-invalid`, `bundle-missing`, `bundle-invalid`, `bundle-hash` (the bundle's canonical
  sha256 is not the receipt's `bundleSha256`), `receipt-mismatch`, `key-missing`, `key-invalid`,
  `signature`, `repo`, `issue`, `stale` (the bundle's `changeHash` is not the branch's change key
  now, the key `aletha evidence run` records), `verdict`, `isolation` (below
  `--min-isolation <level>`, default `none`; levels `none`, `process`, `container`, `gvisor`,
  `microvm`). A missing base ref is never reported as `key-missing`. Pure rules in
  `packages/core/src/delos-receipt.ts` (`checkReceipt`); files, git and crypto in
  `packages/cli/src/receipt/`.
- **Report lines**: one line, exit 0 on green, 1 on red. Green:
  `receipt ok: <bundle id> for #<N>, locally signed (local:<name>)` (`signed by <keyId>` for
  another origin) `, isolation <level>; unsigned link <reportUrl>`. Red:
  `receipt <rule>: <detail>; fix: <fix>`, the fix `` `git fetch origin main` `` for
  `base-missing`, pinning the key on main for `key-missing` and `key-invalid`, else
  ``run `delos run` or MCP `verify_run` again``. Control, bidi and format characters a line
  quotes are written as `\u{…}`.
- **CI repo binding**: with `GITHUB_ACTIONS=true` the bundle's `repo` must also be
  `GITHUB_REPOSITORY`, compared ASCII case-insensitively like `board.repo` (rule `repo`).
- Delos's own cases under `fixtures/delos-receipt/` (copied from the commit `source.json` names)
  are judged by `packages/cli/src/receipt/cases.test.ts`; the drive's repo lives under
  `fixtures/delos-receipt/repo/`.

## How to get to it (user POV)

On a ticket branch with a Delos receipt in `.delos/receipts/`, run `aletha receipt check` (with
`--min-isolation container` to demand at least a container run); the gate's built-in
`aletha/delos-receipt` runs it. During development the command is
`node packages/cli/src/bin.ts receipt check`. A user sees one `receipt ok: …` line or one
`receipt <rule>: …; fix: …` line.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs delos-receipt`. It copies
`fixtures/delos-receipt/repo/` (a policy with `branchPrefix: "bot/"` and `board.repo`
`example/app`, and `src/app.js`), makes a fresh Ed25519 key pair with `node:crypto`, writes its
public half to `.delos/keys/local/drive.pub`, commits everything on `main` and sets
`refs/remotes/origin/main` there. Every check is asserted by its exact output and exit code:

- on `feature`: `receipt ok: branch "feature" is not bot/<N>-…`, exit 0;
- on `bot/1-probe` after a committed edit of `src/app.js`, before any receipt: `receipt-missing`;
- then `aletha evidence run P1 … -- true` records the change key, and the driver signs a bundle of
  a passing container run of #1 over that `changeHash` (its own canonical form, written from the
  spec) and writes the receipt: green, naming `locally signed (local:drive)` and
  `isolation container`; green with `--min-isolation container`, `isolation` with
  `--min-isolation microvm`;
- the bundle edited after signing (`proofs` to `fail`): `bundle-hash`; the receipt replaced by a
  symlink to the bundle: `receipt-invalid` naming `is not a regular file`; restored: green;
- `refs/remotes/origin/main` deleted: `base-missing` with `` `git fetch origin main` ``; restored,
  then an uncommitted edit of `src/app.js`: `stale`; undone: green again;
- a second key pair the branch commits as `.delos/keys/local/branch.pub` signs a receipt over a
  newly recorded change key: `key-missing` naming that path on `refs/remotes/origin/main`.

The driver takes `ALETHA_EVIDENCE_RUN` and `ALETHA_GATE_JUDGE` out of the CLI's environment, since
the proof that drives it is itself a proof run.

## Gotchas

- The check never fetches: it judges the `refs/remotes/origin/main` the checkout has. Locally an
  agent with a shell can move that ref (`git update-ref`) to a commit with its own key or policy,
  so the pin holds only where the base is fetched fresh and out of the agent's reach, in CI.
- `GITHUB_ACTIONS` and `GITHUB_REPOSITORY` turn on the CI repo binding; the drive's environment
  drops `GITHUB_ACTIONS`, so the binding is driven only by `packages/cli/src/receipt/check.test.ts`.
- The fixture's `branchPrefix` must differ from this repo's, or the drive could not tell that the
  CLI reads it; the driver checks that.
