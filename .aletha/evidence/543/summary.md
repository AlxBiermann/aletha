## Summary

After every `node tools/gate/checks/ratchet.mjs update` the gate's `format` check was red until someone ran Prettier on `.aletha/baseline.json` by hand, and `update` rewrote the file even when nothing changed. The baseline is machine-written, so it now joins `.prettierignore`, and the committed baseline is rewritten once in the form `update` writes. After this change `update` on an unchanged tree changes no byte, and a lowering needs no hand step.

## Changes

- `.prettierignore` gets one line `.aletha/baseline.json`; Prettier neither formats nor judges the baseline any more. Every other JSON file under `.aletha/` is still judged (P3: a minified `.aletha/policy.json` still turns `format` red).
- `.aletha/baseline.json` is rewritten once by `node tools/gate/checks/ratchet.mjs update` (only `"cleared"` changes from one line to three); its data is the same. Checked with `node -e 'const a=JSON.parse(require("fs").readFileSync("/tmp/543-old-baseline.json","utf8")),b=JSON.parse(require("fs").readFileSync(".aletha/baseline.json","utf8"));require("assert").deepStrictEqual(b,a);console.log("same data")'` after `git show HEAD:.aletha/baseline.json > /tmp/543-old-baseline.json`, which printed `same data`. The gate's `ratchet` check, which compares with `refs/remotes/origin/main:.aletha/baseline.json` as parsed JSON, is green.
- `docs/architecture/ratchet.md` says the baseline is machine-written and not formatted by Prettier.
- The ratchet feature map no longer teaches running `prettier --write` after `update`; it says a repository whose Prettier checks JSON lists the baseline in `.prettierignore`.

## After merge

none

## Risks and deviations

- `.aletha/baseline.json` is now outside `format`: a hand edit that breaks its layout is no longer red there. Its JSON is still parsed by the `ratchet` check, and `update` rewrites it into the canonical text.
- In P1 and P2, `pnpm exec prettier --check .aletha/baseline.json` passes because Prettier skips an ignored file, not because the text has Prettier's layout.
- The ticket's Scope gained one line before `start`: `.agents/skills/verify-aletha/features/ratchet.md`, the only place that taught the hand step (the `grep -rn prettier` over `docs/architecture/ratchet.md`, `.agents/skills`, `AGENTS.md`, `tools/gate/checks/ratchet.mjs`, `.aletha/gate.json` and `tools/gate/run.mjs` found no other). Neither the ratchet's own messages nor the vendored bundle's ratchet text mention Prettier.
- The other machine-written files: the evidence records are ignored by the existing line `.aletha/evidence` in `.prettierignore`; `.aletha/corrections.jsonl` is not listed there but Prettier infers no parser for `.jsonl` and skips it (`pnpm exec prettier --file-info .aletha/corrections.jsonl` prints `"inferredParser": null`). `.aletha/policy.json` and `.aletha/gate.json` are hand-written and stay judged. ESLint does not lint JSON here: `eslint.config.js` only has `files` globs for JS and TS.

## Untested until merge

none
