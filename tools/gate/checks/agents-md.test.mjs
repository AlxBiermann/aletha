import { describe, expect, it } from "vitest";
import { lintAgentsMd, workflowJobIds } from "./agents-md.mjs";

const context = {
  checkIds: ["format", "lint", "evidence"],
  workflowJobs: ["gate", "protected-paths"],
  hooks: {
    files: ["stop", "command-guard"],
    claudeSettings: '"command": "node tools/hooks/stop.mjs" … "tools/hooks/command-guard.mjs"',
    ompHook: 'import "../../../tools/hooks/command-guard.mjs"; spawnSync("tools/hooks/stop.mjs")',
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
    expect(errors).toHaveLength(4);
    expect(errors[0]).toContain("at least one");
    expect(errors[1]).toContain('unknown CI job "ci:deploy"');
    expect(errors[2]).toContain("tools/hooks/pre-edit.mjs does not exist");
    expect(errors[3]).toContain("`nope.js`");
  });

  it("rejects a hook that a harness does not reference", () => {
    const hooks = { ...context.hooks, ompHook: "" };
    const errors = lintAgentsMd({ content: agentsMd(validRows), ...context, hooks });
    expect(errors.join("\n")).toContain(".omp/hooks/pre/trellis.ts does not reference stop.mjs");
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
