# Module map

| PRD module | Code                                                                                                                                                                                                     | MVP (stages 0–2)                                                                                                                                 | Later               |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------- |
| Verify     | `cli/src/verify`, `cli/src/verify-skill` (`trellis verify`), `cli/src/skills` (`trellis skills lint`), `cli/src/map`, `cli/src/evidence`, skill `create-verification-skill` (template shipped by `init`) | V-1…V-5: skill generator = skill + CLI validation; drivers wrap Playwright CLI and CDP behind `trellis drive`; map lint + drift; evidence bundle | V-6, V-7            |
| Guardrails | `@trellis/eslint-plugin` (rules + presets `react`, `electron`, `node`, `test`), `cli/src/ratchet`, depcruise presets                                                                                     | G-1, G-2 (thresholds and the `node` preset from the judge's plugin bundle in `eslint.config.ratchet.js` via `gate:ratchet`), G-5 (preset `test`) | G-3, G-4            |
| Loop       | `cli/src/correct`, skill `correct`                                                                                                                                                                       | L-1, L-2                                                                                                                                         | L-3, L-4            |
| Gates      | `cli/src/gate`, `cli/src/hook` (adapters: Claude Code, Cursor, Codex, omp), GitHub Action publishing check runs `trellis/guardrails`, `trellis/evidence`, `trellis/feature-map`                          | H-1, H-2, H-3                                                                                                                                    | GitHub App          |
| Cockpit    | `cli/src/level`, `cli/src/metrics` (CSV)                                                                                                                                                                 | K-1, K-2 via CLI                                                                                                                                 | web app (K-3, K-4)  |
| Factory    | –                                                                                                                                                                                                        | –                                                                                                                                                | GitHub App: F-1…F-4 |

Code paths are relative to `packages/`.

dependency-cruiser presets are pure data in `core`, so a consumer's config and later `cli`'s
`init` reach them, and `core` does not depend on dependency-cruiser (it declares the rule shape it
returns). The first is `electronBoundaries` (G-1, feature map `depcruise-electron-preset`): rules
for Electron's process boundaries, each citing Electron's documentation and naming its fix, over
the consumer's layout (`main`, `preload` and `renderer` required, `shared` optional; no default).
A consumer adds two things to its `.dependency-cruiser.cjs`, the `require` and one spread entry in
`forbidden`, once `@trellis/core` ships as a built package (Node.js loads its ES module with
`require`); in this repo the fixture configs under `fixtures/depcruise-electron/` import its
sources by relative path instead:

```js
const { electronBoundaries } = require("@trellis/core");

module.exports = {
  forbidden: [
    ...electronBoundaries({
      main: "^src/main/",
      preload: "^src/preload/",
      renderer: "^src/renderer/",
    }),
  ],
};
```
