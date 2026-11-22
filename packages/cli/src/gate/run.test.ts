import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { GateRefusal, runGate } from "./index.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = resolve(import.meta.dirname, "../bin.ts");

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "trellis-gate-run-")));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

/** Runs `trellis gate run <args>` in `cwd` (default: the repo root). */
function gateRun(args: string[], cwd = REPO_ROOT) {
  const result = spawnSync(process.execPath, [BIN, "gate", "run", ...args], {
    cwd,
    encoding: "utf8",
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Writes a gate config with `checks` to a scratch file and returns its path. */
function config(name: string, checks: unknown[]): string {
  const file = join(SCRATCH, `${name}.json`);
  writeFileSync(file, JSON.stringify({ schema: 1, checks }));
  return file;
}

/** A check running `node -e <script>`. */
function nodeCheck(id: string, script: string, fix?: string) {
  return { id, run: `node -e ${JSON.stringify(script)}`, ...(fix === undefined ? {} : { fix }) };
}

function refusalOf(configPath: string, options: Parameters<typeof runGate>[1] = {}): string {
  try {
    runGate(configPath, options);
  } catch (error) {
    if (error instanceof GateRefusal) return error.message;
    throw error;
  }
  throw new Error("expected runGate to refuse");
}

describe("trellis gate run", () => {
  it("prints the green report and exits 0", () => {
    expect(gateRun(["--config", "fixtures/gate/green.json"])).toEqual({
      code: 0,
      stdout: "✔ always-green\n\ngate: GREEN\n",
      stderr: "",
    });
  });

  it("prints a red check's output and fix in Stage 0's layout and exits 1", () => {
    expect(gateRun(["--config", "fixtures/gate/red.json"])).toEqual({
      code: 1,
      stdout: [
        "✔ always-green",
        "✖ always-red",
        "",
        "✖ always-red",
        "red on purpose",
        "fix: make it green",
        "",
        "gate: RED (always-red)",
        "",
      ].join("\n"),
      stderr: "",
    });
  });

  it("refuses an invalid config on stderr, naming each key path", () => {
    const result = gateRun(["--config", "fixtures/gate/invalid.json"]);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(
      /^gate config invalid: fixtures\/gate\/invalid\.json\n {2}checks\.1\.run: /,
    );
  });

  it("reads .trellis/gate.json in the working directory by default", () => {
    const dir = join(SCRATCH, "default");
    mkdirSync(join(dir, ".trellis"), { recursive: true });
    writeFileSync(
      join(dir, ".trellis/gate.json"),
      JSON.stringify({ schema: 1, checks: [nodeCheck("cwd", "process.exit(0)")] }),
    );
    expect(gateRun([], dir)).toEqual({ code: 0, stdout: "✔ cwd\n\ngate: GREEN\n", stderr: "" });
  });

  it("refuses a missing config file", () => {
    expect(gateRun([], SCRATCH)).toEqual({
      code: 1,
      stdout: "",
      stderr: "gate: no config at .trellis/gate.json; create it or pass --config\n",
    });
    expect(gateRun(["--config", "nope.json"], SCRATCH).stderr).toBe(
      "gate: no config at nope.json; create it or pass --config\n",
    );
  });

  it("refuses a config that is not JSON", () => {
    const file = join(SCRATCH, "broken.json");
    writeFileSync(file, "{ schema: 1");
    const result = gateRun(["--config", "broken.json"], SCRATCH);
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/^gate config invalid: broken\.json\n {2}\S/);
  });

  it("runs only the --only checks, in file order, and refuses unknown or empty lists", () => {
    const red = "fixtures/gate/red.json";
    expect(gateRun(["--config", red, "--only", "always-green"]).stdout).toBe(
      "✔ always-green\n\ngate: GREEN\n",
    );
    expect(gateRun(["--config", red, "--only", " always-red , always-green "]).stdout).toMatch(
      /^✔ always-green\n✖ always-red\n/,
    );
    const valid = "valid: always-green, always-red\n";
    expect(gateRun(["--config", red, "--only", "nope,always-red,other"])).toEqual({
      code: 1,
      stdout: "",
      stderr: `unknown check id(s): nope, other; ${valid}`,
    });
    expect(gateRun(["--config", red, "--only", ","]).stderr).toBe(
      `unknown check id(s): (none given); ${valid}`,
    );
  });
});

describe("runGate", () => {
  it("runs every check after a red one, through sh in the cwd with colour off", () => {
    const file = config("env", [
      nodeCheck("first-red", "process.exit(3)"),
      { id: "shell", run: "test -n \"$0\" && printf 'sh ok'; exit 1" },
      nodeCheck(
        "env",
        "console.log(process.env.NO_COLOR + process.env.FORCE_COLOR, process.cwd()); process.exit(1)",
      ),
      nodeCheck("last-green", "process.exit(0)"),
    ]);
    const { report, green } = runGate(file, {
      cwd: SCRATCH,
      env: { ...process.env, NO_COLOR: "", FORCE_COLOR: "3" },
    });
    expect(green).toBe(false);
    expect(report).toBe(
      [
        "✖ first-red",
        "✖ shell",
        "✖ env",
        "✔ last-green",
        "",
        "✖ first-red",
        "(no output)",
        "",
        "✖ shell",
        "sh ok",
        "",
        "✖ env",
        `10 ${SCRATCH}`,
        "",
        "gate: RED (first-red, shell, env)",
      ].join("\n"),
    );
  });

  it("interleaves stderr, strips ANSI codes and normalises CRLF", () => {
    const script =
      "process.stdout.write('\\u001b[31mone\\u001b[0m\\r\\n'); console.error('two'); process.stdout.write('three\\r\\n'); process.exit(1)";
    const { report } = runGate(config("ansi", [nodeCheck("ansi", script, "fix it")]), {
      cwd: SCRATCH,
    });
    expect(report).toBe("✖ ansi\n\n✖ ansi\none\ntwo\nthree\nfix: fix it\n\ngate: RED (ansi)");
  });

  it("caps a red check's output at 40 lines", () => {
    const script = "for (let i = 1; i <= 45; i++) console.log('line ' + i); process.exit(1)";
    const { report } = runGate(config("long", [nodeCheck("long", script)]), { cwd: SCRATCH });
    const lines = report.split("\n");
    expect(lines.slice(2, 4)).toEqual(["✖ long", "line 1"]);
    expect(lines.slice(42, 46)).toEqual([
      "line 40",
      "… 5 more lines (run the check alone to see all)",
      "",
      "gate: RED (long)",
    ]);
    expect(lines).toHaveLength(46);
  });

  it("reports a check that cannot start or is killed as red with the reason", () => {
    const file = config("start", [nodeCheck("never", "process.exit(0)")]);
    const missing = join(SCRATCH, "no-such-dir");
    expect(runGate(file, { cwd: missing })).toEqual({
      report: "✖ never\n\n✖ never\ncannot run: spawnSync /bin/sh ENOENT\n\ngate: RED (never)",
      green: false,
    });
    const killed = config("killed", [{ id: "killed", run: "echo before; kill -9 $$" }]);
    expect(runGate(killed, { cwd: SCRATCH }).report).toBe(
      "✖ killed\n\n✖ killed\nbefore\nkilled by SIGKILL\n\ngate: RED (killed)",
    );
  });

  it("refuses before running anything", () => {
    const marker = join(SCRATCH, "ran");
    const file = config("refuse", [{ id: "touch", run: `touch ${JSON.stringify(marker)}` }]);
    expect(refusalOf(file, { only: [] })).toBe("unknown check id(s): (none given); valid: touch");
    expect(refusalOf(file, { only: ["nope"] })).toBe("unknown check id(s): nope; valid: touch");
    expect(refusalOf("missing.json", { cwd: SCRATCH })).toBe(
      "gate: no config at missing.json; create it or pass --config",
    );
    expect(spawnSync("test", ["-e", marker]).status).toBe(1);
    expect(runGate(file, { only: ["touch"] }).green).toBe(true);
    expect(spawnSync("test", ["-e", marker]).status).toBe(0);
  });
});

// Stage 0 imported by URL, as agent-paths-cases.test.ts does: tools/ is untyped ESM outside the
// TypeScript project (and never imports packages/), so a static import cannot be typed.
interface Stage0Check {
  id: string;
  fix: string | null;
  run: () => { status: "pass" | "fail"; output: string };
}
const stage0 = (await import(pathToFileURL(join(REPO_ROOT, "tools/gate/run.mjs")).href)) as {
  runGate: (options: { checks: Stage0Check[]; root: string }) => { report: string; green: boolean };
};

const numbered = (count: number) =>
  Array.from({ length: count }, (_, i) => `line ${String(i + 1)}`).join("\n");
/** Check outputs and exit codes that exercise every branch of the report. */
const PARITY_CASES: { id: string; code: number; output: string; fix?: string }[] = [
  { id: "green", code: 0, output: "printed, but green\n" },
  { id: "silent", code: 1, output: "" },
  { id: "blank", code: 1, output: " \r\n\n" },
  { id: "ansi", code: 2, output: "\u001b[1mbold\u001b[0m\r\n  kept indent\r\n\n", fix: "fix it" },
  { id: "forty", code: 1, output: `${numbered(40)}\n` },
  { id: "forty-one", code: 1, output: numbered(41), fix: "split it" },
  { id: "many", code: 1, output: numbered(120) },
];

describe("report parity with Stage 0 (tools/gate/run.mjs)", () => {
  /** The product's result for `cases`, each check printing its output with `cat`. */
  function product(name: string, cases: typeof PARITY_CASES) {
    const checks = cases.map(({ id, code, output, fix }) => {
      writeFileSync(join(SCRATCH, `${id}.out`), output);
      return {
        id,
        run: `cat ${id}.out; exit ${String(code)}`,
        ...(fix === undefined ? {} : { fix }),
      };
    });
    return runGate(config(name, checks), { cwd: SCRATCH });
  }

  /** Stage 0's result for the same outputs. */
  function stage0Report(cases: typeof PARITY_CASES) {
    const checks = cases.map(({ id, code, output, fix }): Stage0Check => ({
      id,
      fix: fix ?? null,
      run: () => ({ status: code === 0 ? "pass" : "fail", output }),
    }));
    return stage0.runGate({ checks, root: SCRATCH });
  }

  it("renders a red gate byte for byte like Stage 0", () => {
    const result = product("parity-red", PARITY_CASES);
    expect(result.green).toBe(false);
    expect(result).toEqual(stage0Report(PARITY_CASES));
  });

  it("renders a green gate byte for byte like Stage 0", () => {
    const green = PARITY_CASES.filter(({ code }) => code === 0);
    expect(product("parity-green", green)).toEqual(stage0Report(green));
  });
});
