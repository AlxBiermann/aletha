## Summary

The ticket asked `aletha init` to record what it writes from a template in `.aletha/installed.json`, so that a later `aletha update` (#744, #745) can tell a file nobody touched from one a person changed. `init` now writes that manifest as its last path: the run's inputs and the SHA-256 of every templated file it created. A second run on an unchanged repository keeps the manifest byte for byte, as it keeps every other file.

## Changes

- `init` reports `.aletha/installed.json` last, after `.gitignore`, as `created`, `updated` or `kept`; a full setup now reports `13 created`, and a second run `0 created, 0 updated, 13 kept`.
- The manifest's `inputs` hold `--cli`, the harnesses of an existing manifest together with this run's (`init --harness claude,cursor` on a `claude` setup records both, `updated`), and the run's repository, else the recorded one.
- Its `files` gain `{written, rendered}` hashes (`sha256:` plus the hex digest of the bytes) for each templated path the run creates: every file of the generator skill, `.aletha/policy.json`, `.aletha/gate.json`, `eslint.config.ratchet.mjs`, `.github/workflows/aletha.yml`, `AGENTS.md`. Earlier entries stay; kept files, hook files, `.claude/skills`, `.aletha/corrections.jsonl` and `.gitignore` get none. The text has no time stamp.
- An existing manifest that is not JSON or that the reader refuses (for example a hash `md5:…`) stops the run: `init: .aletha/installed.json: <issue>; correct the file or move it away, then run again`, then `init: nothing was written`.
- `aletha verify install` gained a sibling export, `generatorTemplate`, so `init` hashes the generator's files from the same template it copies, before the first write.
- `docs/architecture/init.md`, the `init` feature map and its driver describe and check the manifest.

## After merge

none

## Risks and deviations

- The initial policy does not protect `.aletha/installed.json` (as the ticket says): it only decides what `update` overwrites, and the files it names that matter are protected themselves.
- A manifest someone reformatted by hand but that reads the same is rewritten in the canonical form on the next run and reported `updated`.
- The CLI's `sha256` helper in `packages/cli/src/hook/fingerprint.ts` is not reachable from `init` (module boundary, `hook/index.ts` is outside Scope) and hashes text only; the manifest hashes the bytes with `node:crypto` directly.
- A run that stops partway (a write fails after others succeeded) writes no manifest, so the templated files it created stay unrecorded: the next run keeps them and records none. Only `update` adopting a file that equals the current rendering (#745) records them later; `docs/architecture/init.md` says so.

## Untested until merge

none
