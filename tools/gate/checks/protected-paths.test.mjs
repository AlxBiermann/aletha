import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadPolicy, validatePolicy } from "../../lib/policy.mjs";
import { humanMergeFiles, protectedFiles } from "./protected-paths.mjs";

const FIXTURES = resolve(import.meta.dirname, "../../../fixtures/protected-paths");
const readFixture = (name) => JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));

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
    // Agent instructions (at any depth, #128), skill entry files and scripts, and the lockfile (#55).
    "**/AGENTS.md",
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
      "packages/cli/AGENTS.md",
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

describe("shared agent-paths cases", () => {
  // The same file drives packages/cli/src/gate/agent-paths-cases.test.ts (the product).
  const { policy: policyFile, cases } = readFixture("agent-paths.json");
  const fixturePolicy = validatePolicy(readFixture(policyFile));

  it.each(cases)("$file: $why", ({ file, needs }) => {
    expect(humanMergeFiles([file], fixturePolicy)).toEqual(
      needs === null ? [] : [{ file, pattern: needs }],
    );
  });

  it("keeps input order over all cases", () => {
    const files = cases.map((c) => c.file);
    expect(humanMergeFiles(files, fixturePolicy).map((hit) => hit.file)).toEqual(
      cases.filter((c) => c.needs !== null).map((c) => c.file),
    );
  });

  it("without agentPaths gives protectedFiles' verdicts", () => {
    const files = cases.map((c) => c.file);
    const { protectedPaths } = fixturePolicy;
    expect(humanMergeFiles(files, { protectedPaths })).toEqual(
      protectedFiles(files, { protectedPaths }),
    );
  });

  it("the real .trellis/policy.json has the fixture's lists, so the cases pin this repo too", () => {
    const real = loadPolicy();
    expect(real.codeOwner).toBe("AlxBiermann");
    expect({ protectedPaths: real.protectedPaths, agentPaths: real.agentPaths }).toEqual({
      protectedPaths: fixturePolicy.protectedPaths,
      agentPaths: fixturePolicy.agentPaths,
    });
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
  // Created in beforeAll, so a filtered run that skips every test here leaves nothing behind.
  let dir;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "trellis-stage0-protected-paths-"));
  });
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
    writeFileSync(file, "README.md\0docs/ x.md \0docs/\r\0");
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

  it("without -z rejects a NUL-separated list instead of reading it as one name", () => {
    expect(check("README.md\0tools/a.mjs\0.github/workflows/x.yml\0")).toEqual({
      code: 1,
      stdout: "",
      stderr: "protected-paths: the list holds a NUL byte; pass -z to read it NUL-separated\n",
    });
  });

  it("without -z reads one trimmed path per line, so a newline splits a name", () => {
    expect(check(".agents/skills/a\nb/SKILL.md\n  tools/x.mjs  \n\n")).toEqual({
      code: 1,
      stdout:
        `${HEADER}\n.agents/skills/a ← (outside agentPaths)\nb/SKILL.md ← (outside agentPaths)\n` +
        "tools/x.mjs ← tools/**\n",
      stderr: "",
    });
  });

  it("names a file outside agentPaths of the repo policy, matched case-sensitively", () => {
    expect(check("Packages/a.ts\npackages/core/src/a.ts\n.gitignore\ndocs/CODEOWNERS\n")).toEqual({
      code: 1,
      stdout:
        `${HEADER}\nPackages/a.ts ← (outside agentPaths)\n.gitignore ← (outside agentPaths)\n` +
        "docs/CODEOWNERS ← **/CODEOWNERS\n",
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

describe("the protected-paths job in .github/workflows/protected-paths.yml", () => {
  // Runs the job's two `run:` blocks as GitHub runs a `shell: bash` step (bash -eo pipefail) with a
  // stub `gh`, real jq, and this tree's Stage 0. In CI the job runs the base branch's copy, so a
  // change to it is exercised here before it merges.
  const ROOT = resolve(import.meta.dirname, "../../..");
  const yaml = readFileSync(join(ROOT, ".github", "workflows", "protected-paths.yml"), "utf8");
  // Temp dir and stubs are created in beforeAll, so a filtered run that skips every test here
  // leaves nothing behind.
  let dir;
  let bin;
  let silentNode;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "trellis-protected-paths-job-"));
    bin = join(dir, "bin");
    silentNode = join(dir, "silent-node");
    mkdirSync(bin);
    mkdirSync(silentNode);
    writeFileSync(join(bin, "gh"), GH, { mode: 0o755 });
    writeFileSync(join(silentNode, "node"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const GH = [
    "#!/usr/bin/env bash",
    'printf "%s\\n" "$*" >> "$GH_LOG"',
    'case "$*" in',
    '  "api repos/o/r/pulls/7 --jq .changed_files") echo "$CHANGED" ;;',
    '  "api --paginate repos/o/r/pulls/7/files") [ -z "$GH_FAIL" ] || exit 1; cat "$PAGES" ;;',
    '  "api repos/o/r/issues/7/labels --jq .[].name") printf "%s\\n" $LABELS ;;',
    '  "api -X DELETE repos/o/r/issues/7/labels/protected-paths") ;;',
    '  "api -X POST repos/o/r/issues/7/labels -f labels[]=protected-paths") ;;',
    '  *) echo "unexpected gh call: $*" >&2; exit 99 ;;',
    "esac",
    "",
  ].join("\n");
  let cases = 0;

  /** The `run: |` block of the step named `name`, after asserting it is a `shell: bash` step. */
  function runBlock(name) {
    const start = yaml.indexOf(`      - name: ${name}\n`);
    const run = yaml.indexOf("        run: |\n", start);
    expect(start, `step "${name}"`).toBeGreaterThan(-1);
    expect(yaml.slice(start, run)).toContain("        shell: bash\n");
    const body = [];
    for (const line of yaml.slice(run + "        run: |\n".length).split("\n")) {
      if (line !== "" && !line.startsWith("          ")) break;
      body.push(line.slice(10));
    }
    return body.join("\n");
  }

  /** Runs both steps on the API pages `pages` (arrays of `{ filename, previous_filename? }`). */
  function job(pages, { labels = "", ghFail = "", pathPrefix = "" } = {}) {
    const temp = join(dir, `case-${++cases}`);
    mkdirSync(temp);
    writeFileSync(join(temp, "pages.json"), pages.map((page) => JSON.stringify(page)).join("\n"));
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      RUNNER_TEMP: temp,
      GITHUB_STEP_SUMMARY: join(temp, "summary.md"),
      GH_LOG: join(temp, "gh.log"),
      GH_TOKEN: "stub",
      REPO: "o/r",
      PR: "7",
      CHANGED: String(pages.flat().length),
      PAGES: join(temp, "pages.json"),
      LABELS: labels,
      GH_FAIL: ghFail,
    };
    const step = (name, path = env.PATH) => {
      const result = spawnSync(
        "bash",
        ["--noprofile", "--norc", "-eo", "pipefail", "-c", runBlock(name)],
        {
          cwd: ROOT,
          encoding: "utf8",
          env: { ...env, PATH: path },
        },
      );
      return { code: result.status, out: result.stdout + result.stderr };
    };
    const list = step("List changed files");
    if (list.code !== 0) return { list, check: null, gh: [], summary: "" };
    const check = step("Check protected paths", `${pathPrefix}${env.PATH}`);
    const read = (file) => {
      try {
        return readFileSync(join(temp, file), "utf8");
      } catch {
        return "";
      }
    };
    const gh = read("gh.log")
      .split("\n")
      .filter((call) => call.startsWith("api -X"));
    return { list, check, gh, summary: read("summary.md") };
  }

  it("keeps a newline in a name across pages and renames, labels the PR, exits 1", () => {
    const result = job([
      [{ filename: ".agents/skills/a\nb/SKILL.md" }, { filename: "README.md" }],
      [{ filename: "docs/new.md", previous_filename: "tools/old\r" }],
    ]);
    expect(result.list.code).toBe(0);
    expect(result.check).toEqual({
      code: 1,
      out:
        "protected paths touched; this change needs a human merge:\n" +
        '".agents/skills/a\\nb/SKILL.md" ← .agents/skills/*/SKILL.md\n' +
        '"tools/old\\r" ← tools/**\n',
    });
    expect(result.gh).toEqual([
      "api -X POST repos/o/r/issues/7/labels -f labels[]=protected-paths",
    ]);
    expect(result.summary).toContain('".agents/skills/a\\nb/SKILL.md" ← .agents/skills/*/SKILL.md');
  });

  it("counts NUL records, not lines, and removes a stale label when nothing is protected", () => {
    const result = job(
      [
        [{ filename: "README.md" }, { filename: "docs/ x.md " }],
        [{ filename: "docs/a\nb.md", previous_filename: "docs/old.md" }],
      ],
      { labels: "bug protected-paths" },
    );
    expect(result.check).toEqual({
      code: 0,
      out: "no protected paths touched (4 files checked)\n",
    });
    expect(result.gh).toEqual(["api -X DELETE repos/o/r/issues/7/labels/protected-paths"]);
  });

  it("accepts `(outside agentPaths)` hit lines: labels the PR and exits 1", () => {
    const result = job([[{ filename: "packages/core/src/a.ts" }, { filename: ".gitignore" }]]);
    expect(result.check).toEqual({
      code: 1,
      out:
        "protected paths touched; this change needs a human merge:\n" +
        ".gitignore ← (outside agentPaths)\n",
    });
    expect(result.gh).toEqual([
      "api -X POST repos/o/r/issues/7/labels -f labels[]=protected-paths",
    ]);
    expect(result.summary).toContain(".gitignore ← (outside agentPaths)");
  });

  it("fails closed when Stage 0 exits 0 without its result line", () => {
    const result = job([[{ filename: "README.md" }]], { pathPrefix: `${silentNode}:` });
    expect(result.check.code).toBe(1);
    expect(result.check.out).toContain(
      "::error::unexpected result from protected-paths.mjs (exit 0)",
    );
    expect(result.gh).toEqual([]);
  });

  it("fails the list step when the files API fails", () => {
    const result = job([[{ filename: "README.md" }]], { ghFail: "1" });
    expect(result.list.code).not.toBe(0);
    expect(result.check).toBeNull();
  });
});
