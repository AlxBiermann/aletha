## Summary

`aletha evidence artifacts` registered a file whose printed path lay inside `.aletha/evidence/`,
the folder that holds a ticket's record and the transcripts the proofs are judged by. It now
refuses such a path, after normalising (`./.aletha//evidence/…`) and in any letter case, with
one line that names the evidence folder and tells the proof to write under
`.aletha/.cache/drive/` (the `aletha drive web` default) or another folder.

## Changes

- `evidence artifacts` refuses a printed path inside `.aletha/evidence/`, exit 1, `evidence.json`
  unchanged; a path that reaches the folder only through `..` keeps its `..` refusal.
- A path under `.aletha/.cache/drive/` or a look-alike such as `.aletha/evidence-media/` is still
  registered.
- `docs/architecture/evidence.md` lists the path refusals; the `evidence` feature map and its
  driver show the new one.

## After merge

none

- The check reads the printed path only: a symlinked directory inside the repository that points
  into `.aletha/evidence/` is not caught by it (no ticket asked for that).
  into `.aletha/evidence/` is not caught by this refusal; a media file there would still make the
  bundle invalid (stray file in the bundle folder).

## Untested until merge

none
