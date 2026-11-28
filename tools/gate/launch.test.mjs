import { spawn as spawnAsync, spawnSync } from "node:child_process";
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
import { BUNDLE } from "../promote.mjs";
import {
  BUDGET_SECONDS,
  RESTORE,
  bundleArgs,
  launch as launchOutput,
  readOutcome,
} from "./launch.mjs";

const COMMAND = "`node tools/vendor/aletha.mjs gate run`";
const BUDGET = ["--budget", String(BUDGET_SECONDS)];

/** The bundle's arguments with the default budget, then `flags`. */
const run = (...flags) => ["gate", "run", ...BUDGET, ...flags];

describe("bundleArgs", () => {
  it("runs `gate run` with the 1200 s budget unless one is given, then the caller's flags", () => {
    expect(BUDGET_SECONDS).toBe(1200);
    expect(bundleArgs([], "/w")).toEqual(run());
    const flags = ["--phase", "exec", "--durations", "--only", "lint,test", "--fix"];
    expect(bundleArgs(flags, "/w")).toEqual(run(...flags));
    expect(bundleArgs(["--budget", "30"], "/w")).toEqual(["gate", "run", "--budget", "30"]);
    expect(bundleArgs(["--budget=0"], "/w")).toEqual(["gate", "run", "--budget=0"]);
  });

  it("leaves a value flag at the end without its value, for the bundle to refuse", () => {
    expect(bundleArgs(["--only"], "/w")).toEqual(run("--only"));
    expect(bundleArgs(["--phase", "static", "--root"], "/w")).toEqual(
      run("--phase", "static", "--root"),
    );
  });

  it("resolves each --root against the caller's directory and leaves an empty one to the bundle", () => {
    expect(bundleArgs(["--root", "pr", "--phase", "static"], "/w/base")).toEqual(
      run("--root", "/w/base/pr", "--phase", "static"),
    );
    expect(bundleArgs(["--root=../pr"], "/w/base")).toEqual(run("--root=/w/pr"));
    expect(bundleArgs(["--root", "/abs"], "/w")).toEqual(run("--root", "/abs"));
    expect(bundleArgs(["--root="], "/w")).toEqual(run("--root="));
    expect(bundleArgs(["--root", ""], "/w")).toEqual(run("--root", ""));
  });

  it("drops a bare -- as Stage 0 did, so the flags after it stay flags", () => {
    expect(bundleArgs(["--", "--only", "lint"], "/w")).toEqual(run("--only", "lint"));
  });
});

