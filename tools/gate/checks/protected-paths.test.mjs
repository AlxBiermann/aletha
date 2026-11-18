import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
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

describe("CLI --files-from", () => {
  // The list parsing and display themselves are pinned by fixtures/protected-paths/lists.json
  // (packages/cli/src/gate/protected-paths-cases.test.ts); these run the real entry point.
  const ROOT = resolve(import.meta.dirname, "../../..");
  const SCRIPT = join(import.meta.dirname, "protected-paths.mjs");
  const HEADER = "protected paths touched; this change needs a human merge:";
  const USAGE = "usage: node tools/gate/checks/protected-paths.mjs --files-from <file> [-z]\n";
  // A list file, not `input`: `/dev/stdin` of a spawned child is a socket on Linux (ENXIO).
  const dir = mkdtempSync(join(tmpdir(), "trellis-stage0-protected-paths-"));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  let count = 0;

  /** Runs the script on `list` (written to a file) with `args` after `--files-from <file>`. */
  function check(list, ...args) {
    const file = join(dir, `list-${++count}`);
    writeFileSync(file, list);
    return stage0(["--files-from", file, ...args]);
  }

  function stage0(args) {
    const result = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: "utf8" });
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  it("-z keeps a newline inside a name and prints it JSON-quoted on one line", () => {
    expect(check(".agents/skills/a\nb/SKILL.md\0README.md\0", "-z")).toEqual({
      code: 1,
      stdout: `${HEADER}\n".agents/skills/a\\nb/SKILL.md" ← .agents/skills/*/SKILL.md\n`,
      stderr: "",
    });
  });

  it("-z before --files-from, names verbatim, records counted", () => {
    const file = join(dir, "spaces");
    writeFileSync(file, "README.md\0 docs/x.md \0\r\0");
    expect(stage0(["-z", "--files-from", file])).toEqual({
      code: 0,
      stdout: "no protected paths touched (3 files checked)\n",
      stderr: "",
    });
  });

  it("-z does not trim: a trailing \\r stays in the name and in the output", () => {
    expect(check("tools/x\r\0", "-z")).toEqual({
      code: 1,
      stdout: `${HEADER}\n"tools/x\\r" ← tools/**\n`,
      stderr: "",
    });
  });

  it("without -z reads one trimmed path per line, so a newline splits a name", () => {
    expect(check(".agents/skills/a\nb/SKILL.md\n  tools/x.mjs  \n\n")).toEqual({
      code: 1,
      stdout: `${HEADER}\ntools/x.mjs ← tools/**\n`,
      stderr: "",
    });
  });

  it.each([
    ["no arguments", []],
    ["only -z", ["-z"]],
    ["--files-from without a file", ["--files-from"]],
    ["an unknown argument", ["--files-from", "x", "-0"]],
    ["--files-from twice", ["--files-from", "x", "--files-from", "y"]],
  ])("rejects %s with the usage line", (_name, args) => {
    expect(stage0(args)).toEqual({ code: 1, stdout: "", stderr: USAGE });
  });
});
