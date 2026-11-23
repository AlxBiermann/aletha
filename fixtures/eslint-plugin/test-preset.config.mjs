// A consumer's flat config with the `test` preset of `@trellis/eslint-plugin`, loaded from its `.ts`
// sources through Node's type stripping. A real consumer scopes the preset to its test files and
// test-runner configs with an entry's `files`; this one lints whatever it is given. Not named
// `eslint.config.*`: ESLint never discovers it, and the protected pattern `**/eslint.config.*` does
// not match it. Used by the `eslint-test-preset` driver and by
// `pnpm exec eslint --config fixtures/eslint-plugin/test-preset.config.mjs <file>`.
import tseslint from "typescript-eslint";
import trellis from "../../packages/eslint-plugin/src/index.ts";

export default [
  { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
  trellis.configs.test,
];