describe("readOutcome", () => {
  /** A run of `run` (`tools/lib/sh.mjs`); `note` is what `run` appends on a signal or spawn error. */
  const ran = (code, stdout, stderr = "", note = "") => ({
    code,
    stdout,
    stderr,
    out: `${stdout}${stderr}${note}`,
  });

  it("passes a verdict through: exit 0 on a green report, exit 1 on a red one", () => {
    expect(readOutcome(ran(0, "✔ lint\n\ngate: GREEN\n"))).toEqual({ code: 0 });
    expect(readOutcome(ran(0, "✔ lint\n\ngate: GREEN\n", "a warning\n"))).toEqual({ code: 0 });
    expect(readOutcome(ran(1, "✖ lint\n\n✖ lint\nx\n\ngate: RED (lint)\n"))).toEqual({ code: 1 });
  });

  it("passes a refused flag or config through: exit 1, nothing on stdout, a message on stderr", () => {
    const refusal = "unknown check id(s): nope; valid: format, lint\n";
    expect(readOutcome(ran(1, "", refusal))).toEqual({ code: 1 });
    expect(readOutcome(ran(1, "", "error: unknown option '--nope'\n"))).toEqual({ code: 1 });
    expect(readOutcome(ran(1, "", "gate: refused:\n\nat least one row\n"))).toEqual({ code: 1 });
  });

  it("is red with the cause and the fix when the bundle exits 0 without the green last line", () => {
    const silent = `${COMMAND} exited 0 without "gate: GREEN" as its last line; ${RESTORE}`;
    for (const stdout of [
      "",
      "Usage: aletha gate run\n",
      "gate: GREEN\nmore\n",
      "gate: GREENER\n",
    ]) {
      expect(readOutcome(ran(0, stdout))).toEqual({ code: 1, problem: silent });
    }
    expect(readOutcome(ran(0, "", "gate: GREEN\n"))).toEqual({ code: 1, problem: silent });
  });

  it("is red with the cause and the fix on a crash, another exit code or a signal", () => {
    const crash = "file:///x/aletha.mjs:1\nError: boom\n    at file:///x/aletha.mjs:1:7\n";
    expect(readOutcome(ran(1, "", crash))).toEqual({
      code: 1,
      problem: `${COMMAND} failed (exit 1); ${RESTORE}`,
    });
    expect(readOutcome(ran(3, "", "message\n"))).toEqual({
      code: 1,
      problem: `${COMMAND} failed (exit 3); ${RESTORE}`,
    });
    expect(readOutcome(ran(1, "✔ lint\n", "", "\nnode: killed by SIGKILL"))).toEqual({
      code: 1,
      problem: `${COMMAND} failed (exit 1) (node: killed by SIGKILL); ${RESTORE}`,
    });
    expect(readOutcome(ran(1, "", "", "\nnode: killed by SIGTERM")).problem).toContain(
      "(node: killed by SIGTERM)",
    );
    expect(readOutcome(ran(1, "✔ lint\n", "")).problem).toBe(
      `${COMMAND} failed (exit 1); ${RESTORE}`,
    );
  });
});

/** A bundle stand-in that prints its arguments and working directory, then `last`, and exits `code`. */
const echoBundle = (last, code) =>
  [
    "process.stdout.write(`args ${process.argv.slice(2).join(' ')}\\n`);",
    "process.stdout.write(`cwd ${process.cwd()}\\n`);",
    `process.stdout.write(${JSON.stringify(last)});`,
    `process.exitCode = ${String(code)};`,
  ].join("\n");
const GREEN_BUNDLE = echoBundle("\ngate: GREEN\n", 0);
const RED_BUNDLE = echoBundle("\n✖ lint\nbad\n\ngate: RED (lint)\n", 1);

