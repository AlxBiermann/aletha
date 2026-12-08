## Summary

`aletha evidence artifacts` registered a file whose printed path lay inside `.aletha/evidence/`,
the folder that holds a ticket's record and the transcripts the proofs are judged by. It now
refuses such a path, after normalising (`./.aletha//evidence/…`) and in any letter case, with
one line that names the evidence folder and tells the proof to write under
`.aletha/.cache/drive/` (the `aletha drive web` default) or another folder.

## Changes

- `evidence artifacts` refuses a printed path inside `.aletha/evidence/`, exit 1, `evidence.json`
  unchanged; a path that reaches the folder only through `..` keeps its `..` refusal.
- A printed path that reaches `.aletha/evidence/` through a symlinked directory (for example
  `media/ev` → `../.aletha/evidence/media`, or a link to `.aletha`) is refused once the file is
  found, by its real path; `evidence page` refuses such a stored path too.
- A path under `.aletha/.cache/drive/` or a look-alike such as `.aletha/evidence-media/` is still
  registered.
- `docs/architecture/evidence.md` lists the path refusals; the `evidence` feature map and its
  driver show both new ones.

## After merge

none

## Risks and deviations

- Scope grew in review by `packages/cli/src/evidence/artifacts.ts`, `packages/core/src/evidence-page.ts`,
  `packages/core/src/index.ts` and two CLI test files, to catch the symlinked-directory route
  (noted in the issue's Scope).

## Untested until merge

none
