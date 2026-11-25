## Summary

The ESLint plugin `@trellis/eslint-plugin` gets its third preset, `electron`, with one rule, `trellis/no-unsafe-web-preferences`. It reports a `webPreferences` option of an Electron window or view that switches off a protection Electron keeps on by default (Node in the page, context isolation, the sandbox, web security, insecure content, experimental features), and its message names the fix: keep Electron's default and give the page only what it needs through the preload script's `contextBridge`. The three presets `node`, `react` and `electron` can be used together in one ESLint config. This repo has no Electron code, so the preset is proven on fixtures and on the Electron reference app, which passes as shipped and fails once `sandbox: true` is turned into `sandbox: false`.

## Changes

- New rule `trellis/no-unsafe-web-preferences`: in `new BrowserWindow(…)`, `new BrowserView(…)` and `new WebContentsView(…)` whose class comes from `electron` (any import form, `require`, or a variable holding either), it reports each of eight `webPreferences` keys whose value is not Electron's secure default: `nodeIntegration`, `nodeIntegrationInWorker`, `nodeIntegrationInSubFrames`, `allowRunningInsecureContent`, `experimentalFeatures` (secure `false`); `contextIsolation`, `sandbox`, `webSecurity` (secure `true`). The list comes from items 2, 3, 4, 6, 8 and 9 of Electron's security checklist; the rule's docs link it.
- An expression instead of the secure literal is reported too (`contextIsolation: !isDev`), since that is how a protection gets switched off in one build; a key that is left out is fine.
- Where the rule cannot see the value (a parameter, a spread, a call result, a variable that is reassigned, a key that a later spread may override), it reports nothing instead of guessing. A local class or an import from another module named `BrowserWindow` is not reported. No autofix: removing an option can break a page that relies on it.
- New preset `configs.electron` (named `trellis/electron`) turns the rule on as an error, with no `files` and no `ignores`, like `node` and `react`.
- A test lints one file with all three presets stacked and gets one report from each; it also shows that registering a second copy of the plugin under `trellis` breaks ESLint's config, so the presets keep sharing one plugin object.
- New fixtures, a fixture config that stacks `node` and `electron`, and a driver `eslint-electron-preset` that checks every report, the clean file, the reference app's main process, and the same file with a seeded `sandbox: false` given to ESLint on stdin (the file itself is not changed).

## After merge

none

## Risks and deviations

- I tightened the ticket before start, on the orchestrator's instructions: the rule looks at the options of the three window classes from `electron` instead of every object property named `webPreferences`, so a class of the same name from elsewhere is not reported. The checked keys grew from five to eight (`webSecurity`, `allowRunningInsecureContent`, `experimentalFeatures` added from the security checklist of Electron 45, the version the reference app pins); the tracker's grooming had left `webSecurity` out. The message carries a short risk per key.
- Not covered, and written into the feature map: `enableBlinkFeatures` (a text value with no secure literal), `<webview>` attributes and `webviewTag`, the options a `setWindowOpenHandler` returns, `enableRemoteModule` (removed in Electron 14; Electron 45 ignores the key) and `@electron/remote` (an import, for the dependency-cruiser preset of #285).
- The fixture config turns `trellis/no-comments` off for `fixtures/reference/**`, because the reference app explains itself in comments and the stacked `node` preset would report them.
- The promoted bundle `tools/vendor/eslint-plugin.mjs` has no `electron` preset until #287 re-promotes the plugin; its driver `eslint-plugin-bundle` stays red on `main` until then. It is not part of the gate, and this PR does not run a promote.

## Untested until merge

none
