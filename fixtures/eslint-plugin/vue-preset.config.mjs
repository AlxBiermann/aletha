// A consumer's flat config with the `node` and `vue` presets of `@aletha/eslint-plugin`, loaded
// from its `.ts` sources through Node's type stripping, and `typescript-eslint`'s parser for the
// TypeScript of a Nuxt composable. ESLint's default parser reads the JavaScript fixtures; a `.vue`
// file's `<script>` needs `vue-eslint-parser` in the consumer's config. Not named
// `eslint.config.*`: ESLint never discovers it, and the protected pattern `**/eslint.config.*`
// does not match it. Used by the `eslint-vue-preset` driver and by
// `pnpm exec eslint --config fixtures/eslint-plugin/vue-preset.config.mjs <file>`.
import tseslint from "typescript-eslint";
import aletha from "../../packages/eslint-plugin/src/index.ts";

export default [
  { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
  aletha.configs.node,
  aletha.configs.vue,
];
