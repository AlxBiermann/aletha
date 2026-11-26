import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    // fixtures/verify-generated: a cold run's output, kept byte for byte as the generator wrote it,
    // which cannot see this repo's rules (#521, owner's decision; Prettier skips it since #516).
    ignores: [
      "**/dist/**",
      ".aletha/evidence/**",
      ".omp/**",
      "tools/vendor/**",
      "fixtures/verify-generated/**",
    ],
  },
  {
    linterOptions: {
      noInlineConfig: true,
      reportUnusedDisableDirectives: "error",
    },
  },
  {
    files: ["**/*.{js,mjs,cjs}"],
    extends: [js.configs.recommended],
    languageOptions: {
      globals: globals.node,
    },
  },
  {
    files: ["packages/**/*.ts"],
    extends: [...tseslint.configs.strictTypeChecked, ...tseslint.configs.stylisticTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ["*.ts"],
    extends: [...tseslint.configs.recommended],
  },
  // A branch prefix written into code drifts from `.aletha/policy.json` (#49, #86): string,
  // template and regular expression literals (`/^agent\/(\d+)-/` was the original). Tests may name
  // branches. Each place gets the helpers that read the prefix there. One file is exempt (#463):
  // `initialPolicy` plans the policy of a repository that has none yet, so the default prefix it
  // writes is the value the other places then read.
  ...[
    {
      files: ["tools/**/*.mjs"],
      read: "ticketBranch, issueFromBranch and branchPattern in tools/lib/git.mjs",
    },
    {
      files: ["packages/**/*.ts"],
      read: "parsePolicy, then issueFromBranch and branchPattern of @aletha/core",
    },
    {
      files: [
        ".agents/skills/*/scripts/**/*.{js,mjs,cjs}",
        ".agents/skills/*/drivers/**/*.{js,mjs,cjs}",
      ],
      read: "loadPolicy in tools/lib/policy.mjs, or the policy file of the fixture",
    },
  ].map(({ files, read }) => ({
    files,
    ignores: ["**/*.test.*", "packages/core/src/init-policy.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...[
          "Literal[value=/agent\\//]",
          "Literal[regex.pattern=/agent\\\\?\\//]",
          "TemplateElement[value.raw=/agent\\//]",
        ].map((selector) => ({
          selector,
          message: `Hard-coded branch prefix: read policy.branchPrefix (${read}).`,
        })),
      ],
    },
  })),
);
