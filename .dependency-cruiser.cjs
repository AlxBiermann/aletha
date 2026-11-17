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
      comment: "packages/core may depend on zod only.",
      from: { path: "^packages/core/src" },
      to: { dependencyTypes: ["npm"], pathNot: "node_modules/zod" },
    },
    {
      name: "core-no-siblings",
      severity: "error",
      comment: "packages/core is the bottom layer and imports no other package.",
      from: { path: "^packages/core/" },
      to: { path: "^packages/(?!core/)" },
    },
    {
      name: "package-entry-only",
      severity: "error",
      comment: "Packages reach each other only through src/index.ts.",
      from: { path: "^packages/([^/]+)/" },
      to: { path: "^packages/[^/]+/src/(?!index\\.ts$)", pathNot: "^packages/$1/" },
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
