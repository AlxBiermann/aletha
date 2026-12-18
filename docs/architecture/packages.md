# Packages and dependency rules

```text
@aletha/core  <-  @aletha/cli
@aletha/core  <-  @aletha/eslint-plugin
@aletha/core  <-  @aletha/verify-<stack>  <-  @aletha/cli
```

- `core` is pure: no Node builtins, no npm dependency except `zod`, no imports from sibling
  packages. Schemas and logic live here; IO lives in the calling package.
- Packages import each other only through their entry, `packages/<name>/src/index.ts`.
- Inside `cli`, a module is reachable from other modules only through `src/<module>/index.ts`.
- A verifier package `@aletha/verify-<stack>` (#273) imports only its own non-test `src` files and
  the `core` entry.
- GitHub network code lives in `cli/src/github`: the GitHub client and its token lookup, which every
  command that talks to GitHub reaches through that module's entry, passing in Node's `fetch`. The
  steps around the client that the snapshot commands (`metrics fetch`, `correct fetch`) share live
  there too (`snapshot-fetch.ts`, #110): the option checks in their order before the token is
  read, `--repo` from the `origin` remote, the default `--out` at the repository root, and the
  write through a temp file. They add no host or token rule of their own.
- Only `cli/src/decide` calls System One. `decide(policy, env, { state, questions })` from
  `@aletha/cli` returns advice or a skip, never a gate verdict. Without `decisionModel` it does
  no IO. Only `typesafe` reads `env.TYPESAFE_API_KEY`, for `https://api.typesafe.ai/v1/systemone`.
  Local requests go directly to numeric loopback, without DNS, proxy or credentials. Neither
  provider follows redirects. Gate, ratchet and map cannot reach the client, even indirectly
  through a helper or the CLI package entry. Use literal import targets in those dependency
  chains: a computed or wrapped dynamic import, an encoded URL or a separate module loader
  can hide an edge from dependency-cruiser. Tests can load Stage 0 tools by file URL with
  explicit `tools/` paths. Keep repository helpers in `packages/` or `fixtures/` where the
  rule checks their imports. Node builtins and installed dependencies stay external.
- `eslint-plugin` runs inside ESLint, wherever ESLint runs, and reaches the gate only as a bundle
  of `pnpm promote` (#170): its source (tests excepted) imports only its own non-test `src` files,
  its `package.json`, `core` through its entry, and `eslint` with `import type`; no Node builtin,
  no npm package, no test or other file. dependency-cruiser treats `import { type X }` and
  `export { type X } from` as type-only although they load `eslint` at run time, so a plugin test
  holds the sources to `import type`.
- `tools/` never imports from `packages/`; Stage 1 reaches the gate as the promoted bundle.
- No circular dependencies.

The rules live in `.dependency-cruiser.cjs` and run as `gate:boundaries`. Every new package or
module boundary comes with its rule in the same PR.

| Rule                     | Forbids                                                                                                                                                     |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `no-circular`            | any dependency cycle                                                                                                                                        |
| `core-is-pure`           | `packages/core/src` importing Node builtins                                                                                                                 |
| `core-only-zod`          | `packages/core/src` (tests excepted) importing any npm package other than `zod`                                                                             |
| `core-tests-only-vitest` | `packages/core/src/**/*.test.ts` importing npm packages other than `zod`, `vitest`                                                                          |
| `core-no-siblings`       | `packages/core/` importing other packages                                                                                                                   |
| `eslint-plugin-pure`     | `packages/eslint-plugin/src` (tests excepted) importing anything but its non-test `src` files, `package.json`, the `core` entry, and `eslint` type-only     |
| `package-entry-only`     | importing another package's files other than its `src/index.ts`                                                                                             |
| `cli-module-entry`       | `packages/cli/src` importing another module's files other than its `index.ts`                                                                               |
| `decision-isolation`     | `cli/src/gate`, `ratchet` or `map` reaching any file in `cli/src/decide`, directly or transitively                                                          |
| `tools-standalone`       | `tools/` importing from `packages/`                                                                                                                         |
| `verifier-pure`          | `packages/verify-*/src` (tests excepted) importing anything but its non-test `src` files and the `core` entry; comes with the first verifier package (#880) |
