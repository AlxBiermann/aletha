// A consumer's flat config with the `node` and `solid` presets of `@aletha/eslint-plugin`, loaded
// from its `.ts` sources through Node's type stripping, and ESLint's default parser with JSX on for
// the `.jsx` fixtures. Not named `eslint.config.*`: ESLint never discovers it, and the protected
// pattern `**/eslint.config.*` does not match it. Used by the `eslint-solid-preset` driver and by
// `pnpm exec eslint --config fixtures/eslint-plugin/solid-preset.config.mjs <file>`.
import aletha from "../../packages/eslint-plugin/src/index.ts";

export default [
  {
    files: ["**/*.jsx"],
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
  },
  aletha.configs.node,
  aletha.configs.solid,
];
