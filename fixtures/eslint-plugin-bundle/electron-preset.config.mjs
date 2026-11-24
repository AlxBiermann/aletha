// `fixtures/eslint-plugin/electron-preset.config.mjs` with the promoted plugin bundle
// `tools/vendor/eslint-plugin.mjs` instead of the sources: the `node` and `electron` presets and
// the same override for the reference apps, loaded the way a gate config loads the plugin (plain
// `.mjs`, nothing from `packages/`, no type stripping needed). Not named `eslint.config.*`: ESLint
// never discovers it, and the protected pattern `**/eslint.config.*` does not match it. Used by the
// `eslint-plugin-bundle` driver and by
// `pnpm exec eslint --config fixtures/eslint-plugin-bundle/electron-preset.config.mjs <file>`.
import tseslint from "typescript-eslint";
import trellis from "../../tools/vendor/eslint-plugin.mjs";

export default [
  { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
  trellis.configs.node,
  trellis.configs.electron,
  {
    files: ["fixtures/reference/**"],
    rules: { "trellis/no-comments": "off" },
  },
];
