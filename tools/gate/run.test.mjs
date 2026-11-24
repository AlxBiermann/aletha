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
    expect(options).toEqual({
      only: null,
      phase: null,
      row: null,
      root: ROOT,
      fix: false,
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
    expect(parseArgs(["--phase", "exec", "--durations"])).toMatchObject({
      phase: "exec",
      durations: true,
      fix: false,
    });
    expect(parseArgs(["--fix"])).toMatchObject({ fix: true, durations: false });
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

describe("test worker cap: the test check", () => {
  it("is red on a bad TRELLIS_TEST_WORKERS before vitest starts", () => {
    const empty = mkdtempSync(join(tmpdir(), "gate-workers-"));
    try {
      const test = CHECKS.find((c) => c.id === "test");
      // `empty` has no node_modules: had vitest been looked up, the output would say so.
      const result = test.run({ root: empty, env: { TRELLIS_TEST_WORKERS: "zero" } });
      expect(result.status).toBe("fail");
      expect(result.output).toMatch(/^TRELLIS_TEST_WORKERS="zero" is not a positive whole number/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe("--row: one check for a row of .trellis/gate.json", () => {
  const ROW_ALONE = "--row takes one check id and no --only, --phase, --fix or --durations";
  let dir;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  /** A tree whose correction queue holds a line that is not JSON. */
  function brokenQueue() {
    dir = mkdtempSync(join(tmpdir(), "gate-row-"));
    mkdirSync(join(dir, ".trellis"));
    writeFileSync(join(dir, ".trellis", "corrections.jsonl"), "not json\n");
    return dir;
  }

  it("selects the one check, with --root, and nothing else", () => {
    dir = mkdtempSync(join(tmpdir(), "gate-row-"));
    expect(parseArgs(["--row", "lint", "--root", dir])).toEqual({
      only: null,
      phase: null,
      row: "lint",
      root: dir,
      fix: false,
      durations: false,
    });
    expect(parseArgs(["--row=corrections"]).row).toBe("corrections");
  });

  it("refuses --only, --phase, --fix, --durations, a second id and a second --row", () => {
    for (const argv of [
      ["--row", "corrections", "--only", "lint"],
      ["--only", "lint", "--row", "corrections"],
      ["--row", "corrections", "--phase", "static"],
      ["--row", "corrections", "--fix"],
      ["--durations", "--row", "corrections"],
      ["--row", "corrections,lint"],
      ["--row", "corrections", "--row", "lint"],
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
    const root = brokenQueue();
    const check = CHECKS.find((c) => c.id === "corrections");
    const { output, green } = runRow(check, { root });
    expect(green).toBe(false);
    // The product's layout (packages/cli/src/gate/run-report.ts): status line, the row's output
    // under `✖ <id>`, the row's `fix:` line, the last line.
    const product = ["✖ corrections", "", "✖ corrections", output, `fix: ${check.fix}`];
    expect(runGate({ checks: [check], root }).report).toBe(
      [...product, "", "gate: RED (corrections)"].join("\n"),
    );
  });

  it("the command judges --root and prints no status, fix or gate line", () => {
    const root = brokenQueue();
    const result = spawnSync(
      process.execPath,
      [join(ROOT, "tools", "gate", "run.mjs"), "--row", "corrections", "--root", root],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toBe("");
    expect(result.stdout).toMatch(/^\.trellis\/corrections\.jsonl:1: invalid JSON \(/);
    expect(result.stdout).not.toMatch(/^(✔|✖|–|fix:|gate:)/m);
  });
});
