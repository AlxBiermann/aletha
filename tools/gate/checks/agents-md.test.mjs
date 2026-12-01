import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "../../lib/sh.mjs";
import { GATE_CONFIG, check, configIds, lintAgentsMd, workflowJobIds } from "./agents-md.mjs";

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
      ".omp/hooks/pre/aletha.ts":
        'import "../../../tools/hooks/command-guard.mjs"; spawnSync("tools/hooks/stop.mjs")',
    },
  },
  pathExists: (path) => ["eslint.config.js", ".githooks/pre-push"].includes(path),
};

function agentsMd(rows, padding = 0) {
  return [
    "# Aletha",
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
      expect.stringMatching(/^AGENTS\.md:11: hook:pre-edit: \.omp\/hooks\/pre\/aletha\.ts names/),
    ]);
    expect(errors[5]).toContain("`nope.js`");
  });

  it("rejects a hook a harness names only in a comment or another key, one line per file", () => {
    const hooks = {
      ...context.hooks,
      contents: {
        ".claude/settings.json": JSON.stringify({ note: "node tools/hooks/stop.mjs" }),
        ".omp/hooks/pre/aletha.ts":
          "// spawnSync(\"tools/hooks/stop.mjs\")\nimport '../../../tools/hooks/command-guard.mjs';\n",
      },
    };
    const errors = lintAgentsMd({ content: agentsMd(validRows), ...context, hooks });
    expect(errors).toEqual([
      'AGENTS.md:13: hook:command-guard: .claude/settings.json has no hook entry whose command runs tools/hooks/command-guard.mjs; fix: add {"type": "command", "command": "node \\"$CLAUDE_PROJECT_DIR/tools/hooks/command-guard.mjs\\" …"} with the arguments the script\'s usage names to a "hooks" event\'s "hooks" list, or drop the token',
      'AGENTS.md:13: hook:stop: .claude/settings.json has no hook entry whose command runs tools/hooks/stop.mjs; fix: add {"type": "command", "command": "node \\"$CLAUDE_PROJECT_DIR/tools/hooks/stop.mjs\\" …"} with the arguments the script\'s usage names to a "hooks" event\'s "hooks" list, or drop the token',
      'AGENTS.md:13: hook:stop: .omp/hooks/pre/aletha.ts names tools/hooks/stop.mjs in no string literal outside comments; fix: import it or spawn "../../../tools/hooks/stop.mjs" from a pi.on(…) handler there, or drop the token',
    ]);
  });

  it("requires the rules heading and table", () => {
    expect(lintAgentsMd({ content: "# Aletha\n", ...context })[0]).toContain("missing heading");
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

describe("configIds", () => {
  it("reads the row ids of a gate.json in file order", () => {
    const text = JSON.stringify({ schema: 1, checks: [{ id: "format" }, { id: "fresh-row" }] });
    expect(configIds(text, GATE_CONFIG)).toEqual({ ids: ["format", "fresh-row"] });
  });

  it.each([
    ["no JSON", "{ checks: [", /^\.aletha\/gate\.json: not JSON \(/],
    ["no checks list", JSON.stringify({ schema: 1 }), /^\.aletha\/gate\.json: no "checks" list$/],
    [
      "a row without an id",
      JSON.stringify({ checks: [{ id: "format" }, { run: "true" }] }),
      /^\.aletha\/gate\.json: checks\[1\] has no "id"$/,
    ],
    ["an empty id", JSON.stringify({ checks: [{ id: "" }] }), /checks\[0\] has no "id"$/],
    ["null", "null", /no "checks" list$/],
    [
      "an empty checks list",
      JSON.stringify({ checks: [] }),
      /^\.aletha\/gate\.json: "checks" lists no row$/,
    ],
  ])("refuses a gate.json with %s, naming the file", (_, text, error) => {
    expect(configIds(text, GATE_CONFIG).error).toMatch(error);
  });
});

/** A temp directory with `files` (path → content); `run` gets it and it is removed after. */
function withTree(files, run) {
  const dir = mkdtempSync(join(tmpdir(), "agents-md-"));
  try {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const config = (...ids) => JSON.stringify({ schema: 1, checks: ids.map((id) => ({ id })) });

/** `check` of a judged tree whose rule table names `tokens`, judged by a judge with `judgeIds`. */
function judge(tokens, { judgeIds = ["format"], judged = config("format") } = {}) {
  const table = { "AGENTS.md": agentsMd([`| A rule | ${tokens} |`]) };
  const own = judged === null ? table : { ...table, [GATE_CONFIG]: judged };
  return withTree({ [GATE_CONFIG]: config(...judgeIds) }, (judgeDir) =>
    withTree(own, (root) => check(root, judgeDir)),
  );
}

describe("check", () => {
  it("accepts a gate:<id> that only the judged tree's gate.json declares, read as data", () => {
    expect(judge("`gate:format` `gate:fresh`", { judged: config("format", "fresh") })).toEqual({
      status: "pass",
      output: "AGENTS.md ok",
    });
  });

  it("accepts a gate:<id> that only the judge's gate.json declares", () => {
    expect(judge("`gate:review`", { judgeIds: ["format", "review"] })).toEqual({
      status: "pass",
      output: "AGENTS.md ok",
    });
  });

  it("refuses a gate:<id> that neither gate.json declares, also one only the judged tree's tools/gate/run.mjs declares", () => {
    const result = withTree({ [GATE_CONFIG]: config("format") }, (judgeDir) =>
      withTree(
        {
          "AGENTS.md": agentsMd(["| A rule | `gate:fresh` |"]),
          [GATE_CONFIG]: config("format"),
          "tools/gate/run.mjs":
            'export const CHECKS = [\n  { id: "fresh", phase: "static" },\n];\n',
        },
        (root) => check(root, judgeDir),
      ),
    );
    expect(result.status).toBe("fail");
    expect(result.output).toContain('unknown gate check "gate:fresh"; known: gate:format');
  });

  it("is red on a missing, unreadable or id-less gate.json, naming the file", () => {
    expect(judge("`gate:format`", { judged: null })).toEqual({
      status: "fail",
      output: ".aletha/gate.json: cannot read it (ENOENT)",
    });
    expect(judge("`gate:format`", { judged: "{" }).output).toMatch(
      /^\.aletha\/gate\.json: not JSON \(/,
    );
    expect(judge("`gate:format`", { judged: config() }).output).toBe(
      '.aletha/gate.json: "checks" lists no row',
    );
    const directory = withTree({ [GATE_CONFIG]: config("format") }, (judgeDir) =>
      withTree(
        {
          "AGENTS.md": agentsMd(["| A rule | `gate:format` |"]),
          [`${GATE_CONFIG}/inside`]: "",
        },
        (root) => check(root, judgeDir),
      ),
    );
    expect(directory).toEqual({
      status: "fail",
      output: ".aletha/gate.json: cannot read it (EISDIR)",
    });
    const noJudge = withTree({}, (judgeDir) =>
      withTree({ "AGENTS.md": agentsMd(["| A rule | `gate:format` |"]) }, (root) => ({
        result: check(root, judgeDir),
        file: join(judgeDir, GATE_CONFIG),
      })),
    );
    expect(noJudge.result.status).toBe("fail");
    expect(noJudge.result.output).toContain(
      `the judge's .aletha/gate.json (${noJudge.file}): cannot read it (ENOENT)`,
    );
  });

  it("judges this repository by its own gate.json when judge and judged tree are one", () => {
    expect(check(ROOT, ROOT)).toEqual({ status: "pass", output: "AGENTS.md ok" });
  });
});
