---
covers:
  - "packages/core/src/init-detect*"
  - "packages/cli/src/init/index.ts"
  - "packages/cli/src/init/detect*"
  - "fixtures/init/detect/**"
last_verified: 2026-11-25
status: verified
---

# init detect

## Sub-features

- Names what `aletha init` starts from, five lines in a fixed order, each value followed in brackets
  by the fact it rests on: `stack`, `package manager`, `typescript`, `harness`, `ci`. A value
  without a fact is bare: `typescript: no`, `harness: none`, `ci: none`. Exit 0. It writes nothing.
- `stack`, rows checked in order: `electron` (a dependency `electron`), `next` (a dependency
  `next`), `vite-react` (dependencies `vite` and `react`), else `node`, which says that none of them
  was found. `dependencies` and `devDependencies` count, no other list.
- `package manager`: the `packageManager` field of `package.json` decides (`pnpm@11.25.0` gives
  `pnpm`), also over lockfiles; without the field the root's lockfile (`pnpm-lock.yaml`;
  `package-lock.json` or `npm-shrinkwrap.json`; `yarn.lock`; `bun.lock` or `bun.lockb`); without
  both `npm`, which says so.
- `typescript`: `yes` for a dependency `typescript` or a root `tsconfig.json`.
- `harness`: every harness the root shows, by name: `claude` (`.claude` or `CLAUDE.md`), `codex`
  (`.codex`), `cursor` (`.cursor` or `.cursorrules`), `omp` (`.omp`), then the entry found for each
  in the same order. Names match exactly, case included.
- `ci`: `github-actions` with the first `.yml` or `.yaml` file of `.github/workflows/` by name, else
  `gitlab-ci` for a root `.gitlab-ci.yml`, else `none`.
- Refusals, one line `init detect:` each naming its fix, exit 1: no `package.json` at the root; a
  `package.json` that is a symlink or a folder, is not JSON, is no JSON object, or holds
  `packageManager`, `dependencies` or `devDependencies` of the wrong type; lockfiles of two or more
  managers without the field (it names each file with its manager, and the field); a
  `packageManager` value of a manager other than pnpm, npm, yarn and bun; a `--root` that is no
  folder.
- Only the root counts: a monorepo root is read as its own manifest says, and its workspace packages
  are not looked at.
- It lists the root and `.github/workflows` and reads `package.json`, nothing else. No symlink below
  the root is followed: a link in place of `.github` or `workflows` shows no CI, and only regular
  files count as workflow files. The root itself may be a link to a folder.

## How to get to it (user POV)

In the repository's root run `aletha init detect`, or from elsewhere
`aletha init detect --root path/to/repo`. During development the command is
`node packages/cli/src/bin.ts init detect`. A user sees the five lines, or one `init detect:` line
per problem.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs init-detect`. It copies each reference
fixture under `fixtures/reference/` without its install and build output (`node_modules`, `dist`,
`.next`) and asserts the exact five lines, the package manager line built from the fixture's own
`packageManager` field. In a copy of `fixtures/init/detect/harnesses/` it asserts the four
harnesses, the workflow file and `npm (package-lock.json)`, and that the run left the folder's file
list unchanged. In a copy of `fixtures/init/detect/two-lockfiles/` it asserts the refusal, then
writes a `packageManager` field for yarn and a `typescript` dependency and asserts the accepted
output, then a field naming `deno` and asserts that refusal. Last, in an empty temp folder: the
refusal without `package.json`, a `--root` that does not exist, and a `package.json` that is a
symlink to a manifest.

## Gotchas

- The reference fixtures carry a `pnpm-workspace.yaml` and no workspace packages; detection reads
  neither that file nor a `workspaces` key, so a real monorepo root with its framework in a
  workspace package prints `stack: node`.
- `yarn` in the table `PACKAGE_MANAGERS` (`packages/core/src/init-detect.ts`) is Yarn 2 and later
  (`yarn install --immutable --mode=skip-build`); Yarn 1 does not know these flags, and `yarn.lock`
  alone does not tell the two apart.
- The harness names are those of `aletha hook stop --harness` (`packages/cli/src/hook/codecs.ts`);
  the two lists are kept in step by hand, since a module of `cli` is reached only through its
  `index.ts` and core cannot import `cli`.
- The fixtures under `fixtures/init/detect/` hold no protected name: the `CLAUDE.md`,
  `pnpm-lock.yaml` and `tsconfig.json` cases are in `packages/core/src/init-detect.test.ts` with
  inline data, and the symlink cases in `packages/cli/src/init/detect.test.ts` in temp folders.
- A fact names one entry per value: with `.claude` and `CLAUDE.md` both there, the line shows
  `.claude`, the first of the row.
