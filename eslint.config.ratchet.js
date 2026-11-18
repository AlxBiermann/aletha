// Size and complexity thresholds for the gate check `ratchet` (tools/gate/checks/ratchet.mjs).
// ESLint never discovers this file; only the gate passes it with `--config`, so the regular `lint`
// check stays unaffected. Existing violations are allowed by `.trellis/baseline.json` and may only
// shrink. The values come from the distribution measured on the tree in #54.
import tseslint from "typescript-eslint";

const THRESHOLDS = {
  complexity: ["error", 10],
  "max-depth": ["error", 3],
  "max-params": ["error", 4],
  "max-lines-per-function": ["error", { max: 60, skipBlankLines: true, skipComments: true }],
  "max-lines": ["error", { max: 400, skipBlankLines: true, skipComments: true }],
};

export default [
  { ignores: ["**/*.test.*", "tools/vendor/**"] },
  // An `eslint-disable` comment cannot hide a violation: ESLint reports it without a rule id,
  // which `trellis ratchet check` refuses.
  { linterOptions: { noInlineConfig: true } },
  { files: ["tools/**/*.mjs"], rules: THRESHOLDS },
  {
    files: ["packages/**/*.ts"],
    languageOptions: { parser: tseslint.parser },
    rules: THRESHOLDS,
  },
];
