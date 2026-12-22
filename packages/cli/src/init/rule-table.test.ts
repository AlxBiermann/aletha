import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseGateConfig } from "@aletha/core";
import { afterAll, describe, expect, it } from "vitest";
import { runGate } from "../gate/index.ts";
import { runCli } from "../testing/index.ts";
import { hashOf } from "./setup/installed.ts";
import { runInit } from "./setup/run.ts";
import { runUpdate } from "./update/run.ts";

const BIN = resolve(import.meta.dirname, "../bin.ts");
const AGENTS = "AGENTS.md";
const GATE = ".aletha/gate.json";
const SCRATCH = mkdtempSync(join(tmpdir(), "aletha-init-table-"));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

const read = (dir: string, path: string) => readFileSync(join(dir, path), "utf8");
const rowIds = (dir: string) =>
  parseGateConfig(JSON.parse(read(dir, GATE))).checks.map(({ id }) => id);

function repo(files: Readonly<Record<string, string>> = {}, manifest: object = {}): string {
  const dir = mkdtempSync(join(SCRATCH, "repo-"));
  const all = { "package.json": JSON.stringify({ scripts: { test: "x" }, ...manifest }), ...files };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

function init(dir: string, harness = "claude"): string {
  const { code, out, err } = runInit({ root: dir, repo: "acme/x", harness });
  expect([code, err]).toEqual([0, []]);
  return out.join("\n");
}

const gate = (dir: string) =>
  runGate(GATE, { cwd: dir, env: process.env, cliEntry: BIN, only: ["rule-table"] });

describe("the enforcement table aletha init writes", { timeout: 60_000 }, () => {
  it.each(["claude", "omp", "cursor", "codex"])(
    "is green in a new repository with the harness %s",
    async (harness) => {
      const dir = repo();
      init(dir, harness);
      const text = read(dir, AGENTS);
      expect(text).toMatch(/\| The repository's own checks pass +\| `gate:test` +\|/);
      expect(text).toMatch(/\| A session on a ticket branch ends only .*\| `hook:stop` +\|/);
      expect(text).not.toMatch(/\| \*\*none\*\*/);
      expect(await gate(dir)).toMatchObject({ green: true });
      expect(runCli(["correct", "table", "--write", "--root", dir]).status).toBe(0);
      expect(read(dir, AGENTS)).toBe(text);
    },
  );

  it("turns red after a rule loses its enforcer", async () => {
    const dir = repo();
    init(dir);
    const config = JSON.parse(read(dir, GATE)) as { checks: { id: string }[] };
    config.checks = config.checks.filter(({ id }) => id !== "ratchet");
    writeFileSync(join(dir, GATE), JSON.stringify(config));
    const { green, report } = await gate(dir);
    expect(green).toBe(false);
    expect(report).toContain("**none** `gate:ratchet`");
    expect(report).toContain("fix: run `npx aletha correct table --write`");
  });

  it("names no harness hook when none is wired, and the boundaries on an Electron root", async () => {
    const dir = repo(
      { "src/main.js": "", "src/preload.js": "", "src/renderer.js": "" },
      { devDependencies: { electron: "45.4.1" } },
    );
    init(dir, "claude");
    expect(read(dir, AGENTS)).toContain("`gate:boundaries`");
    expect(await gate(dir)).toMatchObject({ green: true });
    const bare = repo();
    runInit({ root: bare, repo: "acme/x" });
    expect(read(bare, AGENTS)).not.toContain("hook:stop");
    expect(await gate(bare)).toMatchObject({ green: true });
  });
});

describe("a repository with an AGENTS.md of its own", { timeout: 60_000 }, () => {
  it("keeps it, prints the block to paste and plans no row", async () => {
    const own = "# Ours\n";
    const dir = repo({ [AGENTS]: own });
    const out = init(dir);
    expect(read(dir, AGENTS)).toBe(own);
    expect(rowIds(dir)).not.toContain("rule-table");
    const lines = out.split("\n").map((line) => line.replace(/^ {3}/, ""));
    const pasted = lines.slice(
      lines.indexOf("<!-- aletha:rules -->"),
      lines.indexOf("<!-- /aletha:rules -->") + 1,
    );
    expect(pasted.length).toBeGreaterThan(5);
    expect(out).toContain("`npx aletha update` adds the gate row");

    writeFileSync(join(dir, AGENTS), `${own}\n${pasted.join("\n")}\n`);
    expect(runUpdate({ root: dir }).code).toBe(0);
    expect(rowIds(dir)).toContain("rule-table");
    expect(await gate(dir)).toMatchObject({ green: true });
    expect(runUpdate({ root: dir, check: true }).code).toBe(0);
  });

  it("gets the row when the block is there already, and is not told to add a second one", () => {
    const dir = repo({ [AGENTS]: "<!-- aletha:rules -->\n<!-- /aletha:rules -->\n" });
    const out = init(dir);
    expect(out).toContain("## Working with the rules");
    expect(out).not.toMatch(/aletha:rules|## Rules/);
    expect(rowIds(dir)).toContain("rule-table");
  });

  it("is told the row to add when its own gate config lacks it, and new text names only rows it has", async () => {
    const own = {
      schema: 1,
      checks: [
        { id: "test", run: "x" },
        { id: "mine", run: "y" },
      ],
    };
    const dir = repo({ [GATE]: JSON.stringify(own) });
    const out = init(dir);
    const [row = ""] = /\{"id":"rule-table".*\}/.exec(out) ?? [];
    const text = read(dir, AGENTS);
    expect(text.match(/`gate:[a-z-]+`/g)).toEqual(["`gate:test`"]);
    writeFileSync(
      join(dir, GATE),
      JSON.stringify({ ...own, checks: [...own.checks, JSON.parse(row) as object] }),
    );
    expect(await gate(dir)).toMatchObject({ green: true });
  });
});

describe("aletha update", () => {
  it("brings the table and its row into a repository whose files nobody changed", () => {
    const dir = repo();
    init(dir);
    const manifestPath = ".aletha/installed.json";
    const config = JSON.parse(read(dir, GATE)) as { checks: { id: string }[] };
    // What an older Aletha left: neither the row nor the block, both recorded as written.
    config.checks = config.checks.filter(({ id }) => id !== "rule-table");
    const old = { [GATE]: JSON.stringify(config), [AGENTS]: "# Older text\n" };
    const manifest = JSON.parse(read(dir, manifestPath)) as {
      files: Record<string, { written: string; rendered: string }>;
    };
    for (const [path, text] of Object.entries(old)) {
      writeFileSync(join(dir, path), text);
      manifest.files[path] = { written: hashOf(text), rendered: hashOf(text) };
    }
    writeFileSync(join(dir, manifestPath), `${JSON.stringify(manifest, null, 2)}\n`);
    expect(runUpdate({ root: dir, check: true }).code).toBe(1);
    expect(runUpdate({ root: dir }).code).toBe(0);
    expect(rowIds(dir)).toContain("rule-table");
    expect(read(dir, AGENTS)).toContain("`gate:rule-table`");
    expect(runUpdate({ root: dir, check: true }).code).toBe(0);
  });

  it("does not call AGENTS.md behind when the repository adds a gate row of its own", () => {
    const dir = repo();
    init(dir);
    const config = JSON.parse(read(dir, GATE)) as { checks: object[] };
    config.checks.push({ id: "mine", run: "x" });
    writeFileSync(join(dir, GATE), JSON.stringify(config));
    const { out } = runUpdate({ root: dir, check: true });
    expect(out.join("\n")).not.toMatch(/will be replaced: AGENTS\.md/);
  });
});
