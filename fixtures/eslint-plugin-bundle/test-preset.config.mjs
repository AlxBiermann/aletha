// `fixtures/eslint-plugin/test-preset.config.mjs` with the promoted plugin bundle
// `tools/vendor/eslint-plugin.mjs` instead of the sources: the `test` preset applied to whatever
// file it is given, loaded the way a gate config loads the plugin (plain `.mjs`, nothing from
// `packages/`, no type stripping needed). Not named `eslint.config.*`: ESLint never discovers it,
// and the protected pattern `**/eslint.config.*` does not match it. Used by the
// `eslint-plugin-bundle` driver and by
// `pnpm exec eslint --config fixtures/eslint-plugin-bundle/test-preset.config.mjs <file>`.
import tseslint from "typescript-eslint";
import trellis from "../../tools/vendor/eslint-plugin.mjs";

export default [
  { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
  trellis.configs.test,
];
