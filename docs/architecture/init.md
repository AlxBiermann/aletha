# `aletha init` (J1)

J1 step 1 of the PRD: the tech lead runs `aletha init` in a repository, and Aletha recognises stack,
package manager, harness and CI; step 2: it puts the skills, the hooks and the first policy there.
`init` has no model and installs nothing: it never changes a manifest or a lockfile (#24).

## What it is made of

- **Detection** (#461): `detectRepo` in `packages/core/src/init-detect.ts` decides what the
  repository is from facts the caller read at its root; `packages/cli/src/init/detect.ts` reads
  them; `aletha init detect` prints the result. This section describes it.
- **Planners in core**, not built yet: #24 plans one pure function per file `init` writes, each
  returning the file's content from plain values and reading and writing nothing. The names are
  #24's and may change with their tickets: the stop-hook file of each harness (`planStopHook`,
  #462), the first `.aletha/policy.json` (`initialPolicy`, #463), the first `.aletha/gate.json` with
  the guardrail presets in baseline mode (`initialGateConfig`, `ratchetEslintConfig`, #464), and the
  gate workflow (`renderGateWorkflow`, #466).
- **The wiring**, not built yet (#468): `aletha init` itself. #24 plans it as the only part that
  writes: it detects, plans every file before it writes the first, and never overwrites what a
  repository already has (hook files are merged, other existing files are kept).

The CLI module is `packages/cli/src/init/`, reached through its `index.ts` (`initCommand()`); each
part keeps its own files there and its own module `init-*.ts` in core, so the parts change no file
in common.

## Detection

`detectRepo(facts)` is pure. `facts` holds the names of the root's entries (whatever their kind),
the names of the regular files in `.github/workflows/`, and the parsed `package.json` or null. It
returns the detection or the problems. Every rule is a table in `init-detect.ts`, one row per
answer, checked in order; every value carries the fact it rests on, in the words `init detect`
prints in brackets.

| Value            | Rows, in order                                                                                                                                                                                                     | Otherwise                           |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------- |
| `stack`          | `electron`: a dependency `electron`. `next`: a dependency `next`. `vite-react`: dependencies `vite` and `react`. `dependencies` and `devDependencies` count, no other list.                                        | `node`, saying that none was found  |
| `packageManager` | The `packageManager` field of `package.json`: the name before `@`. Without the field, the root's lockfile: `pnpm-lock.yaml`; `package-lock.json` or `npm-shrinkwrap.json`; `yarn.lock`; `bun.lock` or `bun.lockb`. | `npm`, saying that neither is there |
| `typescript`     | A dependency `typescript`, then a root `tsconfig.json`.                                                                                                                                                            | no                                  |
| `harnesses`      | By name, every one found: `claude` (`.claude` or `CLAUDE.md`), `codex` (`.codex`), `cursor` (`.cursor` or `.cursorrules`), `omp` (`.omp`). The names are those of `aletha hook stop --harness`.                    | an empty list, no problem           |
| `ci`             | `github-actions`: the first `.yml` or `.yaml` file of `.github/workflows/` by name. `gitlab-ci`: a root `.gitlab-ci.yml`; the PRD supports GitLab from GA, so it is named and nothing is written for it.           | `none`                              |

`PACKAGE_MANAGERS` is the package manager table, exported for the planners. Per manager it holds the
lockfiles and what goes into written files: the prefix that runs a package script (`run`), the
prefix that runs an installed binary (`exec`), and the install from the lockfile with lifecycle
scripts off (`install`).

| Manager | `run`      | `exec`      | `install`                                         |
| ------- | ---------- | ----------- | ------------------------------------------------- |
| `pnpm`  | `pnpm run` | `pnpm exec` | `pnpm install --frozen-lockfile --ignore-scripts` |
| `npm`   | `npm run`  | `npx`       | `npm ci --ignore-scripts`                         |
| `yarn`  | `yarn run` | `yarn`      | `yarn install --immutable --mode=skip-build`      |
| `bun`   | `bun run`  | `bunx`      | `bun install --frozen-lockfile --ignore-scripts`  |

The `yarn` row is Yarn 2 and later. Yarn 1 knows neither `--immutable` nor `--mode=skip-build` (its
words are `--frozen-lockfile --ignore-scripts`). The detection keeps the version the
`packageManager` field names (`packageManager.version`, null from a lockfile or a bare name), so a
planner that writes the install command can tell Yarn 1 when the field is there; `yarn.lock` alone
does not tell the two apart, and such a repository gets Yarn 2's words.

### What is refused

What the facts do not decide is a problem, one line naming its fix, never a guess. `init detect`
prints each as `init detect: <problem>` and exits 1.

- No `package.json` at the root: the MVP sets up JavaScript and TypeScript repositories.
- A `package.json` that is no JSON object, whose `dependencies` or `devDependencies` is no object,
  or whose `packageManager` is no string of printable ASCII characters without spaces (one line per
  key; the value is not printed).
- Lockfiles of two or more managers without the `packageManager` field: the line names each file
  with its manager, and the field. With the field the lockfiles are not looked at. Two lockfiles of
  one manager are no problem.
- A `packageManager` value of a manager the table does not know.
- A `.yml` or `.yaml` file in `.github/workflows/` whose name holds a control character, a format
  character (a bidi override, a zero-width character) or a line break: the name would be printed as
  the CI fact. The line shows the name with these characters as `\u{…}` (`onOneLine`).

So no control or format character of a repository reaches the terminal, and nothing a repository
holds adds a line to the output: the facts are fixed names from the tables, the checked
`packageManager` value, or a checked workflow file name.

Decided, with the reason shown: several harnesses are all listed, by name; without a harness entry
the list is empty; with GitHub Actions and GitLab CI both there the answer is `github-actions`, the
first row.

Only the root counts. A monorepo root is read as its own manifest says: a `workspaces` key,
`pnpm-workspace.yaml` and the workspace packages are not read, so a framework that only a workspace
package depends on is not seen and the stack is `node`. The three reference fixtures have a
`pnpm-workspace.yaml` of their own without packages, so that file cannot stand for a monorepo.

### Reading

`readRepoFacts(root)` in `packages/cli/src/init/detect.ts` lists the root and `.github/workflows`
and reads `package.json`; it opens nothing else, runs nothing and needs no install, so a fixture
with its own install is read as a plain folder. It follows no symlink below the root: `.github` and
`workflows` count only as folders, a workflow file only as a regular file, and a `package.json` that
is a symlink or a folder is refused. The root itself may be a link to a folder. Refused here, in the
same form as core's problems: a root that is no folder, a `package.json` that is not JSON (the
parser's message goes through `onOneLine`), and a folder or file the file system does not let it
read (the line names the path and the error code).

## `aletha init detect [--root <dir>]`

Prints exactly five lines and exits 0; `--root` defaults to the working directory. It writes
nothing.

    stack: next (dependency next)
    package manager: pnpm (packageManager pnpm@11.25.0)
    typescript: no
    harness: none
    ci: none

With harnesses and CI: `harness: claude, cursor (.claude, .cursor)`,
`ci: github-actions (.github/workflows/ci.yml)`. Feature map: `init-detect`.
