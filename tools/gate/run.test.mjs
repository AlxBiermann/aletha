import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CHECKS, PHASES, parseArgs, selectChecks } from "./run.mjs";
import { ROOT } from "../lib/sh.mjs";

const ids = (checks) => checks.map((c) => c.id);

describe("phase", () => {
  it("every check declares the phase static or exec", () => {
    expect(PHASES).toEqual(["static", "exec"]);
    for (const check of CHECKS) expect(PHASES, check.id).toContain(check.phase);
  });

  it("test is the exec phase", () => {
    expect(CHECKS.find((c) => c.id === "test")?.phase).toBe("exec");
  });

  it("--phase static selects every check except test, in registry order", () => {
    const { checks, error } = selectChecks(parseArgs(["--phase", "static"]));
    expect(error).toBeUndefined();
    expect(ids(checks)).toEqual(ids(CHECKS).filter((id) => id !== "test"));
  });

  it("--phase exec --only test selects test", () => {
    const { checks, error } = selectChecks(parseArgs(["--phase", "exec", "--only", "test"]));
    expect(error).toBeUndefined();
    expect(ids(checks)).toEqual(["test"]);
  });

  it("--phase static --only test selects nothing and is rejected", () => {
    const options = parseArgs(["--phase=static", "--only=test"]);
    expect(options.error).toBeUndefined();
    const { checks, error } = selectChecks(options);
    expect(checks).toBeUndefined();
    expect(error).toMatch(/selects no check \(test is exec\)/);
  });

  it("an unknown or missing phase is rejected with the valid ones", () => {
    expect(parseArgs(["--phase", "nope"]).error).toBe('unknown phase "nope"; valid: static, exec');
    expect(parseArgs(["--phase"]).error).toMatch(/unknown phase ""/);
  });

  it("no flags select every check of every phase", () => {
    const options = parseArgs([]);
    expect(options).toEqual({ only: null, phase: null, root: ROOT, fix: false });
    expect(ids(selectChecks(options).checks)).toEqual(ids(CHECKS));
  });
});

describe("--root", () => {
  let dir;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("resolves the judged tree against the working directory", () => {
    dir = mkdtempSync(join(tmpdir(), "gate-root-"));
    expect(parseArgs(["--root", "missing"], dir).error).toMatch(/is not a directory/);
    expect(parseArgs(["--root", dir]).root).toBe(dir);
    expect(parseArgs(["--root=."], dir).root).toBe(dir);
  });

  it("rejects a missing value and a file", () => {
    dir = mkdtempSync(join(tmpdir(), "gate-root-"));
    writeFileSync(join(dir, "file"), "");
    expect(parseArgs(["--root"]).error).toMatch(/--root needs a directory/);
    expect(parseArgs(["--root", join(dir, "file")]).error).toMatch(/is not a directory/);
  });
});

describe("the required gate job in .github/workflows/gate.yml", () => {
  const yaml = readFileSync(join(ROOT, ".github", "workflows", "gate.yml"), "utf8");
  const job = /^ {2}gate:\n([\s\S]*?)(?=^ {2}\S)/m.exec(yaml)?.[1] ?? "";

  it("checks repo files before it installs pr/, so no tracked node_modules is ever loaded", () => {
    const repoFiles = job.indexOf("--only repo-files --root pr");
    const install = job.indexOf("pnpm install");
    expect(repoFiles).toBeGreaterThan(-1);
    expect(install).toBeGreaterThan(repoFiles);
  });

  it("restores no dependency cache, which a PR-scope run could have written", () => {
    expect(job).toContain("node-version-file: base/.nvmrc");
    expect(job).not.toMatch(/^\s+(cache|cache-dependency-path):/m);
    expect(job).not.toMatch(/uses:\s*actions\/cache/);
  });
});
