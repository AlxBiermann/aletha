// A consumer's flat config with the `node` and `electron` presets of `@trellis/eslint-plugin`,
// loaded from its `.ts` sources through Node's type stripping: `node` for the main process and the
// preload script, `electron` for the windows they open. The last entry turns `trellis/no-comments`
// off for the reference apps, which document themselves in comments. Not named `eslint.config.*`:
// ESLint never discovers it, and the protected pattern `**/eslint.config.*` does not match it.
// Used by the `eslint-electron-preset` driver and by
// `pnpm exec eslint --config fixtures/eslint-plugin/electron-preset.config.mjs <file>`.
import tseslint from "typescript-eslint";
import trellis from "../../packages/eslint-plugin/src/index.ts";

export default [
  { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
  trellis.configs.node,
  trellis.configs.electron,
  {
    files: ["fixtures/reference/**"],
    rules: { "trellis/no-comments": "off" },
  },
];
