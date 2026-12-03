import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CHECKS, PHASES, parseArgs, runGate, runRow, selectChecks } from "./run.mjs";
import { ROOT } from "../lib/sh.mjs";

const ids = (checks) => checks.map((c) => c.id);

describe("phase", () => {
  it("every check declares the phase static or exec", () => {
    expect(PHASES).toEqual(["static", "exec"]);
    for (const check of CHECKS) expect(PHASES, check.id).toContain(check.phase);
  });

  it("no check is exec since #393: the test row runs tools/gate/checks/test.mjs", () => {
    expect(CHECKS.filter((c) => c.phase === "exec")).toEqual([]);
  });

  it("--phase static selects every check, in registry order", () => {
    const { checks, error } = selectChecks(parseArgs(["--phase", "static"]));
    expect(error).toBeUndefined();
    expect(ids(checks)).toEqual(ids(CHECKS));
  });

  it("--phase exec selects nothing and is rejected, with and without --only", () => {
    const every = CHECKS.map((c) => `${c.id} is static`).join(", ");
    expect(selectChecks(parseArgs(["--phase", "exec"]))).toEqual({
      error: `--phase exec selects no check (${every})`,
    });
    const options = parseArgs(["--phase=exec", "--only=evidence"]);
    expect(options.error).toBeUndefined();
    expect(selectChecks(options)).toEqual({
      error: "--phase exec with --only selects no check (evidence is static)",
    });
  });

  it("the five swapped checks and --fix are no longer Stage 0's", () => {
    for (const id of ["format", "lint", "typecheck", "test", "boundaries"]) {
      expect(parseArgs(["--only", id]).error).toMatch(
        new RegExp(`^unknown check id\\(s\\): ${id};`),
      );
    }
    expect(parseArgs(["--fix"]).error).toMatch(/^unknown argument "--fix"; usage: /);
  });

  it("an unknown or missing phase is rejected with the valid ones", () => {
    expect(parseArgs(["--phase", "nope"]).error).toBe('unknown phase "nope"; valid: static, exec');
    expect(parseArgs(["--phase"]).error).toMatch(/unknown phase ""/);
  });

  it("no flags select every check of every phase", () => {
    const options = parseArgs([]);
    expect(options).toEqual({
      only: null,
      phase: null,
      row: null,
      root: ROOT,
      durations: false,
    });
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

describe("check durations", () => {
  /** A passing, a skipped and a red check, none of which runs anything. */
  const checks = [
    { id: "a", fix: null, run: () => ({ status: "pass" }) },
    { id: "b", fix: null, run: () => ({ status: "skip", reason: "nothing to do" }) },
    { id: "c", fix: "fix c", run: () => ({ status: "fail", output: "boom\n" }) },
  ];
  /** A clock (milliseconds) that returns `ticks` in order: start and end of each check. */
  const clockOf = (ticks) => () => ticks.shift();
  const ticks = () => [0, 1234, 2000, 2000, 2000, 65432];

  it("check durations off: the report is byte-identical to the one without the option", () => {
    const today = "✔ a\n– b (nothing to do)\n✖ c\n\n✖ c\nboom\nfix: fix c\n\ngate: RED (c)";
    expect(runGate({ checks, root: ROOT, clock: clockOf(ticks()) })).toEqual({
      report: today,
      green: false,
    });
    expect(runGate({ checks, root: ROOT, durations: false }).report).toBe(today);
  });

  it("check durations on: each check line ends with its seconds, one decimal", () => {
    const { report, green } = runGate({
      checks,
      root: ROOT,
      durations: true,
      clock: clockOf(ticks()),
    });
    expect(green).toBe(false);
    expect(report).toBe(
      "✔ a (1.2 s)\n– b (nothing to do) (0.0 s)\n✖ c (63.4 s)\n\n✖ c\nboom\nfix: fix c\n\ngate: RED (c)",
    );
  });

  it("check durations: a check that throws is red and still timed", () => {
    const throwing = () => {
      throw new Error("thrown");
    };
    const { report } = runGate({
      checks: [{ id: "t", fix: null, run: throwing }],
      root: ROOT,
      durations: true,
      clock: clockOf([0, 500]),
    });
    expect(report).toMatch(/^✖ t \(0\.5 s\)\n\n✖ t\nError: thrown\n/);
  });

  it("check durations: --durations sets the option, which is off by default", () => {
    expect(parseArgs(["--phase", "static", "--durations"])).toMatchObject({
      phase: "static",
      durations: true,
    });
    expect(parseArgs([])).toMatchObject({ durations: false });
    expect(parseArgs(["--durations=1"]).error).toMatch(/unknown argument "--durations=1"/);
  });

  it("check durations: the exec gate step of gate-exec passes --durations", () => {
    const yaml = readFileSync(join(ROOT, ".github", "workflows", "gate.yml"), "utf8");
    const job = /^ {2}gate-exec:\n([\s\S]*?)(?=^ {2}\S)/m.exec(yaml)?.[1] ?? "";
    expect(job).toMatch(/^ +pnpm gate --phase exec --durations 2>&1 \| tee /m);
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

describe("--row: one check for a row of .aletha/gate.json", () => {
  const ROW_ALONE = "--row takes one check id and no --only, --phase or --durations";
  let dir;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  /**
   * `evidence`, the one check left since #599, on a folder that is no git work tree, as CI's
   * job on the pull request branch `agent/999-probe` sees it (`GITHUB_HEAD_REF` counts only under
   * `GITHUB_ACTIONS`): no `.aletha/evidence/999/evidence.json` and no merge base, two lines. An
   * evidence run's marker would make the check skip, so the env drops it.
   */
  const BRANCH_ENV = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([key]) => key !== "ALETHA_EVIDENCE_RUN"),
    ),
    GITHUB_ACTIONS: "true",
    GITHUB_HEAD_REF: "agent/999-probe",
  };
  const emptyTree = () => {
    dir = mkdtempSync(join(tmpdir(), "gate-row-"));
    return dir;
  };

  /** `node tools/gate/run.mjs --row <id> --root <root>` as a row runs it. */
  const row = (id, root, env = BRANCH_ENV) =>
    spawnSync(
      process.execPath,
      [join(ROOT, "tools", "gate", "run.mjs"), "--row", id, "--root", root],
      { encoding: "utf8", env },
    );

  /**
   * The product's report of one red row whose command printed `output` (at most 40 lines, no
   * ANSI codes): packages/cli/src/gate/run-report.ts trims the output and puts it under `✖ <id>`,
   * then the row's `fix:` line and the last line.
   */
  const productReport = (id, output, fix) =>
    [
      `✖ ${id}`,
      "",
      `✖ ${id}`,
      ...output.trim().split("\n"),
      `fix: ${fix}`,
      "",
      `gate: RED (${id})`,
    ].join("\n");

  it("selects the one check, with --root, and nothing else", () => {
    dir = mkdtempSync(join(tmpdir(), "gate-row-"));
    expect(parseArgs(["--row", "evidence", "--root", dir])).toEqual({
      only: null,
      phase: null,
      row: "evidence",
      root: dir,
      durations: false,
    });
    expect(parseArgs(["--row=evidence"]).row).toBe("evidence");
  });

  it("refuses --only, --phase, --durations, a second id and a second --row", () => {
    for (const argv of [
      ["--row", "evidence", "--only", "evidence"],
      ["--only", "evidence", "--row", "evidence"],
      ["--row", "evidence", "--phase", "static"],
      ["--durations", "--row", "evidence"],
      ["--row", "evidence,evidence"],
      ["--row", "evidence", "--row", "evidence"],
    ]) {
      expect(parseArgs(argv), argv.join(" ")).toEqual({ error: ROW_ALONE });
    }
  });

  it("refuses an unknown or missing id with Stage 0's refusal", () => {
    const valid = CHECKS.map((c) => c.id).join(", ");
    expect(parseArgs(["--row", "nope"])).toEqual({
      error: `unknown check id(s): nope; valid: ${valid}`,
    });
    expect(parseArgs(["--row"])).toEqual({
      error: `unknown check id(s): (none given); valid: ${valid}`,
    });
  });

  it("returns only the check's own output: a red check's output, a skip's reason, nothing on pass", () => {
    const of = (run) => runRow({ id: "x", fix: "fix x", run }, { root: ROOT });
    expect(of(() => ({ status: "fail", output: "boom\n" }))).toEqual({
      output: "boom\n",
      green: false,
    });
    expect(of(() => ({ status: "skip", reason: "nothing to do" }))).toEqual({
      output: "nothing to do",
      green: true,
    });
    expect(of(() => ({ status: "pass", output: "all fine" }))).toEqual({ output: "", green: true });
    const thrown = of(() => {
      throw new Error("thrown");
    });
    expect(thrown.green).toBe(false);
    expect(thrown.output).toMatch(/^Error: thrown\n/);
  });

  it("the report the product builds from a red row's output is Stage 0's report of the check", () => {
    const multiline = { id: "x", fix: "fix x", run: () => ({ status: "fail", output: "a\nb\n" }) };
    expect(runGate({ checks: [multiline], root: ROOT }).report).toBe(
      productReport("x", runRow(multiline).output, "fix x"),
    );
    const root = emptyTree();
    const check = CHECKS.find((c) => c.id === "evidence");
    const { output, green } = runRow(check, { root, env: BRANCH_ENV });
    expect(green).toBe(false);
    expect(output.split("\n")).toHaveLength(2);
    expect(runGate({ checks: [check], root, env: BRANCH_ENV }).report).toBe(
      productReport("evidence", output, check.fix),
    );
  });

  it("the command judges --root and prints no status, fix or gate line", () => {
    // A bundle only the temp root holds, whose `runs` is empty: its error names the root's file.
    const root = emptyTree();
    mkdirSync(join(root, ".aletha", "evidence", "999"), { recursive: true });
    writeFileSync(
      join(root, ".aletha", "evidence", "999", "evidence.json"),
      '{"schema":1,"issue":999,"runs":[]}\n',
    );
    const result = row("evidence", root);
    expect(result.status).toBe(1);
    expect(result.stderr).toBe("");
    expect(result.stdout).toMatch(
      /^\.aletha\/evidence\/999\/evidence\.json: "runs" must be a non-empty array; /,
    );
    expect(result.stdout).not.toMatch(/^(✔|✖|–|fix:|gate:)/m);
  });

  // A real pass of `evidence` needs a git branch with a captured bundle; that a pass prints
  // nothing is `runRow`'s case above. Here the CLI's green path, a skip, prints only its reason.
  it("the command exits 0 on a green row and prints only a skip's reason", () => {
    const local = { ...BRANCH_ENV, GITHUB_ACTIONS: "false" };
    expect(row("evidence", emptyTree(), local)).toMatchObject({
      status: 0,
      stdout: 'branch "HEAD" is not agent/<N>-…\n',
      stderr: "",
    });
  });
});
