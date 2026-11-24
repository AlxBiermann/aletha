// Size and complexity thresholds and the `node` preset of `@trellis/eslint-plugin` for source
// files, and only its `test` preset for test files, for the gate check `ratchet`
// (tools/gate/checks/ratchet.mjs). ESLint never discovers this file; only the gate passes it with
// `--config`, so the regular `lint` check stays unaffected. Existing violations are allowed by
// `.trellis/baseline.json`, counted per file and rule; the counts may only shrink. The threshold
// values come from the distribution measured on the tree in #54.
import { pathToFileURL } from "node:url";
import tseslint from "typescript-eslint";

const THRESHOLDS = {
  complexity: ["error", 10],
  "max-depth": ["error", 3],
  "max-params": ["error", 4],
  "max-lines-per-function": ["error", { max: 60, skipBlankLines: true, skipComments: true }],
  "max-lines": ["error", { max: 400, skipBlankLines: true, skipComments: true }],
};

// The plugin comes from a promoted bundle, never from `packages/eslint-plugin`: the gate sets
// TRELLIS_ESLINT_PLUGIN to the judging checkout's bundle (in CI the default branch's), so a PR's
// plugin sources never run in the gate. By hand, this checkout's own bundle.
const pluginPath = process.env.TRELLIS_ESLINT_PLUGIN;
const pluginUrl = pluginPath
  ? pathToFileURL(pluginPath).href
  : new URL("./tools/vendor/eslint-plugin.mjs", import.meta.url).href;
const { default: trellis } = await import(pluginUrl);

// Exactly the files vitest runs as tests (vitest.config.ts).
const TEST_FILES = ["packages/*/src/**/*.test.ts", "tools/**/*.test.mjs"];

export default [
  // The generated bundle.
  { ignores: ["tools/vendor/**"] },
  // An `eslint-disable` comment cannot hide a violation: ESLint reports it without a rule id,
  // which `trellis ratchet check` refuses.
  { linterOptions: { noInlineConfig: true } },
  {
    // Every JS and TS extension, so code cannot move out of reach by renaming. Files without an
    // extension (which Node can still import) are not judged; see docs/architecture/ratchet.md.
    files: ["{packages,tools}/**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}"],
    ignores: TEST_FILES,
    languageOptions: { parser: tseslint.parser },
    plugins: { trellis },
    rules: {
      ...THRESHOLDS,
      ...trellis.configs.node.rules,
      // Off until the owner decides (#16): on, every new file would have to stay comment-free.
      "trellis/no-comments": "off",
    },
  },
  {
    // Test files get only the `test` preset (#380): no skipped or retried tests, no sleeps. No
    // size or complexity thresholds, no `no-comments`.
    files: TEST_FILES,
    languageOptions: { parser: tseslint.parser },
    plugins: { trellis },
    rules: { ...trellis.configs.test.rules },
  },
];
