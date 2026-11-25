// `fixtures/eslint-plugin/react-preset.config.mjs` with the promoted plugin bundle
// `tools/vendor/eslint-plugin.mjs` instead of the sources: the `node` and `react` presets and the
// same framework layer, loaded the way a gate config loads the plugin (plain `.mjs`, nothing from
// `packages/`, no type stripping needed). Not named `eslint.config.*`: ESLint never discovers it,
// and the protected pattern `**/eslint.config.*` does not match it. Used by the
// `eslint-plugin-bundle` driver and by
// `pnpm exec eslint --config fixtures/eslint-plugin-bundle/react-preset.config.mjs <file>`.
import tseslint from "typescript-eslint";
import aletha from "../../tools/vendor/eslint-plugin.mjs";

export default [
  {
    files: ["**/*.{js,jsx,ts,tsx}"],
    languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
  },
  aletha.configs.node,
  aletha.configs.react,
  {
    files: ["fixtures/eslint-plugin/react/framework/**"],
    rules: { "aletha/no-use-effect": "off" },
  },
];
