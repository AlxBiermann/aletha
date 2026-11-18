// Stage 0 gate: `pnpm gate [--only a,b] [--fix]`. Same command in stop hook, pre-push, and CI.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as agentsMd from "./checks/agents-md.mjs";
import * as corrections from "./checks/corrections.mjs";
import * as evidence from "./checks/evidence.mjs";
import * as repoFiles from "./checks/repo-files.mjs";
import * as skills from "./checks/skills.mjs";
import { ROOT, run } from "../lib/sh.mjs";
import { reviewCheck } from "../review.mjs";

const MAX_OUTPUT_LINES = 40;
const TOOL_ENV = { NO_COLOR: "1", FORCE_COLOR: "0" };
// Every tool gets its config path: a tool that searches for its own config would also pick up an
// unprotected nested one (`packages/x/eslint.config.js`, `packages/x/.prettierrc`, `.editorconfig`).
const PRETTIER_CONFIG = [
  "--config",
  ".prettierrc.json",
  "--ignore-path",
  ".prettierignore",
  "--no-editorconfig",
];
const ESLINT_CONFIG = ["--config", "eslint.config.js"];
const VITEST_CONFIG = ["--config", "vitest.config.ts"];

/** Runs `node_modules/.bin/<name>` in ROOT; a missing binary is a red check. */
function tool(name, args) {
  const bin = join(ROOT, "node_modules", ".bin", name);
  if (!existsSync(bin)) {
    return { status: "fail", output: `node_modules/.bin/${name} not found; run \`pnpm install\`` };
  }
  const result = run(bin, args, { env: TOOL_ENV });
  return { status: result.code === 0 ? "pass" : "fail", output: result.out };
}

function packageTsconfigs() {
  const packagesDir = join(ROOT, "packages");
  if (!existsSync(packagesDir)) return [];
  return readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `packages/${entry.name}/tsconfig.json`)
    .filter((file) => existsSync(join(ROOT, file)))
    .sort();
}

function typecheck() {
  const configs = packageTsconfigs();
  if (configs.length === 0) return { status: "skip", reason: "no packages/*/tsconfig.json" };
  const results = configs.map((config) => ({ config, ...tool("tsc", ["--noEmit", "-p", config]) }));
  const failed = results.filter((result) => result.status === "fail");
  return failed.length === 0
    ? { status: "pass" }
    : { status: "fail", output: failed.map((r) => `${r.config}:\n${r.output}`).join("\n") };
}

function boundaries() {
  const roots = ["packages", "tools"].filter((dir) => existsSync(join(ROOT, dir)));
  if (roots.length === 0) return { status: "skip", reason: "neither packages/ nor tools/ exists" };
  return tool("depcruise", ["--config", ".dependency-cruiser.cjs", ...roots]);
}

export const CHECKS = [
  {
    id: "format",
    fix: "pnpm gate --fix",
    run: () => tool("prettier", [...PRETTIER_CONFIG, "--check", "."]),
  },
  {
    id: "lint",
    fix: "follow the rule message; exceptions only via a ticket that changes eslint.config.js",
    run: () => tool("eslint", [...ESLINT_CONFIG, ".", "--max-warnings", "0"]),
  },
  { id: "typecheck", fix: null, run: typecheck },
  {
    id: "test",
    fix: null,
    run: () => tool("vitest", ["run", ...VITEST_CONFIG, "--reporter=dot"]),
  },
  {
    id: "boundaries",
    fix: "keep the dependency direction described in docs/architecture.md",
    run: boundaries,
  },
  {
    id: "repo-files",
    fix: "agent instructions live in AGENTS.md; delete CLAUDE.md. Of two paths that differ only by case, keep one",
    run: () => repoFiles.check(),
  },
  { id: "skills", fix: "correct the SKILL.md frontmatter", run: () => skills.check() },
  {
    id: "agents-md",
    fix: "add the enforcer or delete the rule",
    run: () => agentsMd.check(CHECKS.map((c) => c.id)),
  },
  {
    id: "corrections",
    fix: "line format: see the `correct` skill",
    run: () => corrections.check(),
  },
  {
    id: "evidence",
    fix: 'node tools/evidence.mjs run <P-id> "<claim>" -- <command>, or node tools/evidence.mjs rerun',
    run: () => evidence.check(),
  },
  {
    id: "review",
    fix: "have a second agent review the diff and record review.json: follow the review-pr skill (.agents/skills/review-pr/SKILL.md)",
    run: () => reviewCheck(),
  },
];

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, "g");

function outputExcerpt(output) {
  const lines = (output ?? "").replace(ANSI, "").replace(/\r\n/g, "\n").trim().split("\n");
  if (lines.length === 1 && lines[0] === "") return ["(no output)"];
  if (lines.length <= MAX_OUTPUT_LINES) return lines;
  return [
    ...lines.slice(0, MAX_OUTPUT_LINES),
    `… ${lines.length - MAX_OUTPUT_LINES} more lines (run the check alone to see all)`,
  ];
}

function parseArgs(argv) {
  const ids = CHECKS.map((c) => c.id);
  const options = { only: null, fix: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--fix") options.fix = true;
    else if (arg === "--only" || arg.startsWith("--only=")) {
      const value = arg === "--only" ? argv[++i] : arg.slice("--only=".length);
      const selected = (value ?? "")
        .split(",")
        .map((id) => id.trim())
        .filter((id) => id !== "");
      const unknown = selected.filter((id) => !ids.includes(id));
      if (selected.length === 0 || unknown.length > 0) {
        return {
          error: `unknown check id(s): ${unknown.join(", ") || "(none given)"}; valid: ${ids.join(", ")}`,
        };
      }
      options.only = selected;
    } else {
      return { error: `unknown argument "${arg}"; usage: pnpm gate [--only a,b] [--fix]` };
    }
  }
  return options;
}

/** Runs the selected checks and returns `{ report, green }`. */
export function runGate({ only = null, fix = false } = {}) {
  const lines = [];
  if (fix) {
    // Missing binaries surface again as red format/lint checks below.
    tool("prettier", [...PRETTIER_CONFIG, "--write", "."]);
    tool("eslint", [...ESLINT_CONFIG, ".", "--fix"]);
  }
  const selected = only ? CHECKS.filter((c) => only.includes(c.id)) : CHECKS;
  const results = selected.map((check) => {
    let result;
    try {
      result = check.run();
    } catch (error) {
      result = { status: "fail", output: error.stack ?? String(error) };
    }
    return { check, result };
  });

  for (const { check, result } of results) {
    if (result.status === "pass") lines.push(`✔ ${check.id}`);
    else if (result.status === "skip") lines.push(`– ${check.id} (${result.reason})`);
    else lines.push(`✖ ${check.id}`);
  }
  const red = results.filter(({ result }) => result.status === "fail");
  for (const { check, result } of red) {
    lines.push("", `✖ ${check.id}`, ...outputExcerpt(result.output));
    if (check.fix) lines.push(`fix: ${check.fix}`);
  }
  const green = red.length === 0;
  lines.push("", green ? "gate: GREEN" : `gate: RED (${red.map((r) => r.check.id).join(", ")})`);
  return { report: lines.join("\n"), green };
}

if (import.meta.main) {
  const options = parseArgs(process.argv.slice(2));
  if (options.error) {
    console.error(options.error);
    process.exit(1);
  }
  const { report, green } = runGate(options);
  console.log(report);
  process.exitCode = green ? 0 : 1;
}