// The launcher and the pre-push hook as their callers run them, in a temp checkout whose bundle is
// a stand-in.
describe("the launcher in a checkout", () => {
  let root;

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  /** A checkout with the launcher and the hook and, unless `bundle` is null, that bundle source. */
  function checkout(bundle) {
    if (root) rmSync(root, { recursive: true, force: true });
    root = realpathSync(mkdtempSync(join(tmpdir(), "aletha-launch-")));
    const files = ["tools/gate/launch.mjs", "tools/lib/bundle.mjs", "tools/lib/sh.mjs"];
    const promote = ["tools/promote.mjs", "tools/promote-parse.mjs", "tools/promote-code.mjs"];
    for (const file of [...files, ...promote, ".githooks/pre-push"]) {
      mkdirSync(join(root, dirname(file)), { recursive: true });
      copyFileSync(join(ROOT, file), join(root, file));
    }
    mkdirSync(join(root, "pr"));
    if (bundle !== null) {
      mkdirSync(join(root, dirname(BUNDLE)), { recursive: true });
      writeFileSync(join(root, BUNDLE), bundle);
    }
  }

  /** Runs `command` with `args` from `cwd`, with only PATH and HOME set: status and output. */
  function spawn(command, args, cwd, input = "") {
    const env = { PATH: process.env.PATH, HOME: root };
    const result = spawnSync(command, args, { cwd, env, input, encoding: "utf8" });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  const launch = (args, cwd = root) =>
    spawn(process.execPath, [join(root, "tools/gate/launch.mjs"), ...args], cwd);

  it("runs its own checkout's bundle in its top level, with --root from the caller's directory", () => {
    checkout(GREEN_BUNDLE);
    const result = launch(["--phase", "static", "--root", "pr"], root);
    expect(result).toEqual({
      status: 0,
      stdout: `args gate run --budget 1200 --phase static --root ${root}/pr\ncwd ${root}\n\ngate: GREEN\n`,
      stderr: "",
    });
    const below = launch(["--root", "pr"], join(root, "pr")).stdout;
    expect(below).toContain(`args gate run --budget 1200 --root ${root}/pr/pr\ncwd ${root}\n`);
  });

  it("passes a red report and a refusal through unchanged", () => {
    checkout(RED_BUNDLE);
    const red = launch(["--only", "lint"]);
    expect(red.status).toBe(1);
    expect(red.stdout).toMatch(/\n✖ lint\nbad\n\ngate: RED \(lint\)\n$/);
    expect(red.stderr).toBe("");
    checkout(
      "process.stderr.write('unknown check id(s): nope; valid: lint\\n'); process.exitCode = 1;",
    );
    expect(launch(["--only", "nope"])).toEqual({
      status: 1,
      stdout: "",
      stderr: "unknown check id(s): nope; valid: lint\n",
    });
  });

  it("passes the bundle's usage through on --help, and nothing else", () => {
    checkout("console.log('Usage: aletha gate run [options]');");
    expect(launch(["--help"])).toEqual({
      status: 0,
      stdout: "Usage: aletha gate run [options]\n",
      stderr: "",
    });
    expect(launch(["--only", "lint"]).status).toBe(1);
    const usage = "console.log('Usage: aletha gate run [options]');";
    for (const bundle of ["", "process.exit(0);", `${usage} process.exitCode = 3;`]) {
      checkout(bundle);
      const result = launch(["--phase", "static", "--help"]);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(new RegExp(`^gate: ${COMMAND} (exited 0|failed \\(exit 3\\))`));
    }
  });

  it("orders the output so that the verdict, or the launcher's cause, is the last line", () => {
    checkout(`process.stderr.write("a warning\\n");\n${GREEN_BUNDLE}`);
    expect(launchOutput([], root, root)).toEqual({
      code: 0,
      output: [
        { stream: "stderr", text: "a warning\n" },
        { stream: "stdout", text: `args gate run --budget 1200\ncwd ${root}\n\ngate: GREEN\n` },
      ],
    });
    checkout("process.stderr.write('a warning\\n'); console.log('✔ lint');");
    expect(launchOutput([], root, root)).toEqual({
      code: 1,
      output: [
        { stream: "stdout", text: "✔ lint\n" },
        { stream: "stderr", text: "a warning\n" },
        {
          stream: "stderr",
          text: `gate: ${COMMAND} exited 0 without "gate: GREEN" as its last line; ${RESTORE}\n`,
        },
      ],
    });
  });

  it("fails closed when the bundle is missing, crashes, exits non-zero or exits 0 without a verdict", () => {
    checkout(null);
    expect(launch([])).toEqual({
      status: 1,
      stdout: "",
      stderr: `gate: tools/vendor/aletha.mjs is missing; ${RESTORE}\n`,
    });
    checkout("throw new Error('bundle broke');");
    const crash = launch([]);
    expect(crash.status).toBe(1);
    expect(crash.stderr).toContain("Error: bundle broke");
    expect(crash.stderr).toMatch(new RegExp(`\\ngate: ${COMMAND} failed \\(exit 1\\); restore it`));
    checkout("process.exitCode = 2;");
    expect(launch([]).stderr).toBe(`gate: ${COMMAND} failed (exit 2); ${RESTORE}\n`);
    for (const silent of [
      "",
      "process.exit(0);",
      "console.log('gate: GREEN'); console.log('x');",
    ]) {
      checkout(silent);
      const result = launch([]);
      expect(result.status).toBe(1);
      expect(result.stderr).toBe(
        `gate: ${COMMAND} exited 0 without "gate: GREEN" as its last line; ${RESTORE}\n`,
      );
    }
  });

  it("passes a SIGTERM it gets on to the bundle, waits for its end, prints why and ends by SIGTERM", () => {
    // The stand-in raises the signal in the launcher by event, once its own handler is installed.
    checkout(
      [
        "const keep = setInterval(() => {}, 60_000);",
        'process.on("SIGTERM", () => { process.stderr.write("bundle: SIGTERM\\n"); clearInterval(keep); });',
        'console.log("✔ lint");',
        'process.kill(process.ppid, "SIGTERM");',
      ].join("\n"),
    );
    const env = { PATH: process.env.PATH, HOME: root };
    const ran = spawnSync(process.execPath, [join(root, "tools/gate/launch.mjs")], {
      cwd: root,
      env,
      encoding: "utf8",
    });
    expect([ran.status, ran.signal, ran.stdout, ran.stderr]).toEqual([
      null,
      "SIGTERM",
      "✔ lint\n",
      `bundle: SIGTERM\ngate: ended by SIGTERM, passed on to ${COMMAND}; no verdict\n`,
    ]);
  });

  describe(".githooks/pre-push", () => {
    const SHA = "1".repeat(40);
    const ZERO = "0".repeat(40);
    const pushTo = (branch) => `refs/heads/agent/1-x ${SHA} refs/heads/${branch} ${ZERO}\n`;
    const prePush = (input) =>
      spawn("sh", [".githooks/pre-push", "origin", "https://github.com/o/r.git"], root, input);

    it("passes a green gate with the budget, and holds a red one", () => {
      checkout(GREEN_BUNDLE);
      const green = prePush(pushTo("agent/1-x"));
      expect(green.status).toBe(0);
      expect(green.stdout).toBe(`args gate run --budget 1200\ncwd ${root}\n\ngate: GREEN\n`);
      checkout(RED_BUNDLE);
      const red = prePush(pushTo("agent/1-x"));
      expect(red.status).toBe(1);
      expect(red.stdout).toMatch(/\ngate: RED \(lint\)\n$/);
    });

    it("holds the push when the bundle is missing", () => {
      checkout(null);
      expect(prePush(pushTo("agent/1-x"))).toEqual({
        status: 1,
        stdout: "",
        stderr: `gate: tools/vendor/aletha.mjs is missing; ${RESTORE}\n`,
      });
    });

    it("refuses a push to main before any gate runs", () => {
      checkout(GREEN_BUNDLE);
      expect(prePush(pushTo("main"))).toEqual({
        status: 1,
        stdout: "",
        stderr:
          "pre-push: pushing to main is blocked. Finish ticket work with: node tools/ticket.mjs ship\n",
      });
    });

    it("ends the gate on a Ctrl-C to its process group: the bundle gets the SIGINT once, passed on", async () => {
      // The hook leads its own group, as a terminal's foreground job does; the stand-in sends
      // SIGINT to that group by event, once its own handler is installed, and counts what arrives.
      checkout(
        [
          'import { appendFileSync } from "node:fs";',
          "const keep = setInterval(() => {}, 60_000);",
          'process.on("SIGINT", () => { appendFileSync("sigint", "1\\n"); clearInterval(keep); });',
          'process.kill(-process.ppid, "SIGINT");',
        ].join("\n"),
      );
      const env = { PATH: process.env.PATH, HOME: root };
      const args = [".githooks/pre-push", "origin", "https://github.com/o/r.git"];
      const hook = spawnAsync("sh", args, { cwd: root, env, detached: true });
      try {
        hook.stdin.end(pushTo("agent/1-x"));
        const ended = await new Promise((resolve) => {
          hook.on("close", (code, signal) => resolve({ code, signal }));
        });
        expect(ended).toEqual({ code: null, signal: "SIGINT" });
        expect(readFileSync(join(root, "sigint"), "utf8")).toBe("1\n");
      } finally {
        try {
          process.kill(-hook.pid, "SIGKILL");
        } catch {
          // gone, as it should be
        }
      }
    });
  });
});
