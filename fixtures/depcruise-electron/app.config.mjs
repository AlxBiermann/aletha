// A consumer's dependency-cruiser config with the `electronBoundaries` preset of `@trellis/core`,
// loaded from its `.ts` sources through Node's type stripping, for an electron-vite style layout
// (`src/main/`, `src/preload/`, `src/renderer/`, `src/shared/`) in `good/` and `bad/`. Paths are
// the ones dependency-cruiser reports from the repo root. `tsPreCompilationDeps` is on, as
// `depcruise --init` sets it for TypeScript projects, so the type-only imports in `good/` are
// seen (and allowed). Used by the `depcruise-electron-preset` driver and by
// `pnpm exec depcruise --config fixtures/depcruise-electron/app.config.mjs <dir>`.
import { electronBoundaries } from "../../packages/core/src/index.ts";

const role = (name) => `^fixtures/depcruise-electron/[^/]+/src/${name}/`;

export default {
  forbidden: [
    ...electronBoundaries({
      main: role("main"),
      preload: role("preload"),
      renderer: role("renderer"),
      shared: role("shared"),
    }),
  ],
  options: { doNotFollow: { path: "node_modules" }, tsPreCompilationDeps: true },
};
