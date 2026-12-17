// `fixtures/eslint-plugin/solid-preset.config.mjs` with the promoted plugin bundle instead of
// the sources: the `node` and `solid` presets loaded without type stripping by the bundle driver.
import aletha from "../../tools/vendor/eslint-plugin.mjs";

export default [
  {
    files: ["**/*.jsx"],
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
  },
  aletha.configs.node,
  aletha.configs.solid,
];
