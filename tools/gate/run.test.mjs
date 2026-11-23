import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CHECKS, PHASES, parseArgs, runGate, selectChecks } from "./run.mjs";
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
    expect(options).toEqual({ only: null, phase: null, root: ROOT, fix: false, durations: false });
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

  it("check durations: a check's detail follows its seconds, only with --durations", () => {
    const detailed = [
      { id: "test", fix: null, run: () => ({ status: "pass", detail: "2 cores, --maxWorkers=2" }) },
      { id: "a", fix: null, run: () => ({ status: "pass" }) },
    ];
    const report = (durations) =>
      runGate({ checks: detailed, root: ROOT, durations, clock: clockOf(ticks()) }).report;
    expect(report(true)).toBe(
      "✔ test (1.2 s; 2 cores, --maxWorkers=2)\n✔ a (0.0 s)\n\ngate: GREEN",
    );
    expect(report(false)).toBe("✔ test\n✔ a\n\ngate: GREEN");
  });

  it("check durations: the test check's detail is this machine's cores and its worker count", () => {
    const test = CHECKS.find((c) => c.id === "test");
    // No node_modules under this root: the check is red before vitest would start.
    const missing = join(ROOT, "no-such-dir");
    const cores = availableParallelism();
    const ci = test?.run({ root: missing, env: { GITHUB_ACTIONS: "true" } });
    expect(ci?.status).toBe("fail");
    expect(ci?.detail).toBe(
      `${cores} ${cores === 1 ? "core" : "cores"}, --maxWorkers=${Math.max(2, cores)}`,
    );
    const override = test?.run({ root: missing, env: { TRELLIS_TEST_WORKERS: "3" } });
    expect(override?.detail).toMatch(/, --maxWorkers=3$/);
    expect(
      test?.run({ root: missing, env: { TRELLIS_TEST_WORKERS: "x" } })?.detail,
    ).toBeUndefined();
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
