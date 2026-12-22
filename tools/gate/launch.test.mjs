import { spawn as spawnAsync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit } from "../../fixtures/git/scratch.ts";
import { ROOT } from "../lib/sh.mjs";
import { BUNDLE } from "../promote.mjs";
import {
  BUDGET_SECONDS,
  RESTORE,
  bundleArgs,
  launch as launchOutput,
  launchSplit,
  mergeOutcomes,
  mergeReports,
  readOutcome,
  splits,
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

describe("splits", () => {
  it("splits with either spelling of --record but not with --only or a missing value", () => {
    for (const flags of [["--record", "pre-push"], ["--record=pre-push"]]) {
      expect(splits(flags)).toBe(true);
      expect(splits([...flags, "--only", "test"])).toBe(false);
      expect(splits(["--only=lint", ...flags])).toBe(false);
    }
    expect(splits(["--record"])).toBe(false);
  });

  it.each([
    [[]],
    [["--durations"]],
    [["--"]],
    [["--budget", "300"]],
    [["--root", "pr"]],
    [["--budget=300"]],
    [["--root=pr"]],
    [["--durations", "--root", "pr", "--budget=300", "--"]],
  ])("runs the plain gate as its two phases: %j", (args) => {
    expect(splits(args)).toBe(true);
  });

  it.each([
    [["--phase", "static"]],
    [["--only", "lint"]],
    [["--changed"]],
    [["--base", "main"]],
    [["--edited", "a.ts"]],
    [["--fix"]],
    [["--results", "r.json"]],
    [["--config", "gate.json"]],
    [["-h"]],
    [["--help"]],
    [["--nope"]],
    [["--durations", "--only", "lint"]],
    [["--budget"]],
    [["--root"]],
  ])("keeps a gate that selects or changes checks one run: %j", (args) => {
    expect(splits(args)).toBe(false);
  });
});

describe("mergeReports", () => {
  it("lists both phases' rows over one green verdict", () => {
    expect(mergeReports("✔ format\n✔ lint\n\ngate: GREEN\n", "✔ test\n\ngate: GREEN\n")).toBe(
      "✔ format\n✔ lint\n✔ test\n\ngate: GREEN\n",
    );
  });

  it("keeps a red static row's detail block and names its id", () => {
    const red = "✔ format\n✖ lint\n\n✖ lint\nbad\nfix: run eslint\n\ngate: RED (lint)\n";
    expect(mergeReports(red, "✔ test\n\ngate: GREEN\n")).toBe(
      "✔ format\n✖ lint\n✔ test\n\n✖ lint\nbad\nfix: run eslint\n\ngate: RED (lint)\n",
    );
  });

  it("names the red ids of both, static first, after both detail blocks", () => {
    const statics = "✖ format\n✖ lint\n\n✖ format\nx\n\n✖ lint\ny\n\ngate: RED (format, lint)\n";
    const exec = "✖ test\n\n✖ test\nz\n\ngate: RED (test)\n";
    expect(mergeReports(statics, exec)).toBe(
      "✖ format\n✖ lint\n✖ test\n\n✖ format\nx\n\n✖ lint\ny\n\n✖ test\nz\n\ngate: RED (format, lint, test)\n",
    );
  });

  it("keeps the seconds of --durations on each row", () => {
    expect(mergeReports("✔ lint (1.2 s)\n\ngate: GREEN\n", "✔ test (61.0 s)\n\ngate: GREEN")).toBe(
      "✔ lint (1.2 s)\n✔ test (61.0 s)\n\ngate: GREEN\n",
    );
  });

  it("merges a report that is only its verdict line", () => {
    expect(mergeReports("gate: GREEN\n", "✔ test\n\ngate: GREEN\n")).toBe(
      "✔ test\n\ngate: GREEN\n",
    );
    expect(mergeReports("gate: GREEN\n", "gate: GREEN\n")).toBe("gate: GREEN\n");
  });
});

describe("mergeOutcomes", () => {
  const stdout = (text) => ({ stream: "stdout", text });
  const stderr = (text) => ({ stream: "stderr", text });
  /** An `outcome` with a verdict, as `launch` returns it: the bundle's stderr, then its report. */
  const judged = (code, report, warning = "") => ({
    code,
    output: [stderr(warning), stdout(report)],
  });
  const GREEN_EXEC = judged(0, "✔ test\n\ngate: GREEN\n");

  it("merges two verdicts: both stderr entries first, exit 0 only when both are green", () => {
    const statics = judged(0, "✔ lint\n\ngate: GREEN\n", "a warning\n");
    expect(mergeOutcomes(statics, judged(0, "✔ test\n\ngate: GREEN\n", "another\n"))).toEqual({
      code: 0,
      output: [
        stderr("a warning\n"),
        stderr("another\n"),
        stdout("✔ lint\n✔ test\n\ngate: GREEN\n"),
      ],
    });
    const red = judged(1, "✖ lint\n\n✖ lint\nbad\n\ngate: RED (lint)\n");
    expect(mergeOutcomes(red, GREEN_EXEC)).toEqual({
      code: 1,
      output: [stdout("✖ lint\n✔ test\n\n✖ lint\nbad\n\ngate: RED (lint)\n")],
    });
  });

  it("ends by the signal one run names, with both outputs in order", () => {
    const note = stderr("gate: ended by SIGTERM, passed on; no verdict\n");
    const ended = { code: 143, signal: "SIGTERM", output: [stderr(""), stdout("✔ test\n"), note] };
    expect(mergeOutcomes(judged(0, "✔ lint\n\ngate: GREEN\n"), ended)).toEqual({
      code: 143,
      signal: "SIGTERM",
      output: [stdout("✔ lint\n\ngate: GREEN\n"), stdout("✔ test\n"), note],
    });
  });

  it("ends with a refusal on one side and exit 1, beside a green run on the other without its verdict", () => {
    const refusal = stderr("error: unknown option '--nope'\n");
    const refused = { code: 1, output: [refusal, stdout("")] };
    for (const merged of [mergeOutcomes(refused, GREEN_EXEC), mergeOutcomes(GREEN_EXEC, refused)]) {
      expect(merged).toEqual({ code: 1, output: [stdout("✔ test\n"), refusal] });
    }
    // A red verdict beside a refusal stays: it is true, and the cause still comes last.
    const red = { code: 1, output: [stderr(""), stdout("✖ lint\n\ngate: RED (lint)\n")] };
    expect(mergeOutcomes(red, refused)).toEqual({
      code: 1,
      output: [stdout("✖ lint\n\ngate: RED (lint)\n"), refusal],
    });
    // A report that is only a green verdict leaves nothing.
    const bare = { code: 0, output: [stderr(""), stdout("gate: GREEN\n")] };
    expect(mergeOutcomes(refused, bare)).toEqual({ code: 1, output: [refusal] });
  });

  it("is exit 1 with the cause as last line when one run exits 0 without a verdict", () => {
    const cause = stderr(`gate: ${COMMAND} exited 0 without "gate: GREEN" as its last line\n`);
    const silent = { code: 1, output: [stdout("✔ lint\n"), stderr(""), cause] };
    const merged = mergeOutcomes(silent, GREEN_EXEC);
    expect(merged.code).toBe(1);
    expect(merged.output.at(-1)).toEqual(cause);
    expect(merged.output).toContainEqual(stdout("✔ lint\n"));
  });

  it("prints the same failure of both runs once", () => {
    const missing = { code: 1, output: [stderr("gate: tools/vendor/aletha.mjs is missing\n")] };
    expect(mergeOutcomes(missing, missing)).toEqual(missing);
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
/** A bundle stand-in that prints the row `✔ <phase>-row` of the `--phase` it got, then GREEN. */
const PHASE_BUNDLE = [
  'const phase = process.argv[process.argv.indexOf("--phase") + 1];',
  "process.stdout.write(`✔ ${phase}-row\\n\\ngate: GREEN\\n`);",
].join("\n");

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
    const promote = [
      "tools/promote.mjs",
      "tools/promote-parse.mjs",
      "tools/promote-code.mjs",
      "tools/promote-lagging.mjs",
    ];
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
    expect(below).toContain(
      `args gate run --budget 1200 --root ${root}/pr/pr --phase static\ncwd ${root}\n`,
    );
  });

  it("runs a plain gate as both phases at once, one report and one verdict; a phase as one run", async () => {
    checkout(PHASE_BUNDLE);
    expect(launch([])).toEqual({
      status: 0,
      stdout: "✔ static-row\n✔ exec-row\n\ngate: GREEN\n",
      stderr: "",
    });
    expect(launch(["--durations"]).stdout).toBe("✔ static-row\n✔ exec-row\n\ngate: GREEN\n");
    expect(launch(["--phase", "static"])).toEqual({
      status: 0,
      stdout: "✔ static-row\n\ngate: GREEN\n",
      stderr: "",
    });
    expect(await launchSplit([], root, root)).toEqual({
      code: 0,
      output: [{ stream: "stdout", text: "✔ static-row\n✔ exec-row\n\ngate: GREEN\n" }],
    });
  });

  it("ends red with a refusal of one phase as last line beside a green other phase", () => {
    checkout(
      [
        'if (process.argv.includes("static")) {',
        "  process.stderr.write('static refused\\n'); process.exitCode = 1;",
        "} else process.stdout.write('✔ test\\n\\ngate: GREEN\\n');",
      ].join("\n"),
    );
    expect(launch([])).toEqual({
      status: 1,
      stdout: "✔ test\n",
      stderr: "static refused\n",
    });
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
    const launcher = [join(root, "tools/gate/launch.mjs"), "--phase", "static"];
    const ran = spawnSync(process.execPath, launcher, {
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

    it("passes --record pre-push and the budget to both phases, and holds a red gate", () => {
      checkout(GREEN_BUNDLE);
      const green = prePush(pushTo("agent/1-x"));
      expect(green.status).toBe(0);
      expect(green.stdout).toBe(
        `args gate run --budget 1200 --record pre-push --phase static\ncwd ${root}\n` +
          `args gate run --budget 1200 --record pre-push --phase exec\ncwd ${root}\n\ngate: GREEN\n`,
      );
      checkout(RED_BUNDLE);
      const red = prePush(pushTo("agent/1-x"));
      expect(red.status).toBe(1);
      expect(red.stdout).toMatch(/\ngate: RED \(lint, lint\)\n$/);
    });

    function recordingCheckout() {
      checkout(null);
      mkdirSync(join(root, dirname(BUNDLE)), { recursive: true });
      copyFileSync(join(ROOT, BUNDLE), join(root, BUNDLE));
      mkdirSync(join(root, ".aletha"));
      copyFileSync(
        join(ROOT, "fixtures/gate/record/.aletha/policy.json"),
        join(root, ".aletha/policy.json"),
      );
      const env = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" };
      initScratchGit({ cwd: root, env, quiet: true, branch: "bot/7-probe" });
      const checks = [
        { id: "lint", phase: "static", run: "exit 1" },
        { id: "test", phase: "exec", run: "exit 1" },
      ];
      writeFileSync(join(root, ".aletha/gate.json"), JSON.stringify({ schema: 1, checks }));
      return join(root, ".aletha/evidence/7/rounds.jsonl");
    }

    it("records each red phase through the promoted CLI, but not a manual gate", () => {
      const rounds = recordingCheckout();
      const pushed = prePush(pushTo("bot/7-probe"));
      expect(pushed.status).toBe(1);
      expect(pushed.stdout).toMatch(/gate: RED \(lint, test\)\n$/);
      expect(pushed.stderr).toBe("");
      const text = readFileSync(rounds, "utf8");
      const lines = text
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(lines.map(({ source, red }) => [source, red]).sort()).toEqual([
        ["pre-push", ["lint"]],
        ["pre-push", ["test"]],
      ]);
      expect(launch([])).toEqual(pushed);
      expect(readFileSync(rounds, "utf8")).toBe(text);
    });

    it("holds a red push without recording either phase through a rounds symlink", () => {
      const rounds = recordingCheckout();
      const target = join(root, "notes");
      writeFileSync(target, "untouched\n");
      mkdirSync(dirname(rounds), { recursive: true });
      symlinkSync(target, rounds);
      const pushed = prePush(pushTo("bot/7-probe"));
      expect(pushed.status).toBe(1);
      expect(pushed.stdout).toMatch(/gate: RED \(lint, test\)\n$/);
      expect(pushed.stderr.match(/gate: rounds not recorded:/g)).toHaveLength(2);
      expect(readFileSync(target, "utf8")).toBe("untouched\n");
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
      // The hook leads its own group, as a terminal's foreground job does; once both phases'
      // stand-ins have their handlers, the exec one sends SIGINT to that group, and each counts
      // what arrives.
      checkout(
        [
          'import { appendFileSync, existsSync, writeFileSync } from "node:fs";',
          'const phase = process.argv[process.argv.indexOf("--phase") + 1];',
          "const keep = setInterval(() => {}, 60_000);",
          'process.on("SIGINT", () => { appendFileSync("sigint", `${phase}\\n`); clearInterval(keep); });',
          "writeFileSync(`ready-${phase}`, '');",
          'if (phase === "exec") {',
          "  const poll = setInterval(() => {",
          '    if (!existsSync("ready-static")) return;',
          "    clearInterval(poll);",
          '    process.kill(-process.ppid, "SIGINT");',
          "  }, 10);",
          "}",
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
        const counted = readFileSync(join(root, "sigint"), "utf8").split("\n").filter(Boolean);
        expect(counted.sort()).toEqual(["exec", "static"]);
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
