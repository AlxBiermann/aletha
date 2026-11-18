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
  const FLOOR = [
    "tools/**",
    ".github/**",
    ".githooks/**",
    ".claude/**",
    ".omp/**",
    // Agent instructions, skill entry files and scripts, and the lockfile (#55).
    "AGENTS.md",
    "pnpm-lock.yaml",
    ".agents/skills/*/SKILL.md",
    "**/scripts/**",
  ];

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

describe("instruction surface", () => {
  // Reads the real policy: agent instructions, skill entry files and scripts, and the lockfile need
  // a human merge; the rest of the skill tree and package manifests do not yet (#55, #29).
  it("the real .trellis/policy.json protects instructions, skill entries, scripts, lockfile", () => {
    const mustHit = [
      "AGENTS.md",
      "pnpm-lock.yaml",
      ".agents/skills/work-ticket/SKILL.md",
      ".agents/skills/verify-trellis/scripts/drive.mjs",
      "packages/cli/scripts/build.mjs",
    ];
    const hit = new Set(protectedFiles(mustHit, loadPolicy()).map((h) => h.file));
    expect(
      mustHit.filter((file) => !hit.has(file)),
      "files not protected",
    ).toEqual([]);
  });

  it("the real .trellis/policy.json leaves skill references, feature maps, manifests, docs", () => {
    const mustMiss = [
      ".agents/skills/verify-trellis/features/x.md",
      ".agents/skills/work-ticket/references/feature.md",
      "packages/cli/package.json",
      "docs/architecture.md",
    ];
    expect(protectedFiles(mustMiss, loadPolicy())).toEqual([]);
  });
});
