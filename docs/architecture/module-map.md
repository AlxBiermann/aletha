# Module map

| PRD module | Code                                                                                                                                                                                                                                                                                    | MVP (stages 0–2)                                                                                                                                 | Later                                                                          |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| Verify     | `cli/src/verify`, `cli/src/verify-skill` (`aletha verify`), `cli/src/skills` (`aletha skills lint`), `cli/src/map`, `cli/src/evidence`, skill `create-verification-skill` (template; `verify install`), packages `@aletha/verify-<stack>` (framework references, #273)                  | V-1…V-5: skill generator = skill + CLI validation; drivers wrap Playwright CLI and CDP behind `aletha drive`; map lint + drift; evidence bundle  | V-6, V-7                                                                       |
| Guardrails | `@aletha/eslint-plugin` (rules + presets `react`, `electron`, `node`, `test`), `cli/src/ratchet`, depcruise presets                                                                                                                                                                     | G-1, G-2 (thresholds and the `node` preset from the judge's plugin bundle in `eslint.config.ratchet.js` via `gate:ratchet`), G-5 (preset `test`) | G-3, G-4, G-6, G-7 ([stack-packs.md](stack-packs.md))                          |
| Loop       | `cli/src/correct`, skill `correct`                                                                                                                                                                                                                                                      | L-1, L-2                                                                                                                                         | L-3, L-4                                                                       |
| Gates      | `cli/src/gate`, `cli/src/hook` (Claude Code, Cursor, Codex, omp), `cli/src/init`, `cli/src/local` (`aletha local path`, state root), `cli/src/task` (local tracker), `cli/src/review`, GitHub Action publishing check runs `aletha/guardrails`, `aletha/evidence`, `aletha/feature-map` | H-1, H-2, H-3, H-5                                                                                                                               | the team's own GitHub App (#1233)                                              |
| Cockpit    | `cli/src/level`, `cli/src/metrics` (CSV), `cli/src/cockpit` (queue, sample, pages, local server)                                                                                                                                                                                        | K-1, K-2 via CLI                                                                                                                                 | K-1, K-3 as `aletha cockpit serve`, local ([cockpit.md](cockpit.md)); K-3, K-4 |
| Factory    | `cli/src/factory` (`aletha factory`: automations file, audit log, token budget, agent runner; [factory.md](factory.md))                                                                                                                                                                 | –                                                                                                                                                | F-1…F-4, V-6, G-3 as commands on GitHub Actions                                |

Code paths are relative to `packages/`.

dependency-cruiser presets are pure data in `core`, so a consumer's config and later `cli`'s
`init` reach them, and `core` does not depend on dependency-cruiser (it declares the rule shape it
returns). The first is `electronBoundaries` (G-1, feature map `depcruise-electron-preset`): rules
for Electron's process boundaries, each citing Electron's documentation and naming its fix, over
the consumer's layout (`main`, `preload` and `renderer` required, `shared` optional; no default).
A consumer adds two things to its `.dependency-cruiser.cjs`, the `require` and one spread entry in
`forbidden`, once `@aletha/core` ships as a built package (Node.js loads its ES module with
`require`); in this repo the fixture configs under `fixtures/depcruise-electron/` import its
sources by relative path instead:

```js
const { electronBoundaries } = require("@aletha/core");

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
