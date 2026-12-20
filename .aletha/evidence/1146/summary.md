## Summary

Merge this to give `aletha verify install`, `aletha init` and `aletha update` an Angular reference:
every generator install now also holds `references/angular.md`, from the new private package
`@aletha/verify-angular`. The ticket asked for it in the shape of #882, with the text written from
#820's run on the Angular fixture, because no template file existed to move. The generator skill,
the fixture, #820's generated skill and its three records are unchanged. The PR waits for you: the
root lockfile and the new package's `tsconfig.json` are protected.

## Changes

- New package `packages/verify-angular/`: its entry exports `verifier` with `id: "angular"`, and
  the reference teaches what differs from `web.md`: the Node.js version the CLI accepts,
  `NG_CLI_ANALYTICS=false` for every `ng` and every fix, the repository's build and no assumed
  preview script, serving the configured browser output through the runner on `127.0.0.1` at port
  0 with JavaScript and CSS types, a read-only `doctor`, cleanup, and which points were the
  fixture's and no default of Angular.
- `@aletha/cli` depends on the package and lists it once in `VERIFIERS`; `pnpm-lock.yaml` gained
  the two workspace links by `pnpm install --offline --no-frozen-lockfile`, nothing else.
- Every install writes 8 files instead of 7, whatever the root holds: no filter, option or policy
  key. `GENERATOR_FILES`, the hand-written list `init`, `update` and the `update` drive are held
  to, names the new path.
- New tests: a real install into an empty root and into one with Electron, Angular and a Maven
  manifest gives the same files, compared with that list, the three packages' own bytes and the
  template's bytes; a template that also holds `references/angular.md`, and the Angular entry
  listed twice, are refused with nothing written. The names in `references/` are read from that
  one list too, which must name `references/angular.md` and the other two packages' files.
- `docs/architecture/verify-skill.md` and the `verify-install` feature map name the package and
  #820; the map was driven again.
- The `update` feature map states the counts of its drive as they are with Angular: eight
  generator files and `update: 14 current`; the drive was run again.

## After merge

none

## Risks and deviations

- The ticket links #820's notes as a comment on #274. `node tools/ticket.mjs answers 274` prints
  only your comments, so I could not read that comment. I wrote the reference from what the
  repository holds of that run: the generated skill under
  `fixtures/verify-generated/angular/verify-reference-app/`, `.aletha/evidence/820/summary.md`,
  the Angular bullets of `docs/architecture/reference-fixtures.md` and the ticket's own list.
  Please compare the reference with the comment if it holds a point the ticket does not name.
- The reference states two things about browsers that no run here measured: a module script runs
  only when served as JavaScript, and a stylesheet applies only when served as CSS. Both are why
  the measured server sends the two types, and the reference's last section says they were not
  measured.
- `docs/architecture/reference-fixtures.md` still says the generator found the Angular recipe
  "without an Angular reference". That is the history of #820 and the file is outside this
  ticket's Scope, so it stays.
- No baseline count changed.
- Second ship. After the first one, `main` gained `references/python.md` in the generator
  template (#1174), and the install test of this branch failed in CI on the merged tree: it
  compared `references/` with a second list written by hand, which did not know the new file.
  The test now takes the names from `GENERATOR_FILES`; no production code changed for this.
- Scope gained `.agents/skills/verify-aletha/features/update.md` after `start`: the map said
  "seven generator files" and `update: 13 current`, one short each once this branch adds the
  Angular reference. The first ship had left the same two numbers one short.

## Untested until merge

- No agent has yet run the interview with the new reference on an Angular repository: #820's
  skill was generated before the reference existed, and this ticket runs no Angular install,
  browser drive or model call.
