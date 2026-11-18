import { describe, expect, it } from "vitest";
import { loadPolicy } from "../../lib/policy.mjs";
import { protectedFiles } from "./protected-paths.mjs";

const policy = {
  protectedPaths: [
    ".github/**",
    ".githooks/**",
    ".claude/**",
    ".omp/**",
    ".trellis/policy.json",
    "tools/**",
    "eslint.config.js",
    ".prettierrc.json",
    ".prettierignore",
    ".dependency-cruiser.cjs",
    "vitest.config.ts",
    "**/tsconfig*.json",
    "package.json",
    "pnpm-workspace.yaml",
    ".gitattributes",
  ],
};

describe("protectedFiles", () => {
  it("flags workflow files under a dot-directory", () => {
    expect(protectedFiles([".github/workflows/x.yml"], policy)).toEqual([
      { file: ".github/workflows/x.yml", pattern: ".github/**" },
    ]);
  });

  it("flags tsconfig files at the root and nested", () => {
    const files = ["tsconfig.base.json", "packages/core/tsconfig.json"];
    expect(protectedFiles(files, policy)).toEqual([
      { file: "tsconfig.base.json", pattern: "**/tsconfig*.json" },
      { file: "packages/core/tsconfig.json", pattern: "**/tsconfig*.json" },
    ]);
  });

  it("does not flag package sources", () => {
    expect(protectedFiles(["packages/core/src/a.ts", "README.md"], policy)).toEqual([]);
  });

  it("flags exact files but not lookalikes", () => {
    const hits = protectedFiles(
      ["packages/cli/package.json", "package.json", ".trellis/corrections.jsonl"],
      policy,
    );
    expect(hits).toEqual([{ file: "package.json", pattern: "package.json" }]);
  });
});

describe("policy floor", () => {
  // The inline copy above keeps the matcher tests stable; this test reads the real file so a PR
  // that drops a pattern guarding the gate itself goes red.
  const FLOOR = ["tools/**", ".github/**", ".githooks/**", ".claude/**", ".omp/**"];

  it("the real .trellis/policy.json keeps the floor patterns", () => {
    const { protectedPaths } = loadPolicy();
    const missing = [...FLOOR, ".trellis/policy.json"].filter((p) => !protectedPaths.includes(p));
    expect(missing, "patterns missing from .trellis/policy.json protectedPaths").toEqual([]);
  });

  it("the real .trellis/policy.json protects runtime and discovered config, ignoring case", () => {
    const policy = loadPolicy();
    const mustHit = [
      ".nvmrc",
      ".npmrc",
      "packages/cli/.npmrc",
      ".pnpmfile.cjs",
      "packages/cli/eslint.config.js",
      "eslint.config.mjs",
      ".prettierrc",
      ".prettierrc.yaml",
      ".editorconfig",
      "packages/core/.gitattributes",
      "CLAUDE.md",
      "docs/CLAUDE.md",
      ".mcp.json",
      "Tools/hooks/stop.mjs",
      "TOOLS/gate/run.mjs",
    ];
    const hit = new Set(protectedFiles(mustHit, policy).map((h) => h.file));
    expect(
      mustHit.filter((file) => !hit.has(file)),
      "files not protected",
    ).toEqual([]);
    expect(protectedFiles(["packages/core/src/policy.ts"], policy)).toEqual([]);
  });
});
