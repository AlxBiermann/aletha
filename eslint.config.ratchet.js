// Size and complexity thresholds for the gate check `ratchet` (tools/gate/checks/ratchet.mjs).
// ESLint never discovers this file; only the gate passes it with `--config`, so the regular `lint`
// check stays unaffected. Existing violations are allowed by `.trellis/baseline.json`, counted per
// file and rule; the counts may only shrink. The values come from the distribution measured on the
// tree in #54.
import tseslint from "typescript-eslint";

const THRESHOLDS = {
  complexity: ["error", 10],
  "max-depth": ["error", 3],
  "max-params": ["error", 4],
  "max-lines-per-function": ["error", { max: 60, skipBlankLines: true, skipComments: true }],
  "max-lines": ["error", { max: 400, skipBlankLines: true, skipComments: true }],
};

export default [
  // Exactly the files vitest runs as tests (vitest.config.ts), and the generated bundle.
  { ignores: ["packages/*/src/**/*.test.ts", "tools/**/*.test.mjs", "tools/vendor/**"] },
  // An `eslint-disable` comment cannot hide a violation: ESLint reports it without a rule id,
  // which `trellis ratchet check` refuses.
  { linterOptions: { noInlineConfig: true } },
  {
    // Every JS and TS extension, so code cannot move out of reach by renaming. Files without an
    // extension (which Node can still import) are not judged; see docs/architecture.md.
    files: ["{packages,tools}/**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}"],
    languageOptions: { parser: tseslint.parser },
    rules: THRESHOLDS,
  },
];
