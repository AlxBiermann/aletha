// Every way an npm package can be reached, listed in the package.json or not.
const NPM_DEPENDENCY_TYPES = [
  "npm",
  "npm-dev",
  "npm-optional",
  "npm-peer",
  "npm-bundled",
  "npm-no-pkg",
  "npm-unknown",
];

/** @type {import("dependency-cruiser").IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      comment: "Circular dependencies make module boundaries meaningless.",
      from: {},
      to: { circular: true },
    },
    {
      name: "core-is-pure",
      severity: "error",
      comment: "packages/core is pure: no Node builtins. IO belongs in the calling package.",
      from: { path: "^packages/core/src" },
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "core-only-zod",
      severity: "error",
      comment: "packages/core source may depend on zod only, whatever kind of npm dependency.",
      from: { path: "^packages/core/src", pathNot: "\\.test\\.ts$" },
      to: { dependencyTypes: NPM_DEPENDENCY_TYPES, pathNot: "(^|/)node_modules/zod/" },
    },
    {
      name: "core-tests-only-vitest",
      severity: "error",
      comment: "packages/core tests may depend on zod and vitest only.",
      from: { path: "^packages/core/src/.*\\.test\\.ts$" },
      to: { dependencyTypes: NPM_DEPENDENCY_TYPES, pathNot: "(^|/)node_modules/(zod|vitest)/" },
    },
    {
      name: "core-no-siblings",
      severity: "error",
      comment: "packages/core is the bottom layer and imports no other package.",
      from: { path: "^packages/core/" },
      to: { path: "^packages/(?!core/)" },
    },
    {
      name: "eslint-plugin-pure",
      severity: "error",
      comment:
        "packages/eslint-plugin runs inside ESLint and is bundled by pnpm promote: it imports only its own non-test src files, its package.json, the @aletha/core entry and eslint's types; no Node builtin, no npm package (declared, undeclared, unresolvable or by relative path), no other file (tests excepted).",
      from: { path: "^packages/eslint-plugin/src", pathNot: "\\.test\\.ts$" },
      to: {
        pathNot:
          "^packages/eslint-plugin/(src/(?!.*\\.test\\.ts$)|package\\.json$)|^packages/core/src/index\\.ts$|^@aletha/core$|(^|/)node_modules/eslint/",
      },
    },
    {
      name: "eslint-plugin-pure",
      severity: "error",
      comment:
        "packages/eslint-plugin imports eslint for its types only; ESLint passes everything else in.",
      from: { path: "^packages/eslint-plugin/src", pathNot: "\\.test\\.ts$" },
      to: { path: "(^|/)node_modules/eslint/", dependencyTypesNot: ["type-only"] },
    },
    {
      name: "verifier-pure",
      severity: "error",
      comment:
        "A verifier package (packages/verify-<stack>, #273) is bundled into the CLI and holds knowledge only: it imports only its own non-test src files and the @aletha/core entry; no Node builtin, no npm package, no other file (tests excepted).",
      from: { path: "^packages/verify-([^/]+)/src", pathNot: "\\.test\\.ts$" },
      to: {
        pathNot:
          "^packages/verify-$1/src/(?!.*\\.test\\.ts$)|^packages/core/src/index\\.ts$|^@aletha/core$",
      },
    },
    {
      name: "package-entry-only",
      severity: "error",
      comment: "Packages reach each other only through src/index.ts.",
      from: { path: "^packages/([^/]+)/" },
      to: { path: "^packages/[^/]+/src/(?!index\\.ts$)", pathNot: "^packages/$1/" },
    },
    {
      name: "cli-module-entry",
      severity: "error",
      comment:
        "Inside packages/cli, a module is reached from outside only through src/<module>/index.ts.",
      from: { path: "^packages/cli/src/([^/]+)" },
      to: { path: "^packages/cli/src/[^/]+/(?!index\\.ts$)", pathNot: "^packages/cli/src/$1/" },
    },
    {
      name: "decision-isolation",
      severity: "error",
      comment:
        "Gate, ratchet and map must not reach advisory decisions, even through helpers or the CLI package entry.",
      from: { path: "^packages/cli/src/(gate|ratchet|map)/" },
      // A package self-reference can remain a bare specifier in the graph.
      to: { path: "^(packages/cli/src/decide/|@aletha/cli$)", reachable: true },
    },
    {
      name: "tracker-entry-only",
      severity: "error",
      comment:
        "The ticket tracker is reached only through its interface: trackerFor(policy) and adapterName in tools/ticket/tracker/index.mjs, plus the label migration in tools/ticket/tracker/migrate.mjs. The adapters and test stubs in that folder are private to it: import index.mjs instead (docs/architecture/ticket-tracker.md).",
      from: { pathNot: "^tools/ticket/tracker/" },
      to: { path: "^tools/ticket/tracker/(?!(index|migrate)\\.mjs$)" },
    },
    {
      name: "tools-standalone",
      severity: "error",
      comment: "Stage 0 tools never import product code (the gate never runs the code it checks).",
      from: { path: "^tools/" },
      to: { path: "^packages/" },
    },
  ],
  options: {
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.base.json" },
    doNotFollow: { path: "node_modules" },
  },
};
