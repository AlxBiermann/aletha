## Summary

The ticket asked for the contract a framework verifier package fulfils (#273) and for the
architecture text that describes those packages. `@aletha/core` now exports the type `Verifier`,
the schema `verifierSchema` and the function `verifierReferences`, which turns the bundled
verifiers into the generator's `references/<id>.md` files or refuses them with one line per
problem. No package and no CLI code uses it yet: #879 installs the references, #880 adds the first
package. Nothing changes for a user of the CLI.

## Changes

- `packages/core/src/verifier.ts`: `Verifier` (`id` is a detected stack other than `node` and `vite-react`, `reference` is the reference text), `verifierSchema` (strict: `id` one of those stacks; `reference` opens with a `# <title>` line and ends in exactly one newline) and `verifierReferences(verifiers, taken)`, exported from the `core` entry. A stack added to `init-detect` is a type error in `verifier.ts` until its id list names it.
- `verifierReferences` returns the files sorted by path, or refuses in verifier order: `verifier <id>: <key>: <message>` from the schema, `verifier <id> is listed twice`, and `verifier <id>: references/<id>.md is also a file of the generator template`.
- `docs/architecture/verify-skill.md` gains the section "Verifier packages (#273)" with the decisions of #273's comment; "References by rule" says framework references move into those packages while `web.md` and `no-driver.md` stay in the template.
- `docs/architecture/principles.md` (principle 5), `packages.md` (diagram, an import bullet, the `verifier-pure` rule row for #880) and `module-map.md` (Verify row) name `@aletha/verify-<stack>`.
- `docs/architecture/stack-packs.md` "Packaging": a framework's ESLint preset stays in `@aletha/eslint-plugin`, since ESLint loads `eslint-plugin-aletha` and never the CLI bundle; the verifier bullet links "Verifier packages". "Until #273 decides" is gone.

## After merge

none

## Risks and deviations

- P5's command changed openly from `! grep -L '@aletha/verify-' <files>` to `ls <files> >/dev/null && test -z "$(grep -L '@aletha/verify-' <files>)"`. Same claim, no file lacks the name, but BSD grep's `-L` exits 0 whether or not it lists a file, so the frozen command failed on macOS although every file names the packages; the `ls` makes a missing file fail too.
- The Goal changed openly after the review: the id excludes `vite-react` as well as `node` and is checked against that list of stacks instead of a kebab-case pattern (#273: Vite/React gets no package), and the `packages.md` bullet no longer promises that only `cli` imports a verifier package, since #880's rule limits only what a verifier package imports.
- The `verifier-pure` row in `packages.md` describes a rule that `.dependency-cruiser.cjs` does not hold yet: it comes with the first verifier package (#880), as the ticket says.

## Untested until merge

none
