import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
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
import { BUNDLE } from "../promote.mjs";
import { BUNDLE_TIMEOUT_MS, failClosed, readVerdict, render, stopHookActive } from "./stop.mjs";

const BLOCK = { block: true, reason: "red\n\nnext" };
const COMMAND = "`node tools/vendor/aletha.mjs hook stop --harness omp`";
const RESTORE =
  "restore it with `git checkout origin/main -- tools/vendor/aletha.mjs` " +
  "(`pnpm promote --check` says whether it is the build of this checkout's source)";

describe("BUNDLE_TIMEOUT_MS", () => {
  it("lies above the gate's budget and below both harnesses' hook timeouts", () => {
    const read = (file) => readFileSync(join(ROOT, file), "utf8");
    const budget = JSON.parse(read(".aletha/gate.json")).budgetSeconds * 1000;
    const claude = JSON.parse(read(".claude/settings.json")).hooks.Stop[0].hooks[0].timeout * 1000;
    const omp = /timeout: ([\d_]+)/.exec(read(".omp/hooks/pre/aletha.ts"))[1];
    expect(budget).toBeLessThan(BUNDLE_TIMEOUT_MS);
    expect(BUNDLE_TIMEOUT_MS).toBeLessThan(claude);
    expect(BUNDLE_TIMEOUT_MS).toBeLessThan(Number(omp.replaceAll("_", "")));
  });
});

