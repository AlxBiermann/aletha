// The `electronBoundaries` preset of `@trellis/core` for the Electron reference app
// (`fixtures/reference/electron/`): one file per process and no shared code. Its page script is
// `renderer.js`; `index.html` loads it, and dependency-cruiser reads no HTML. Run from the repo
// root: `pnpm exec depcruise --config fixtures/depcruise-electron/reference.config.mjs
// fixtures/reference/electron/main.js fixtures/reference/electron/preload.cjs
// fixtures/reference/electron/renderer.js`.
import { electronBoundaries } from "../../packages/core/src/index.ts";

export default {
  forbidden: [
    ...electronBoundaries({
      main: "^fixtures/reference/electron/main\\.js$",
      preload: "^fixtures/reference/electron/preload\\.cjs$",
      renderer: "^fixtures/reference/electron/renderer\\.js$",
    }),
  ],
  options: { doNotFollow: { path: "node_modules" } },
};
