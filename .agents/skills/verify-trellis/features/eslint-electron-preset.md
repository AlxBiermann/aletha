---
covers:
  - "packages/eslint-plugin/src/rules/no-unsafe-web-preferences*"
  - "fixtures/eslint-plugin/electron/**"
  - "fixtures/eslint-plugin/electron-preset.config.mjs"
last_verified: 2026-11-23
status: verified
---

# eslint-electron-preset

## Sub-features

- `configs.electron` of `@trellis/eslint-plugin` (`packages/eslint-plugin/src/index.ts`) is a flat
  config named `trellis/electron` that registers the plugin as `trellis` and sets
  `trellis/no-unsafe-web-preferences` to `error`. Like `configs.node` it has no `files` and no
  `ignores`. It stacks with `configs.node` (main process and preload script) and `configs.react`
  (a React renderer): all three register the same plugin object, which ESLint accepts; a second,
  different object under `trellis` fails ESLint's config validation with
  `Cannot redefine plugin "trellis"` (`src/plugin.test.ts` holds both). The plugin's `index.ts`,
  `message-contract.ts` and `plugin.test.ts` belong to feature `eslint-node-preset`.
- `trellis/no-unsafe-web-preferences` (`meta.type: "problem"`, no options, no autofix, no
  suggestion: removing an option can break a renderer that relies on it; `meta.docs.url` is
  Electron's security checklist) reads the first argument of `new BrowserWindow(…)`,
  `new BrowserView(…)` (deprecated, still in Electron 45) and `new WebContentsView(…)` and reports
  each of these keys of its `webPreferences` whose value is not the secure boolean literal. Each
  secure value is Electron 45's default, so an omitted key is safe. Source: the
  [security checklist](https://www.electronjs.org/docs/latest/tutorial/security) and the
  [`WebPreferences` structure](https://www.electronjs.org/docs/latest/api/structures/web-preferences)
  of the version the reference app pins (`electron@45.4.1`):

  | Key                           | Secure  | Checklist item                                           |
  | ----------------------------- | ------- | -------------------------------------------------------- |
  | `nodeIntegration`             | `false` | 2. Do not enable Node.js integration for remote content  |
  | `nodeIntegrationInWorker`     | `false` | 2.                                                       |
  | `nodeIntegrationInSubFrames`  | `false` | 2.                                                       |
  | `contextIsolation`            | `true`  | 3. Enable Context Isolation (default since Electron 12)  |
  | `sandbox`                     | `true`  | 4. Enable process sandboxing (default since Electron 20) |
  | `webSecurity`                 | `true`  | 6. Do not disable `webSecurity`                          |
  | `allowRunningInsecureContent` | `false` | 8. Do not enable `allowRunningInsecureContent`           |
  | `experimentalFeatures`        | `false` | 9. Do not enable experimental features                   |

- Any value other than the secure literal is reported, an expression too
  (`contextIsolation: !isDev`, shorthand `{ sandbox }`): a computed value is how the boundary gets
  switched off in one build. Keys are identifiers, string literals or computed string literals;
  TypeScript's `as`, `satisfies`, `!` and `<T>x` around the argument, the `webPreferences` object
  or a value are looked through (`true as const` is `true`). Reported at the key.
- Which class comes from `electron` (or `electron/main`) is decided by scope analysis: a named
  import (also renamed or string-named), a member of a default, namespace or `{ default as x }`
  import (`electron.BrowserWindow`, `electron["BrowserWindow"]`), TypeScript's
  `import electron = require("electron")`, `const { BrowserWindow } = require("electron")` (also
  renamed, also with a default), `require("electron").BrowserWindow` through the global
  `require`, and a variable holding the class or the module object. Not reported: a local class or
  an import from another module named `BrowserWindow`, a local function named `require`, a type-only
  import, another export of `electron` (`new Notification(…)`).
- What the rule cannot see, it does not report, rather than guess: the argument and the
  `webPreferences` value are followed only through object literals and variables whose one
  declaration initialises them and that are never reassigned
  (`const options = { webPreferences: { sandbox: false } }; new BrowserWindow(options)` is
  reported). A parameter, a reassigned `let`, a call result, a spread (`{ ...base }`, also inside
  `webPreferences`) and a key set later (`options.webPreferences.sandbox = false`) are not followed.
  In each object literal only the value that stands counts: of two equal keys the last
  (`{ sandbox: true, sandbox: false }` is reported, `{ sandbox: false, sandbox: true }` is not),
  and a key followed by a spread or a computed key that is not a literal is not reported
  (`{ sandbox: false, ...safe }`, `{ webPreferences: { sandbox: false }, ...overrides }`), since
  that may override it; a key after a spread is (`{ ...base, sandbox: false }`).
  A `webPreferences` object no constructor receives (`open({ webPreferences: { … } })`) and the
  same keys elsewhere (`payments({ sandbox: false })`) are not reported.
- Out of reach: `enableBlinkFeatures` (item 10: a string with no secure literal),
  `<webview>` attributes (items 11 and 12) and `webviewTag`, the options a
  `setWindowOpenHandler` returns as `overrideBrowserWindowOptions`, `Reflect.construct`, a
  `require` made by `createRequire(import.meta.url)` (a local binding named `require`, so treated
  like any local function of that name), `enableRemoteModule` (the `remote` module was removed in
  Electron 14 and Electron 45 ignores the key) and `@electron/remote` (an import: the
  dependency-cruiser preset's concern, #285).
- Message, with the key, its secure value and a risk per key: "`webPreferences.sandbox` is not
  `true`: the renderer runs outside the operating system's sandbox and its preload script gets
  Node. Fix: remove the option or set it to `true` (Electron's default), and give the renderer only
  what it needs through `contextBridge.exposeInMainWorld` in the preload script, backed by
  `ipcMain.handle` in the main process."

## How to get to it (user POV)

A consumer's flat config imports the plugin and adds the presets. The fixture config
`fixtures/eslint-plugin/electron-preset.config.mjs` is that consumer, with an entry that lets the
reference apps keep their comments:

    import tseslint from "typescript-eslint";
    import trellis from "../../packages/eslint-plugin/src/index.ts";

    export default [
      { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
      trellis.configs.node,
      trellis.configs.electron,
      {
        files: ["fixtures/reference/**"],
        rules: { "trellis/no-comments": "off" },
      },
    ];

From the repo root, `pnpm exec eslint --config fixtures/eslint-plugin/electron-preset.config.mjs fixtures/eslint-plugin/electron/main.ts`
prints five errors ending in `trellis/no-unsafe-web-preferences` and exits 1; on
`fixtures/reference/electron/main.js` (`contextIsolation: true`, `nodeIntegration: false`,
`sandbox: true`) it prints nothing and exits 0. This repo has no Electron code: nothing here loads
the preset but the fixtures, and the promoted bundle `tools/vendor/eslint-plugin.mjs` gets it with
#287.

## Driving it with the CLI harness

Run `node .agents/skills/verify-trellis/scripts/drive.mjs eslint-electron-preset`. It runs the
repo's ESLint (`node_modules/eslint/bin/eslint.js`) from the repo root with
`--config fixtures/eslint-plugin/electron-preset.config.mjs --format json` (ESLint writes nothing,
so there is no temp copy) and asserts exact reports, all `trellis/no-unsafe-web-preferences`, each
message containing `. Fix: `:

- `fixtures/eslint-plugin/electron/main.ts` exits 1 with `10:7 nodeIntegration` (literal in
  `new BrowserWindow`), `11:7 contextIsolation` (an expression), `16:18 sandbox` (a
  `satisfies`-wrapped `const` given to `new WebContentsView`), `23:44 webSecurity` (`as boolean`
  in a `const` options object given to `new electron.BrowserWindow` of a namespace import) and
  `32:52 nodeIntegrationInSubFrames` (a computed string key, class destructured and renamed from
  `require("electron")`).
- `fixtures/eslint-plugin/electron/clean.ts` (secure literals with `true as const`, no
  `webPreferences`, a `BrowserWindow` imported from another module, options from a parameter,
  `sandbox: false` outside any window) exits 0 with no message.
- `fixtures/reference/electron/main.js` exits 0 with no message (an ignored file would show a
  warning, so the file is really linted).
- The same file with its one `sandbox: true` turned into `sandbox: false`, given on stdin with
  `--stdin --stdin-filename fixtures/reference/electron/main.js`, exits 1 with exactly
  `23:7 sandbox`; the file on disk is unchanged.

## Gotchas

- The stacked `node` preset reports comments and timers: `main.ts` and `clean.ts` have neither,
  so every report is `trellis/no-unsafe-web-preferences`; a comment added to a fixture changes the
  driver's expected reports. The reference app documents itself in comments, so the fixture
  config turns `trellis/no-comments` off for `fixtures/reference/**`.
- With `--config`, ESLint resolves `files` globs against the working directory: that entry works
  when ESLint runs from the repo root, as the driver does.
- The fixtures are `.ts` so the root lint config does not lint them; nothing type-checks them
  (`./testing.js` in `clean.ts` does not exist).
- The reference app's `package.json` and lockfile are protected: the driver changes nothing
  there; the seeded violation exists only on ESLint's stdin.
- ESLint's stylish output drops the message's final full stop; the JSON output keeps it.
