import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["**/dist/**", ".trellis/evidence/**", ".omp/**", "tools/vendor/**"],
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
  // A branch prefix written into code drifts from `.trellis/policy.json` (#49). Tests may name
  // branches. `packages/**` and `.agents/skills/*/scripts/**` follow in their own ticket.
  {
    files: ["tools/**/*.mjs"],
    ignores: ["**/*.test.*"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...["Literal[value=/agent\\//]", "TemplateElement[value.raw=/agent\\//]"].map(
          (selector) => ({
            selector,
            message:
              "Hard-coded branch prefix: read policy.branchPrefix (ticketBranch, issueFromBranch and branchPattern in tools/lib/git.mjs).",
          }),
        ),
      ],
    },
  },
);
