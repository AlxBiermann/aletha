import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ROOT } from "../lib/sh.mjs";
import {
  BUNDLE,
  BUNDLE_TIMEOUT_MS,
  bundleProblem,
  failClosed,
  render,
  stopHookActive,
} from "./stop.mjs";

const BLOCK = { block: true, reason: "red\n\nnext" };

describe("BUNDLE_TIMEOUT_MS", () => {
  it("lies above the gate's budget and below both harnesses' hook timeouts", () => {
    const read = (file) => readFileSync(join(ROOT, file), "utf8");
    const budget = JSON.parse(read(".trellis/gate.json")).budgetSeconds * 1000;
    const claude = JSON.parse(read(".claude/settings.json")).hooks.Stop[0].hooks[0].timeout * 1000;
    const omp = Number(
      /timeout: ([\d_]+)/.exec(read(".omp/hooks/pre/trellis.ts"))[1].replaceAll("_", ""),
    );
    expect(budget).toBeLessThan(BUNDLE_TIMEOUT_MS);
    expect(BUNDLE_TIMEOUT_MS).toBeLessThan(claude);
    expect(BUNDLE_TIMEOUT_MS).toBeLessThan(omp);
  });
});

describe("render", () => {
  it("prints a verdict as the bundle does for each harness", () => {
    expect(render("claude", BLOCK)).toBe('{"decision":"block","reason":"red\\n\\nnext"}\n');
    expect(render("claude", { block: false })).toBe("");
    expect(render("omp", BLOCK)).toBe('{"block":true,"reason":"red\\n\\nnext"}\n');
    expect(render("omp", { block: false })).toBe('{"block":false}\n');
  });
});

describe("stopHookActive", () => {
  it("is true only for a stop the harness marks as a continuation", () => {
    expect(stopHookActive('{"stop_hook_active":true,"session_id":"s"}')).toBe(true);
    for (const stdin of ['{"stop_hook_active":false}', "{}", "", "not json", "null", "[true]"]) {
      expect(stopHookActive(stdin)).toBe(false);
    }
  });
});

