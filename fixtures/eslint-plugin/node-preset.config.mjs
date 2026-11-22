// A consumer's flat config with the `node` preset of `@trellis/eslint-plugin`, loaded from its `.ts`
// sources through Node's type stripping. Not named `eslint.config.*`: ESLint never discovers it, and
// the protected pattern `**/eslint.config.*` does not match it. Used by the `eslint-node-preset`
// driver and by `pnpm exec eslint --config fixtures/eslint-plugin/node-preset.config.mjs <file>`.
import tseslint from "typescript-eslint";
import trellis from "../../packages/eslint-plugin/src/index.ts";

export default [
  { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
  trellis.configs.node,
];
