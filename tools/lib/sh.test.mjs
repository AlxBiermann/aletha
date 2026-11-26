import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ROOT, run, runForwarding } from "./sh.mjs";

describe("run streams", () => {
  it("keeps stdout and stderr apart and joins them in out", () => {
    const result = run("sh", ["-c", "echo a; echo b >&2"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("a\n");
    expect(result.stderr).toBe("b\n");
    expect(result.out).toBe("a\nb\n");
  });

  it("reports the exit code and keeps the streams of a failing command", () => {
    const result = run("sh", ["-c", "echo a; echo b >&2; exit 3"]);
    expect(result).toEqual({ code: 3, stdout: "a\n", stderr: "b\n", out: "a\nb\n" });
  });

  it("puts a spawn error into out only, never into stdout", () => {
    const result = run("aletha-no-such-binary-48", []);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.out).toMatch(/aletha-no-such-binary-48: .*ENOENT/);
  });

  it("puts a timeout note into out only, with code 124", () => {
    const result = run("sh", ["-c", "echo a; sleep 5"], { timeout: 200 });
    expect(result.code).toBe(124);
    expect(result.stdout).toBe("a\n");
    expect(result.out).toMatch(/timed out after 200 ms$/);
  });
});

const SH = pathToFileURL(join(ROOT, "tools/lib/sh.mjs")).href;

/** PIDs a test saw; whatever a failed test leaves running is killed after it. */
const seen = [];
afterEach(() => {
  for (const pid of seen.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // gone, as it should be
    }
  }
});

/** Whether process `pid` still runs: `ps` lists it, and not as a zombie. Never by name. */
function running(pid) {
  const state = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout;
  return state.trim() !== "" && !state.trim().startsWith("Z");
}

/**
 * Runs a Node process, the stand-in for a launcher, that runs `child` (a Node script) through
 * `runForwarding` with the options `opts` (JavaScript source), then `after` (source run once the
 * handlers are installed), and prints `{ result, pid, listeners }` as JSON: the result, the
 * child's pid, and its own SIGTERM listeners afterwards. `beforeSpawn` (source) runs as `spawn`
 * is entered. The child raises the signal in the launcher by event, so nothing here waits for a
 * guessed time; `timeout` only bounds a hang. The child's pid is killed after the test.
 */
function launcher(child, { opts = "{}", after = "", beforeSpawn = "" } = {}) {
  const driver = [
    'import childProcess from "node:child_process";',
    'import { syncBuiltinESMExports } from "node:module";',
    "const spawn = childProcess.spawn;",
    "let pid = null;",
    "const grace = new AbortController();",
    "childProcess.spawn = (...args) => {",
    beforeSpawn,
    "  const started = spawn(...args);",
    "  pid = started.pid;",
    "  return started;",
    "};",
    "syncBuiltinESMExports();",
    "const { runForwarding } = await import(process.argv[1]);",
    `const pending = runForwarding(process.execPath, ["-e", ${JSON.stringify(child)}], ${opts});`,
    after,
    "const result = await pending;",
    'const listeners = process.listenerCount("SIGTERM");',
    "console.log(JSON.stringify({ result, pid, listeners }));",
  ].join("\n");
  const ran = spawnSync(process.execPath, ["--input-type=module", "-e", driver, SH], {
    encoding: "utf8",
    timeout: 30_000,
  });
  expect({ status: ran.status, stderr: ran.stderr }).toEqual({ status: 0, stderr: "" });
  const report = JSON.parse(ran.stdout);
  seen.push(report.pid);
  return report;
}

describe("runForwarding", () => {
  it("returns what run returns when no signal comes, and leaves no handler behind", async () => {
    const before = process.listenerCount("SIGTERM");
    const cases = [
      ["sh", ["-c", "echo a; echo b >&2"], {}],
      ["sh", ["-c", "echo a; echo b >&2; exit 3"], {}],
      ["sh", ["-c", "cat; echo b >&2"], { input: "in\n", cwd: ROOT, env: { A: "1" } }],
      ["sh", ["-c", "kill -KILL $$"], {}],
      ["sh", ["-c", "echo a; exec sleep 5"], { timeout: 200 }],
    ];
    for (const [cmd, args, opts] of cases) {
      expect(await runForwarding(cmd, args, opts)).toEqual(run(cmd, args, opts));
    }
    const missing = await runForwarding("aletha-no-such-binary-532", []);
    expect(missing).toMatchObject({ code: 1, stdout: "", stderr: "" });
    expect(missing.out).toMatch(/^aletha-no-such-binary-532: .*ENOENT/);
    expect(process.listenerCount("SIGTERM")).toBe(before);
  });

  it("passes a SIGTERM to the child, waits for its end and reports the signal's code", () => {
    const child = [
      "const keep = setInterval(() => {}, 60_000);",
      'process.on("SIGTERM", () => { console.log("passed on"); clearInterval(keep); });',
      'process.kill(process.ppid, "SIGTERM");',
    ].join("\n");
    const { result, listeners } = launcher(child);
    expect(result).toEqual({
      code: 143,
      stdout: "passed on\n",
      stderr: "",
      out: "passed on\n",
      signal: "SIGTERM",
    });
    expect(listeners).toBe(0);
  });

  it("sends SIGKILL to the pid of a child that does not end on the passed-on signal, when the grace ends", () => {
    // The grace is an AbortSignal the launcher aborts by event: on the same SIGINT, after the
    // handler that passed it on.
    const child = [
      "setInterval(() => {}, 60_000);",
      'process.on("SIGINT", () => console.log("ignored"));',
      'process.kill(process.ppid, "SIGINT");',
    ].join("\n");
    const { result, pid } = launcher(child, {
      opts: "{ killAfter: grace.signal }",
      after: 'process.on("SIGINT", () => grace.abort());',
    });
    expect([result.code, result.signal]).toEqual([130, "SIGINT"]);
    expect(running(pid)).toBe(false);
  });

  it("passes on a signal that arrives before the child has a pid", () => {
    // The signal reaches the launcher as `spawn` is entered: the handlers, installed before it,
    // run from the event loop once the child exists, and pass the signal on.
    const { result, pid } = launcher("setInterval(() => {}, 60_000);", {
      beforeSpawn: 'process.kill(process.pid, "SIGHUP");',
    });
    expect(result).toEqual({ code: 129, stdout: "", stderr: "", out: "", signal: "SIGHUP" });
    expect(running(pid)).toBe(false);
  });
});
