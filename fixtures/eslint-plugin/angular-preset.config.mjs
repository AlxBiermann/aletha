// A consumer's flat config with the `node` and `angular` presets of `@aletha/eslint-plugin`,
// loaded from its `.ts` sources through Node's type stripping, and `typescript-eslint`'s parser,
// which reads Angular's decorators. Not named `eslint.config.*`: ESLint never discovers it, and
// the protected pattern `**/eslint.config.*` does not match it. Used by the
// `eslint-angular-preset` driver and by
// `pnpm exec eslint --config fixtures/eslint-plugin/angular-preset.config.mjs <file>`.
import tseslint from "typescript-eslint";
import aletha from "../../packages/eslint-plugin/src/index.ts";

export default [
  { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
  aletha.configs.node,
  aletha.configs.angular,
];
