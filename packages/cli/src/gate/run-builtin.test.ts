import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { GateRefusal, runGate } from "./index.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = resolve(import.meta.dirname, "../bin.ts");
const MAP = ".agents/skills/verify-demo/features/greet.md";
const COVERED = "src/greet/index.js";

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "trellis-gate-builtin-")));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

/** The environment without inherited `GIT_*` variables or user git config, with a fixed identity. */
const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "probe",
  GIT_AUTHOR_EMAIL: "probe@example.invalid",
  GIT_COMMITTER_NAME: "probe",
  GIT_COMMITTER_EMAIL: "probe@example.invalid",
};

/** Every test here starts the CLI as a child process, some several times. */
const SPAWNS = { timeout: 60_000 };

const MAP_LINT = { id: "feature-map", use: "trellis/map-lint" };
const MAP_DRIFT = { id: "map-drift", use: "trellis/map-drift" };
const CHECKS = [MAP_LINT, MAP_DRIFT];

function git(dir: string, ...args: string[]): void {
  const result = spawnSync("git", args, { cwd: dir, env: ENV, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

/**
 * A copy of `fixtures/feature-map/repo` (one map covering `src/greet/**`) with `gate.json`
 * holding `checks`, committed on `main` with `refs/remotes/origin/main` at it, on `feature`.
 */
function demoRepo(name: string, checks: object[] = CHECKS): string {
  const dir = join(SCRATCH, name);
  cpSync(join(REPO_ROOT, "fixtures/feature-map/repo"), dir, { recursive: true });
  writeFileSync(join(dir, "gate.json"), JSON.stringify({ schema: 1, checks }));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(dir, "switch", "-q", "-c", "feature");
  return dir;
}

/** Runs `trellis <args>` from sources in `dir`: exit code and stdout and stderr in order. */
function trellis(dir: string, ...args: string[]) {
  const result = spawnSync(
    "/bin/sh",
    ["-c", 'exec 2>&1; exec "$@"', "sh", process.execPath, BIN, ...args],
    {
      cwd: dir,
      env: { ...ENV, NO_COLOR: "1", FORCE_COLOR: "0" },
      encoding: "utf8",
    },
  );
  return { code: result.status, out: result.stdout };
}

/** A fake CLI entry script running `body`, written to the scratch folder. */
function fakeCli(name: string, body: string): string {
  const file = join(SCRATCH, `${name}.mjs`);
  writeFileSync(file, body);
  return file;
}

// Stage 0 imported by URL, as run.test.ts does: tools/ is untyped ESM outside the TS project.
interface Stage0Check {
  id: string;
  fix: string | null;
  run: (context: { root: string; env: NodeJS.ProcessEnv }) => unknown;
}
const stage0 = (await import(pathToFileURL(join(REPO_ROOT, "tools/gate/run.mjs")).href)) as {
  CHECKS: Stage0Check[];
  runGate: (options: { checks: Stage0Check[]; root: string; env: NodeJS.ProcessEnv }) => {
    report: string;
    green: boolean;
  };
};

describe("built-in checks through trellis gate run", SPAWNS, () => {
  it("built-in map lint and map drift are green on a clean repo, run by the running CLI", () => {
    const dir = demoRepo("green");
    expect(trellis(dir, "gate", "run", "--config", "gate.json")).toEqual({
      code: 0,
      out: "✔ feature-map\n✔ map-drift\n\ngate: GREEN\n",
    });
  });

  it("a red built-in map lint shows what the standalone command prints, with Stage 0's fix", () => {
    const dir = demoRepo("lint-red", [MAP_LINT]);
    appendFileSync(join(dir, MAP), "\nTODO\n");
    const standalone = trellis(dir, "map", "lint");
    expect(standalone.code).toBe(1);
    expect(trellis(dir, "gate", "run", "--config", "gate.json")).toEqual({
      code: 1,
      out: [
        "✖ feature-map",
        "",
        "✖ feature-map",
        standalone.out.trim(),
        "fix: repair what each finding names in the map file: frontmatter (covers, last_verified, status), the four H2 sections in order, no placeholders; format: .agents/skills/verify-trellis/features/README.md",
        "",
        "gate: RED (feature-map)",
        "",
      ].join("\n"),
    });
  });

  it("a red built-in map drift shows what the standalone command prints; base defaults to origin/main", () => {
    const dir = demoRepo("drift-red", [{ ...MAP_DRIFT, fix: "own fix" }]);
    appendFileSync(join(dir, COVERED), "// changed\n");
    git(dir, "commit", "-qam", "covered only");
    const standalone = trellis(dir, "map", "drift", "--base", "refs/remotes/origin/main");
    expect(standalone.code).toBe(1);
    const gate = trellis(dir, "gate", "run", "--config", "gate.json");
    expect(gate).toEqual({
      code: 1,
      out: `✖ map-drift\n\n✖ map-drift\n${standalone.out.trim()}\nfix: own fix\n\ngate: RED (map-drift)\n`,
    });
    expect(gate.out).toContain(`${MAP}: covered files changed since refs/remotes/origin/main`);
  });

  it("built-in map drift takes the check's base, and --changed's --base over it", () => {
    const dir = demoRepo("drift-base", [{ ...MAP_DRIFT, base: "main" }]);
    appendFileSync(join(dir, COVERED), "// changed\n");
    git(dir, "commit", "-qam", "covered only");
    expect(trellis(dir, "gate", "run", "--config", "gate.json").out).toContain(
      `${MAP}: covered files changed since main`,
    );
    git(dir, "branch", "later");
    const changed = trellis(
      dir,
      "gate",
      "run",
      "--config",
      "gate.json",
      "--changed",
      "--base",
      "later",
    );
    expect(changed).toEqual({ code: 0, out: "✔ map-drift\n\ngate: GREEN\n" });
  });

  it("built-in checks run under --changed although no changed file matters to them", () => {
    const dir = demoRepo("changed");
    writeFileSync(join(dir, "notes.txt"), "untracked\n");
    expect(trellis(dir, "gate", "run", "--config", "gate.json", "--changed")).toEqual({
      code: 0,
      out: "✔ feature-map\n✔ map-drift\n\ngate: GREEN\n",
    });
    appendFileSync(join(dir, MAP), "\nTBD\n");
    const red = trellis(dir, "gate", "run", "--config", "gate.json", "--changed");
    expect(red.code).toBe(1);
    expect(red.out).toMatch(/^✖ feature-map\n✔ map-drift\n/);
  });

  it("built-in map lint takes its dir", () => {
    const dir = demoRepo("lint-dir", [{ ...MAP_LINT, dir: "docs" }]);
    mkdirSync(join(dir, "docs"));
    const gate = trellis(dir, "gate", "run", "--config", "gate.json");
    expect(gate.code).toBe(1);
    expect(gate.out).toContain("map lint: no feature-map files in docs\n");
  });
});

describe("built-in checks through runGate", SPAWNS, () => {
  it("a built-in whose CLI exits 0 without its result line is red, naming the line", async () => {
    const dir = demoRepo("no-result-line");
    const cliEntry = fakeCli("silent-ok", "console.log('all fine, honestly');\n");
    const result = await runGate("gate.json", { cwd: dir, env: ENV, cliEntry });
    expect(result.green).toBe(false);
    expect(result.report).toContain(
      "✖ feature-map\nall fine, honestly\ntrellis map lint exited 0 without its result line (^map lint ok: [1-9]\\d* file\\(s\\)$)\nfix: repair",
    );
    expect(result.report).toContain(
      "✖ map-drift\nall fine, honestly\ntrellis map drift exited 0 without its result line (^map drift ok: [1-9]\\d* map file\\(s\\), )\nfix: update",
    );
  });

  it("a built-in whose CLI throws is a red check, not an exception of the runner", async () => {
    const dir = demoRepo("crash", [MAP_LINT]);
    const cliEntry = fakeCli("crash", "throw new Error('boom in the CLI');\n");
    const result = await runGate("gate.json", { cwd: dir, env: ENV, cliEntry });
    expect(result.green).toBe(false);
    expect(result.report).toContain("Error: boom in the CLI");
    expect(result.report).toMatch(/\n\ngate: RED \(feature-map\)$/);
  });

  it("a built-in still running at the budget's end is killed; later checks are not run", async () => {
    const dir = demoRepo("slow");
    // A real hang in a child process: the budget kill is a wall-clock deadline on another process.
    const cliEntry = fakeCli("hang", "setTimeout(() => {}, 30_000);\n");
    const started = performance.now();
    const result = await runGate("gate.json", { cwd: dir, env: ENV, cliEntry, budgetSeconds: 1 });
    expect(performance.now() - started).toBeLessThan(10_000);
    expect(result.green).toBe(false);
    expect(result.report).toContain(
      '✖ feature-map\ntimed out after the gate\'s budget of 1 s\nfix: raise "budgetSeconds" (or pass --budget <s>); a built-in check always runs in full\n',
    );
    expect(result.report).toContain("✖ map-drift\nnot run: the gate's budget of 1 s was spent\n");
  });

  it("a relative cliEntry of a built-in resolves against the caller's directory, not cwd", async () => {
    const dir = demoRepo("relative-entry", [MAP_LINT]);
    const cliEntry = relative(process.cwd(), BIN);
    expect(cliEntry.startsWith("/")).toBe(false);
    const result = await runGate("gate.json", { cwd: dir, env: ENV, cliEntry });
    expect(result).toEqual({ report: "✔ feature-map\n\ngate: GREEN", green: true });
  });

  it("refuses a built-in check when no CLI entry script is known", async () => {
    const dir = demoRepo("no-entry");
    const argv = process.argv;
    process.argv = [process.execPath];
    try {
      await expect(runGate("gate.json", { cwd: dir, env: ENV })).rejects.toThrow(
        new GateRefusal(
          "gate: check feature-map runs the trellis CLI, but no entry script is known; pass cliEntry",
        ),
      );
    } finally {
      process.argv = argv;
    }
  });
});

describe("built-in checks render like Stage 0's feature-map and map-drift", SPAWNS, () => {
  const stage0Checks = stage0.CHECKS.filter(({ id }) => id === "feature-map" || id === "map-drift");

  /** Both gates on `dir`: the product with the CLI from sources, Stage 0 with the vendored bundle. */
  async function both(dir: string) {
    const product = await runGate("gate.json", { cwd: dir, env: ENV, cliEntry: BIN });
    return { product, stage0: stage0.runGate({ checks: stage0Checks, root: dir, env: ENV }) };
  }

  it("green: byte for byte", async () => {
    const result = await both(demoRepo("parity-green"));
    expect(result.product.green).toBe(true);
    expect(result.product).toEqual(result.stage0);
  });

  it("red map lint and red map drift: byte for byte", async () => {
    const dir = demoRepo("parity-red");
    appendFileSync(join(dir, COVERED), "// changed\n");
    git(dir, "commit", "-qam", "covered only");
    appendFileSync(join(dir, MAP), "\nTODO\n");
    const result = await both(dir);
    expect(result.product.report).toMatch(/^✖ feature-map\n✖ map-drift\n/);
    expect(result.product).toEqual(result.stage0);
  });
});
