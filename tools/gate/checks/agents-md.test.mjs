import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHECKS } from "../run.mjs";
import {
  GATE_RUNNER,
  check,
  declaredCheckIds,
  lintAgentsMd,
  workflowJobIds,
} from "./agents-md.mjs";

const context = {
  checkIds: ["format", "lint", "evidence"],
  workflowJobs: ["gate", "protected-paths"],
  hooks: {
    files: ["stop", "command-guard"],
    contents: {
      ".claude/settings.json": JSON.stringify({
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: "node tools/hooks/stop.mjs" }] }],
          PreToolUse: [
            { hooks: [{ type: "command", command: "node tools/hooks/command-guard.mjs" }] },
          ],
        },
      }),
      ".omp/hooks/pre/trellis.ts":
        'import "../../../tools/hooks/command-guard.mjs"; spawnSync("tools/hooks/stop.mjs")',
    },
  },
  pathExists: (path) => ["eslint.config.js", ".githooks/pre-push"].includes(path),
};

function agentsMd(rows, padding = 0) {
  return [
    "# Trellis",
    "",
    "## Rules and what enforces them",
    "",
    "A rule without an enforcer is a defect.",
    "",
    "| Rule | Enforced by |",
    "| --- | --- |",
    ...rows,
    "",
    "## Next",
    ...Array.from({ length: padding }, () => "filler"),
    "",
  ].join("\n");
}

const validRows = [
  "| Formatted and lint-clean | `gate:format` `gate:lint` |",
  "| No inline suppressions   | `eslint.config.js`        |",
  "| Proofs are current       | `gate:evidence` `ci:gate` |",
  "| No push on red           | `.githooks/pre-push`      |",
  "| Guarded commands         | `hook:command-guard` `hook:stop` |",
];

describe("lintAgentsMd", () => {
  it("accepts a table whose tokens all resolve", () => {
    expect(lintAgentsMd({ content: agentsMd(validRows), ...context })).toEqual([]);
  });

  it("rejects an unknown gate: token", () => {
    const content = agentsMd([...validRows, "| x | `gate:nope` |"]);
    const errors = lintAgentsMd({ content, ...context });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^AGENTS\.md:14: unknown gate check "gate:nope"/);
  });

  it("rejects a file over 120 lines", () => {
    const content = agentsMd(validRows, 0);
    const lineCount = content.split("\n").length - 1;
    const errors = lintAgentsMd({ content: agentsMd(validRows, 121 - lineCount), ...context });
    expect(errors).toEqual([expect.stringContaining("121 lines, at most 120")]);
    expect(lintAgentsMd({ content: agentsMd(validRows, 120 - lineCount), ...context })).toEqual([]);
  });

  it("rejects rows without tokens, unknown jobs, hooks, and paths", () => {
    const rows = [
      "| a | nothing |",
      "| b | `ci:deploy` |",
      "| c | `hook:pre-edit` |",
      "| d | `nope.js` |",
    ];
    const errors = lintAgentsMd({ content: agentsMd(rows), ...context });
    expect(errors).toHaveLength(6);
    expect(errors[0]).toContain("at least one");
    expect(errors[1]).toContain('unknown CI job "ci:deploy"');
    expect(errors.slice(2, 5)).toEqual([
      "AGENTS.md:11: hook:pre-edit: tools/hooks/pre-edit.mjs does not exist; fix: add the script or drop the token",
      expect.stringMatching(/^AGENTS\.md:11: hook:pre-edit: \.claude\/settings\.json has no hook/),
      expect.stringMatching(/^AGENTS\.md:11: hook:pre-edit: \.omp\/hooks\/pre\/trellis\.ts names/),
    ]);
    expect(errors[5]).toContain("`nope.js`");
  });

  it("rejects a hook a harness names only in a comment or another key, one line per file", () => {
    const hooks = {
      ...context.hooks,
      contents: {
        ".claude/settings.json": JSON.stringify({ note: "node tools/hooks/stop.mjs" }),
        ".omp/hooks/pre/trellis.ts":
          "// spawnSync(\"tools/hooks/stop.mjs\")\nimport '../../../tools/hooks/command-guard.mjs';\n",
      },
    };
    const errors = lintAgentsMd({ content: agentsMd(validRows), ...context, hooks });
    expect(errors).toEqual([
      'AGENTS.md:13: hook:command-guard: .claude/settings.json has no hook entry whose command runs tools/hooks/command-guard.mjs; fix: add {"type": "command", "command": "node \\"$CLAUDE_PROJECT_DIR/tools/hooks/command-guard.mjs\\" …"} with the arguments the script\'s usage names to a "hooks" event\'s "hooks" list, or drop the token',
      'AGENTS.md:13: hook:stop: .claude/settings.json has no hook entry whose command runs tools/hooks/stop.mjs; fix: add {"type": "command", "command": "node \\"$CLAUDE_PROJECT_DIR/tools/hooks/stop.mjs\\" …"} with the arguments the script\'s usage names to a "hooks" event\'s "hooks" list, or drop the token',
      'AGENTS.md:13: hook:stop: .omp/hooks/pre/trellis.ts names tools/hooks/stop.mjs in no string literal outside comments; fix: import it or spawn "../../../tools/hooks/stop.mjs" from a pi.on(…) handler there, or drop the token',
    ]);
  });

  it("requires the rules heading and table", () => {
    expect(lintAgentsMd({ content: "# Trellis\n", ...context })[0]).toContain("missing heading");
    const noTable = "## Rules and what enforces them\n\nprose\n\n## Next\n| a | `gate:lint` |\n";
    expect(lintAgentsMd({ content: noTable, ...context })[0]).toContain("no table");
  });
});

