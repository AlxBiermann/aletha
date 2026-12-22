import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../testing/index.ts";

const FIXTURES = resolve(import.meta.dirname, "../../../../fixtures/factory/automations");
const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function repository(): string {
  const cwd = mkdtempSync(join(tmpdir(), "aletha-factory-check-"));
  temps.push(cwd);
  mkdirSync(join(cwd, ".aletha"));
  return cwd;
}

describe("aletha factory check", () => {
  it("says off for every automation without a file", () => {
    const { status, stdout } = runCli(["factory", "check"], { cwd: repository() });
    expect(status).toBe(0);
    const [note, ...lines] = stdout.trimEnd().split("\n");
    expect(note).toBe("no .aletha/automations.json: every automation is off");
    expect(lines).toHaveLength(7);
    expect(lines.every((line) => line.endsWith(": off"))).toBe(true);
  });

  it("names an automation that is on and whose missing workflow nothing runs", () => {
    const cwd = repository();
    const file = join(cwd, ".aletha/automations.json");
    const on = { enabled: true };
    const automations = { merge: on, watch: on, revert: { enabled: false } };
    writeFileSync(file, JSON.stringify({ schema: 1, automations }));
    mkdirSync(join(cwd, ".github/workflows"), { recursive: true });
    writeFileSync(join(cwd, ".github/workflows/aletha-factory-watch.yml"), "name: x\n");
    const { status, stdout } = runCli(["factory", "check"], { cwd });
    expect(status).toBe(0);
    expect(stdout.split("\n").slice(0, 4)).toEqual([
      "merge: on",
      "merge: nothing runs it: no .github/workflows/aletha-factory-merge.yml (print it with aletha factory workflow merge)",
      "watch: on",
      "revert: off",
    ]);
  });

  it("refuses a file that is not JSON or cannot be read instead of calling it off", () => {
    const cwd = repository();
    const file = join(cwd, ".aletha/automations.json");
    writeFileSync(file, "{");
    const broken = runCli(["factory", "check"], { cwd });
    expect([broken.status, broken.stdout]).toEqual([1, ""]);
    expect(broken.stderr).toContain("(root): not JSON");
    rmSync(file);
    mkdirSync(file);
    const folder = runCli(["factory", "check"], { cwd });
    expect([folder.status, folder.stdout]).toEqual([1, ""]);
    expect(folder.stderr).toContain("cannot read");
  });

  it("refuses a named file that is missing, and reads an absolute path as one", () => {
    const cwd = repository();
    const typo = runCli(["factory", "check", ".aletha/automation.json"], { cwd });
    expect([typo.status, typo.stdout, typo.stderr]).toEqual([
      1,
      "",
      "factory check: no file .aletha/automation.json\n",
    ]);
    const invalid = runCli(["factory", "check", join(FIXTURES, "invalid.json")], { cwd });
    expect([invalid.status, invalid.stdout]).toEqual([1, ""]);
    expect(invalid.stderr).toContain("automations.deploy: unknown key");
  });

  it("starts nothing for an automation that is off or without a log to look into", () => {
    const cwd = repository();
    cpSync(join(FIXTURES, "valid.json"), join(cwd, ".aletha/automations.json"));
    const env = { ...process.env, GITHUB_TOKEN: "", GH_TOKEN: "" };
    const off = runCli(["factory", "admit", "fuzz", "--subject", "#1"], { cwd, env });
    expect([off.status, off.stderr]).toEqual([
      1,
      "factory: fuzz is off in .aletha/automations.json\n",
    ]);
    const merge = runCli(["factory", "admit", "merge", "--subject", "#1"], { cwd, env });
    expect(merge.status).toBe(1);
    expect(merge.stderr).toContain("one of maps, cleanup, signals, fuzz");
  });
});
