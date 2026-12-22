import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runGate } from "./index.ts";

const BIN = resolve(import.meta.dirname, "../bin.ts");
const SCRATCH = mkdtempSync(join(tmpdir(), "aletha-gate-table-"));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

const CHECK = { id: "rule-table", use: "aletha/rule-table", group: "guardrails" };
const agents = (enforcer: string) =>
  `<!-- aletha:rules -->\n| Rule | Enforced by |\n| --- | --- |\n| A | \`${enforcer}\` |\n<!-- /aletha:rules -->\n`;

/** A folder with a gate of the rule-table row and `extra`, and an `AGENTS.md` naming `enforcer`. */
function folder(enforcer: string, extra: object[] = []): string {
  const dir = mkdtempSync(join(SCRATCH, "tree-"));
  const files = {
    ".aletha/gate.json": JSON.stringify({ schema: 1, checks: [CHECK, ...extra] }),
    ".aletha/corrections.jsonl": "",
    "AGENTS.md": agents(enforcer),
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

const LINT = { id: "lint", run: "true" };
const gate = (cwd: string, options: { root?: string; cliEntry?: string } = {}) =>
  runGate(".aletha/gate.json", {
    cwd,
    env: process.env,
    cliEntry: BIN,
    only: ["rule-table"],
    ...options,
  });

describe("the built-in aletha/rule-table", { timeout: 60_000 }, () => {
  it("reads the judged tree's AGENTS.md and gate config, not the judge's", async () => {
    const judge = folder("gate:gone");
    const good = folder("gate:lint", [LINT]);
    expect(await gate(judge, { root: good })).toMatchObject({ green: true });
    const red = await gate(good, { root: judge });
    expect(red.green).toBe(false);
    expect(red.report).toContain("AGENTS.md: the table lacks the row: A | **none** `gate:gone`");
    expect(red.report.match(/correct table --write/g)).toHaveLength(1);
  });

  it("is red when the command exits 0 without its result line", async () => {
    const silent = join(SCRATCH, "silent.mjs");
    writeFileSync(silent, "");
    const { green, report } = await gate(folder("gate:rule-table"), { cliEntry: silent });
    expect(green).toBe(false);
    expect(report).toContain("aletha correct table exited 0 without its result line");
  });

  it("is red without the block", async () => {
    const dir = folder("gate:rule-table");
    writeFileSync(join(dir, "AGENTS.md"), "# Guide\n");
    expect(await gate(dir)).toMatchObject({ green: false });
  });
});
