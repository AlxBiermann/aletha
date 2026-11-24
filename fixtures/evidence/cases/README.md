# Evidence bundle cases

Shared by Stage 0's reader (`tools/lib/evidence-bundle.test.mjs`) and the product's
(`packages/cli/src/evidence/bundle-cases.test.ts`): a case added here is read by both without an
edit.

- A case is one bundle folder: `evidence.json` and the folder entries it needs. Each test copies it
  to `.trellis/evidence/<issue>/` of a temp root and reads it there, as the bundle of its `issue`
  (issue 7 when `issue` is no positive integer).
- `valid/<name>/`: both readers accept it and return `evidence.json` unchanged.
- `invalid/<key.path>--<defect>/`: both readers reject it, and every message names `<key.path>`:
  a key path of `evidence.json` (`runs.0.claim`; `bundle` for the whole document) or the folder
  entry at fault (`notes.md`, `P1.txt`).
- `invalid/<key.path>--<defect>--core-only/`: the product rejects it naming `<key.path>`, Stage 0
  accepts it. The deliberate difference: a key Stage 0 does not know (an unknown key, and
  `artifacts` with everything in it) is an error in the product and ignored by Stage 0, so a
  misspelt `expectOutput` fails closed there.

## Skipped

Cases the readers disagree on, until the named ticket fixes the reader that is wrong. Both tests
leave out each case listed here as a bullet starting with `` `<valid|invalid>/<name>` ``.

- `invalid/runs.0.exitCode--unsafe-integer` (#419): Stage 0 accepts an `exitCode` of 2^53, the
  product's schema refuses it; Stage 0 is to check it as a safe integer.