describe("bundleProblem", () => {
  const ok = (stdout) => ({ code: 0, stdout, out: stdout });

  it("accepts the verdicts of the harness", () => {
    expect(bundleProblem("claude", ok(""))).toBeNull();
    expect(bundleProblem("claude", ok(render("claude", BLOCK)))).toBeNull();
    expect(bundleProblem("omp", ok('{"block":false}\n'))).toBeNull();
    expect(bundleProblem("omp", ok(render("omp", BLOCK)))).toBeNull();
  });

  it("names output that is no verdict of the harness, with the fix", () => {
    expect(bundleProblem("omp", ok(""))).toBe(
      "`node tools/vendor/trellis.mjs hook stop --harness omp` printed no omp verdict:\n(no output)\n" +
        "restore it with `git checkout origin/main -- tools/vendor/trellis.mjs` " +
        "(`pnpm promote --check` says whether it is the build of this checkout's source)",
    );
    expect(bundleProblem("claude", ok(render("omp", BLOCK)))).toMatch(
      /^`node tools\/vendor\/trellis\.mjs hook stop --harness claude` printed no claude verdict:\n\{"block":true/,
    );
    expect(bundleProblem("omp", ok('{"block":true}'))).toMatch(/printed no omp verdict/);
  });

  it("names a failed run with the end of its output, and a run that timed out", () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${String(i + 1)}`).join("\n");
    const failed = bundleProblem("claude", { code: 1, stdout: "", out: lines });
    expect(failed).toMatch(
      /^`node tools\/vendor\/trellis\.mjs hook stop --harness claude` failed \(exit 1\):\nline 11\n/,
    );
    expect(failed).toMatch(
      /\nline 30\nrestore it with `git checkout origin\/main -- tools\/vendor\/trellis\.mjs`/,
    );
    expect(failed).not.toContain("line 10\n");
    expect(bundleProblem("claude", { code: 3, stdout: "", out: "" })).toMatch(
      /failed \(exit 3\):\n\(no output\)\nrestore it with/,
    );
    expect(bundleProblem("omp", { code: 124, stdout: "", out: "" })).toBe(
      "`node tools/vendor/trellis.mjs hook stop --harness omp` did not finish within 170 s; " +
        "find the check that hangs with `node tools/vendor/trellis.mjs gate run --changed`",
    );
  });
});

describe("failClosed", () => {
  it("holds a fresh stop with the problem", () => {
    const reason =
      "stop: the stop gate could not judge this session: broken\n\n" +
      "Only this fresh stop is held; the next one goes through.";
    expect(failClosed("claude", "broken", false)).toEqual({
      stdout: `${JSON.stringify({ decision: "block", reason })}\n`,
      stderr: "",
    });
    expect(failClosed("omp", "broken", false)).toEqual({
      stdout: `${JSON.stringify({ block: true, reason })}\n`,
      stderr: "",
    });
  });

  it("lets a continuation go with the problem on stderr", () => {
    expect(failClosed("claude", "broken", true)).toEqual({ stdout: "", stderr: "stop: broken\n" });
    expect(failClosed("omp", "broken", true)).toEqual({
      stdout: '{"block":false}\n',
      stderr: "stop: broken\n",
    });
  });
});

// The launcher as the harness runs it, in a temp checkout whose bundle is a stand-in.
describe("the launcher in a checkout", () => {
  let root;

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  /** A checkout with the launcher and, unless `bundle` is null, that source as its bundle. */
  function checkout(bundle) {
    root = mkdtempSync(join(tmpdir(), "trellis-stop-"));
    for (const file of ["tools/hooks/stop.mjs", "tools/lib/sh.mjs"]) {
      mkdirSync(join(root, dirname(file)), { recursive: true });
      copyFileSync(join(ROOT, file), join(root, file));
    }
    if (bundle !== null) {
      mkdirSync(join(root, dirname(BUNDLE)), { recursive: true });
      writeFileSync(join(root, BUNDLE), bundle);
    }
    return root;
  }

  /** Runs the launcher as a harness does (from another directory); its stdout, stderr and status. */
  function launch(harness, stdin) {
    const script = join(root, "tools/hooks/stop.mjs");
    const result = spawnSync("node", [script, "--harness", harness], {
      cwd: tmpdir(),
      input: stdin,
      encoding: "utf8",
    });
    return { stdout: result.stdout, stderr: result.stderr, status: result.status };
  }

  function hook(harness, stdin) {
    const result = launch(harness, stdin);
    expect(result.status).toBe(0);
    return result.stdout;
  }

  it("runs the bundle in its own checkout with the harness's stdin and prints its verdict", () => {
    checkout(
      [
        'import fs from "node:fs";',
        "const input = fs.readFileSync(0, 'utf8');",
        "const reason = [process.argv.slice(2).join(' '), process.cwd(), input].join('|');",
        "process.stdout.write(JSON.stringify({ decision: 'block', reason }) + '\\n');",
      ].join("\n"),
    );
    const stdin = '{"stop_hook_active":false,"session_id":"s1"}';
    const reason = JSON.parse(hook("claude", stdin)).reason.split("|");
    expect(reason[0]).toBe("hook stop --harness claude");
    expect(realpathSync(reason[1])).toBe(realpathSync(root));
    expect(reason[2]).toBe(stdin);
  });

  it("holds a fresh stop when the bundle is missing or crashes", () => {
    checkout(null);
    expect(JSON.parse(hook("omp", '{"stop_hook_active":false}')).reason).toContain(
      "tools/vendor/trellis.mjs is missing; restore it with `git checkout origin/main -- tools/vendor/trellis.mjs`",
    );
    rmSync(root, { recursive: true, force: true });
    checkout("throw new Error('bundle broke');");
    const reason = JSON.parse(hook("claude", "{}")).reason;
    expect(reason).toContain("failed (exit 1):");
    expect(reason).toContain("Error: bundle broke");
    const continuation = launch("claude", '{"stop_hook_active":true}');
    expect(continuation.stdout).toBe("");
    expect(continuation.status).toBe(0);
    expect(continuation.stderr).toMatch(
      /^stop: `node tools\/vendor\/trellis\.mjs hook stop --harness claude` failed \(exit 1\):\n/,
    );
  });
});