describe("render", () => {
  it("prints a verdict as the product's codec of each harness does", () => {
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

describe("readVerdict", () => {
  const ok = (stdout) => ({ code: 0, stdout, out: stdout });

  it("reads the omp-format verdicts of the bundle", () => {
    expect(readVerdict(ok('{"block":false}\n'))).toEqual({ verdict: { block: false } });
    expect(readVerdict(ok(render("omp", BLOCK)))).toEqual({ verdict: BLOCK });
  });

  it("names output that is no verdict, an empty one included, with the fix", () => {
    expect(readVerdict(ok(""))).toEqual({
      problem: `${COMMAND} printed no verdict:\n(no output)\n${RESTORE}`,
    });
    for (const stdout of [render("claude", BLOCK), '{"block":true}', "[]", "ok"]) {
      expect(readVerdict(ok(stdout)).problem).toMatch(/^`node .+` printed no verdict:\n/);
    }
  });

  it("names a failed run with the end of its output, and a run that timed out", () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${String(i + 1)}`).join("\n");
    const failed = readVerdict({ code: 1, stdout: "", out: lines }).problem;
    expect(failed).toMatch(new RegExp(`^${COMMAND} failed \\(exit 1\\):\\nline 11\\n`));
    expect(failed).toMatch(/\nline 30\nrestore it with `git checkout origin\/main -- /);
    expect(failed).not.toContain("line 10\n");
    expect(readVerdict({ code: 3, stdout: "", out: "" }).problem).toBe(
      `${COMMAND} failed (exit 3):\n(no output)\n${RESTORE}`,
    );
    expect(readVerdict({ code: 124, stdout: "", out: "✔ format\n✖ test" }).problem).toBe(
      `${COMMAND} did not finish within 170 s:\n✔ format\n✖ test\n` +
        "find the check that hangs with `node tools/vendor/aletha.mjs gate run --changed`",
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
    if (root) rmSync(root, { recursive: true, force: true });
    root = mkdtempSync(join(tmpdir(), "aletha-stop-"));
    const files = ["tools/hooks/stop.mjs", "tools/lib/bundle.mjs", "tools/lib/sh.mjs"];
    const promote = [
      "tools/promote.mjs",
      "tools/promote-parse.mjs",
      "tools/promote-code.mjs",
      "tools/promote-lagging.mjs",
    ];
    for (const file of [...files, ...promote]) {
      mkdirSync(join(root, dirname(file)), { recursive: true });
      copyFileSync(join(ROOT, file), join(root, file));
    }
    if (bundle !== null) {
      mkdirSync(join(root, dirname(BUNDLE)), { recursive: true });
      writeFileSync(join(root, BUNDLE), bundle);
    }
  }

  /** Runs the launcher as a harness does, from another directory: stdout, stderr and status. */
  function launch(args, stdin) {
    const result = spawnSync("node", [join(root, "tools/hooks/stop.mjs"), ...args], {
      cwd: tmpdir(),
      input: stdin,
      encoding: "utf8",
    });
    return { stdout: result.stdout, stderr: result.stderr, status: result.status };
  }

  function hook(harness, stdin) {
    const result = launch(["--harness", harness], stdin);
    expect(result.status).toBe(0);
    return result.stdout;
  }

  it("runs the bundle in its own checkout with the harness's stdin and renders its verdict", () => {
    checkout(
      [
        'import fs from "node:fs";',
        "const input = fs.readFileSync(0, 'utf8');",
        "const reason = [process.argv.slice(2).join(' '), process.cwd(), input].join('|');",
        "process.stdout.write(JSON.stringify({ block: true, reason }) + '\\n');",
      ].join("\n"),
    );
    const stdin = '{"stop_hook_active":false,"session_id":"s1"}';
    const reason = JSON.parse(hook("claude", stdin)).reason.split("|");
    expect(reason[0]).toBe("hook stop --harness omp");
    expect(realpathSync(reason[1])).toBe(realpathSync(root));
    expect(reason[2]).toBe(stdin);
    expect(JSON.parse(hook("omp", stdin))).toEqual({ block: true, reason: reason.join("|") });
  });

  it("allows in each harness's format when the bundle allows", () => {
    checkout("process.stdout.write('{\"block\":false}\\n');");
    expect(hook("claude", "{}")).toBe("");
    expect(hook("omp", "{}")).toBe('{"block":false}\n');
  });

  it("holds a fresh stop when the bundle is missing, crashes or exits 0 without a verdict", () => {
    checkout(null);
    expect(JSON.parse(hook("omp", '{"stop_hook_active":false}')).reason).toContain(
      `tools/vendor/aletha.mjs is missing; ${RESTORE}`,
    );
    checkout("throw new Error('bundle broke');");
    const reason = JSON.parse(hook("claude", "{}")).reason;
    expect(reason).toContain(`${COMMAND} failed (exit 1):`);
    expect(reason).toContain("Error: bundle broke");
    const continuation = launch(["--harness", "claude"], '{"stop_hook_active":true}');
    expect(continuation).toEqual({ stdout: "", stderr: expect.any(String), status: 0 });
    expect(continuation.stderr).toMatch(new RegExp(`^stop: ${COMMAND} failed \\(exit 1\\):\\n`));
    for (const silent of ["", "process.exit(0);"]) {
      checkout(silent);
      expect(JSON.parse(hook("claude", "{}")).reason).toContain(
        `${COMMAND} printed no verdict:\n(no output)\n`,
      );
    }
  });

  it("exits 2 on a usage error at a fresh stop and 0 at a continuation", () => {
    checkout("process.stdout.write('{\"block\":false}\\n');");
    const usage = "stop: usage: node tools/hooks/stop.mjs --harness claude|omp\n";
    for (const args of [[], ["--harness", "cursor"], ["--harness", "claude", "--nope"]]) {
      expect(launch(args, "{}")).toEqual({ stdout: "", stderr: usage, status: 2 });
      expect(launch(args, '{"stop_hook_active":true}')).toEqual({
        stdout: "",
        stderr: usage,
        status: 0,
      });
    }
  });

  it("passes a SIGTERM it gets on to the bundle, prints nothing, not even a verdict the bundle printed, and ends by SIGTERM", () => {
    // The stand-in raises the signal in the hook by event, once its own handler is installed, and
    // marks in its checkout that the signal was passed on to it.
    checkout(
      [
        'import { writeFileSync } from "node:fs";',
        "const keep = setInterval(() => {}, 60_000);",
        'process.on("SIGTERM", () => { writeFileSync("got-SIGTERM", ""); clearInterval(keep); });',
        'process.stdout.write(\'{"block":true,"reason":"red"}\\n\');',
        'process.kill(process.ppid, "SIGTERM");',
      ].join("\n"),
    );
    for (const harness of ["claude", "omp"]) {
      const ran = spawnSync("node", [join(root, "tools/hooks/stop.mjs"), "--harness", harness], {
        cwd: root,
        input: "{}",
        encoding: "utf8",
      });
      expect([ran.status, ran.signal, ran.stdout, ran.stderr]).toEqual([null, "SIGTERM", "", ""]);
      expect(existsSync(join(root, "got-SIGTERM"))).toBe(true);
      rmSync(join(root, "got-SIGTERM"));
    }
  });
});