describe("workflowJobIds", () => {
  it("reads only keys inside the jobs block", () => {
    const yaml = [
      "name: gate",
      "on:",
      "  push:",
      "permissions:",
      "  contents: read",
      "jobs:",
      "  gate:",
      "    runs-on: ubuntu-latest",
      "  main-red:",
      "    needs: gate",
    ].join("\n");
    expect(workflowJobIds(yaml)).toEqual(["gate", "main-red"]);
  });
});

describe("declaredCheckIds", () => {
  it("reads exactly the CHECKS ids from the gate runner's source", () => {
    const source = readFileSync(join(import.meta.dirname, "..", "..", "..", GATE_RUNNER), "utf8");
    expect(declaredCheckIds(source)).toEqual(CHECKS.map((c) => c.id));
  });

  it("reads only entry lines inside the CHECKS block", () => {
    const source = [
      'const OTHER = [\n  { id: "before" },\n];',
      "export const CHECKS = [",
      '  { id: "one", phase: "static" },',
      "  {",
      '    id: "two-words",',
      "  },",
      '  // id: "commented"',
      '  { other: 1, id: "inline" },',
      '    id: "Upper",',
      "];",
      'const AFTER = [\n  { id: "after" },\n];',
    ].join("\n");
    expect(declaredCheckIds(source)).toEqual(["one", "two-words"]);
  });

  it("declares nothing without a CHECKS block", () => {
    expect(declaredCheckIds('const X = [\n  { id: "loose" },\n];\n')).toEqual([]);
  });
});

describe("check", () => {
  it("accepts gate ids declared by the judged tree's runner, read as text", () => {
    const root = mkdtempSync(join(tmpdir(), "agents-md-"));
    try {
      writeFileSync(join(root, "AGENTS.md"), agentsMd(["| New check | `gate:fresh` |"]));
      expect(check(["format"], root)).toMatchObject({ status: "fail" });
      expect(check(["format"], root).output).toContain('unknown gate check "gate:fresh"');
      mkdirSync(join(root, "tools", "gate"), { recursive: true });
      // Importing this file would exit; the check must only read it.
      writeFileSync(
        join(root, GATE_RUNNER),
        'process.exit(3);\nexport const CHECKS = [\n  { id: "fresh", phase: "static" },\n];\n',
      );
      expect(check(["format"], root)).toEqual({ status: "pass", output: "AGENTS.md ok" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
