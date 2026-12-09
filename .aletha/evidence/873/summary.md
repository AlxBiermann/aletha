## Summary

The ticket asked for the pure part of the Delos receipt check (#585), written only from the Delos spec (`docs/architecture/receipt.md` and two sections of `contracts.md` at AlxBiermann/delos `b6b1596`). `@aletha/core` now has the receipt and bundle schemas, their canonical form, `checkReceipt`, which returns the first broken rule in the spec's order, and `receiptReport`, which prints the gate's line. Nothing runs it yet: the CLI ticket adds the Node crypto adapter, reads the files and wires it into the gate. Nothing changes for a user of the repo until then.

## Changes

- `delosReceiptSchema` and `delosBundleSchema` (zod, strict at every level, `schema: 1`) accept the spec's example and refuse unknown fields, another schema version and every malformed format the spec names.
- `canonicalJson` writes a value with keys sorted by UTF-16 code units at every depth and arrays in order; for the spec's example it gives Delos's vector byte for byte.
- `checkReceipt(input, crypto)` checks the 15 rules from `base-missing` to `isolation` in the spec's order. It calls `currentChangeHash` only when it reaches `stale`. Node crypto comes in through a port (`sha256`, `keyFits`, `verify`), so `core` stays pure.
- `receiptReport` prints a current receipt as the spec's example line (`locally signed (<keyId>)` for a `local:` key, `signed by <keyId>` otherwise), and a broken one as `receipt <rule>: <what broke>; fix: <fix>`. The line is always one line: control, line-separator, bidi and other format characters (a detail can quote a key name from the receipt) are written as `\u{…}`.
- The unsigned `reportUrl` is refused when it holds control, line-separator or bidi characters, so it cannot rewrite the gate's line in a terminal or hide another link (OSC-8). The green line shows it as the URL parser normalizes it.
- `@aletha/core` exports these, their types and `DELOS_FILE_CAPS` (the byte caps 16 384, 33 554 432, 16 384), so the CLI adapter can stop reading at the cap.

## After merge

none

## Risks and deviations

- The schemas also enforce rules the spec states but the ticket does not list: `run.isolation` is `none` exactly when `run.backend` is `none`, such a push has `readyMs: null` and no `baseImage`, `files` never lists `bundle.json`, `baseImage` is `<name>@sha256:<64 hex>` or `sha256:<64 hex>` (at most 512 characters), `backend` and `region` match `[a-z][a-z0-9-]{0,31}`, `role` is one of the spec's ten roles, and `createdAt` may have fractional seconds.
- Where the spec names only the concept, I chose the format. A ULID starts with `0`–`7` (the largest 48-bit time) and uses Crockford digits in upper case. `signature.value` is 88 base64 characters, and the last one before `==` carries only 4 bits, as 64 bytes need. `featureMap.app` is a lowercase name like `backend` (`[a-z][a-z0-9-]{0,31}`).
- The ticket and the spec disagree on `repo` and file paths; the spec wins. The ticket's Goal reads `repo` like `board.repo` in `policy.ts` and a path as "without `..` or empty segments". The spec instead names Delos's value objects `RepoSlug` and `RelativePosixPath` without spelling them out. From the review, both follow Delos's own definitions at `b6b1596` (`packages/contracts/src/primitives/`), which are stricter. `repo` must be a GitHub `<owner>/<name>` (owner up to 39 letters, digits and single dashes, name up to 100 of `[A-Za-z0-9._-]`, not `.` or `..`). A path has no leading `/`, `~` or drive letter, no backslash, no control, line-separator or bidi character, and no blank, `.` or `..` segment. Nothing is imported from Delos.
- From the review: a `reportUrl` with a control, line-separator or bidi character (a newline, say) is refused as `receipt-invalid`, though Delos's own receipt schema accepts it. An edited receipt could otherwise use one to rewrite the gate's line or disguise the link. The green line also prints the URL parser's normalized `href`, not the receipt's text as written; the path check is unchanged.
- The ticket names the fixes for some rules only. For the rest I chose: `key-invalid` says to pin an SPKI PEM key of the signature's algorithm, and `signature`, `repo` and `issue` say to run `delos run` or MCP `verify_run` again.
- The ECDSA low-`s` check belongs to the crypto port's `verify`, as its doc comment says: it is part of checking the signature, which core leaves to `node:crypto`.
- The `base-missing` and `key-missing` details name the base ref by `DEFAULT_BASE` (`refs/remotes/origin/main`).
- `DELOS_FILE_CAPS` is exported in addition to the names in the ticket's Scope line for `index.ts`.

## Untested until merge

- The 34 cases and the schema cases of Delos's `fixtures/receipt/` with real `node:crypto`: a throwaway script outside the repo judged every one of them as its `expect` says, and the canonical form matched both vectors. No proof captures this; the CLI ticket runs these cases.
