## Summary

The ticket asked for a CLI command that writes the starting folder of a verification skill, so that every repo Aletha sets up gets the same `features/README.md`: the format and "Adding a feature", no hand-kept list of features. `aletha verify new demo` now writes `.agents/skills/verify-demo/` with `SKILL.md`, `app.mjs`, `features/README.md` and an empty `drivers/`. The folder is a draft on purpose: `aletha verify lint` on it lists what is still to write, and once that is written and a feature is added it passes as a draft and is refused by `--require-verified` until a drive is recorded.

## Changes

- New command `aletha verify new` with the app's name and an optional `--root`: writes the skeleton and prints `created: .agents/skills/verify-demo (3 files)`.
- The skeleton's `SKILL.md` has the six sections, each with one placeholder line, and already names the commands that are the same in every repo.
- The skeleton's `app.mjs` loads, and its `doctor` and `launch` fail with `app.mjs is not written yet: write doctor and launch for this app`.
- The skeleton's `features/README.md` holds the map format, says the folder is the list, names `aletha verify list`, and says only a recorded drive sets `verified`; it has no table and no line per feature.
- Refused with one line and exit 1, nothing written: a name that is not kebab-case or too long, a `--root` that is no folder, a skill folder that exists, a build without the template folder. A write that fails is one line `verify new: cannot write` with the folder and the reason, and what was written until then is removed.
- The template lives in `packages/cli/src/verify-skill/template/verify-app/`; its `app.mjs` is stored as `app.mjs.txt` and written as `app.mjs`.
- New feature map and driver `verify-new` in the `verify-aletha` skill; a section `aletha verify new` in `docs/architecture/verify-skill.md`.

## After merge

none

## Risks and deviations

- The command writes no feature map. The ticket says so (the missing map is one of the lint findings the generator works off); the paragraph on #351 under "What the later tickets build on" in `docs/architecture/verify-skill.md` says it "writes every map with `status: draft`". The ticket allows no change to other paragraphs of that file, so the sentence is still there.
- Criterion P2 was changed before `start`: as written it listed a fresh skeleton, which `aletha verify list` refuses because of its lint findings. It now fills the skeleton in first. P9 and P10 were added before `start`: the filled-in skeleton passes `aletha verify lint` as a draft and is refused by `--require-verified`. The old P9 (the static gate) is P11.
- "Filled in" in P2, P9 and P10 means: the angle brackets of the placeholder lines removed with `sed`, and the fixture skill's map and driver copied in twice. That shows the skeleton's structure keeps the contract; it does not show that a generator writes good text.
- `newCommand` takes the template folder as an optional parameter. Only the test passes one, to show the refusal a build without the template gives.
- The vendored bundle `tools/vendor/aletha.mjs` was not promoted, so it does not know `verify new` yet. After the next promote it will refuse with `no template at` and the bundle's folder, as the ticket describes.
- #371 runs in parallel and also reads a template folder. The reader here is the function `readTemplate` in `new.ts`, not exported; whichever PR merges second should use one reader for both.

## Untested until merge

- The tests and proofs ran on macOS only. The proofs use `sed -i.bak`, `cp` and `grep`, which GNU and BSD both accept in this form; a Linux run has not shown it.
- `verify new` from a promoted bundle: no bundle carries the command yet.
