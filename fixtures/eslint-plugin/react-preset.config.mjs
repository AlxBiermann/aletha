// A consumer's flat config with the `node` and `react` presets of `@aletha/eslint-plugin`, loaded
// from its `.ts` sources through Node's type stripping, and a framework layer: the entry after the
// presets that turns `aletha/no-use-effect` off for `react/framework/`. Not named
// `eslint.config.*`: ESLint never discovers it, and the protected pattern `**/eslint.config.*` does
// not match it. Used by the `eslint-react-preset` driver and by
// `pnpm exec eslint --config fixtures/eslint-plugin/react-preset.config.mjs <file>`.
import tseslint from "typescript-eslint";
import aletha from "../../packages/eslint-plugin/src/index.ts";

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
