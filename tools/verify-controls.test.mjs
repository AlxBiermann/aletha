import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initScratchGit } from "../fixtures/git/scratch.ts";
import { ROOT, run } from "./lib/sh.mjs";
import { controlsCommand } from "./verify-controls/command.mjs";

// A tiny app, skill and fault in a scratch checkout; `exec` stands in for the build and for
// `aletha verify drive`, and answers from the copy it is pointed at. The live pairs need a browser
// and are run by hand (docs/architecture/verify-skill.md).
const FAILURE = '✖ alert: the alert is shown: expected output to contain "- alert"';
const FAULT = {
  id: "probe",
  app: "app",
  skill: "skill",
  feature: "alert",
  fault: "no alert",
  file: "src/a.js",
  find: "alert();\n",
  replace: "",
  build: ["run", "build"],
  step: "the alert is shown",
  failure: FAILURE,
};
const RECORDS = "fixtures/verify-controls/records.json";
/** What the runner prints around a drive; it quotes a path with a blank in the command line only. */
const SERVER = ["## start /a b/serve", '$ "/a b/serve" --port 0', "ready"];
const ENDED = [
  ...["## stop /a b/serve", '$ "/a b/serve" --port 0', "killed by SIGTERM"],
  ...["## close the browser session", "$ aletha drive web close", "exit 0"],
];
const OK = {
  code: 0,
  stdout: [...SERVER, "## the alert is shown", ...ENDED, "verify drive alert: ok", ""].join("\n"),
};
const failedAt = (step, ...failures) =>
  failedRunning("$ aletha drive web click #stop", step, failures);
const failedRunning = (command, step, failures) => ({
  code: 1,
  stdout: [
    ...[...SERVER, "## the alert is shown", "exit 0", `## ${step}`, command],
    ...[...ENDED, ...failures, "verify drive alert: failed", ""],
  ].join("\n"),
});
const failed = (...failures) => failedAt(FAULT.step, ...failures);

let top;
let root;
let runs;
let lines;

const write = (path, text) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

beforeEach(() => {
  top = mkdtempSync(join(tmpdir(), "aletha-controls-test-"));
  root = join(top, "repo");
  mkdirSync(root);
  initScratchGit({ cwd: root, env: process.env, quiet: true });
  write(".gitignore", "node_modules/\ndist/\n");
  write("app/src/a.js", "start();\nalert();\n");
  write("app/src/b.js", "alert();\n");
  write("app/node_modules/dep/index.js", "dep\n");
  write("app/dist/a.js", "an old build\n");
  write("skill/app.mjs", "launch\n");
  writeFaults(FAULT);
  runs = [];
  lines = [];
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(top, { recursive: true, force: true });
});

function writeFaults(...faults) {
  write("fixtures/verify-controls/faults.json", JSON.stringify(faults));
}

/** The driver's honest answer: it fails at the alert when the built copy raises none. */
const honest = (app) => (app.includes("alert();") ? OK : failed(FAILURE));

/** An `exec` whose build copies the source and whose drive answers `answer(built source, side)`. */
function execWith({ answer = honest, build = () => 0 } = {}) {
  return async (command, args, { cwd }) => {
    const side = cwd.endsWith("control") ? "control" : "changed";
    runs.push({ side, cwd, step: command === "pnpm" ? "build" : "drive", args });
    if (command === "pnpm") {
      expect(existsSync(join(cwd, "dist"))).toBe(false);
      mkdirSync(join(cwd, "dist"));
      writeFileSync(join(cwd, "dist/a.js"), readFileSync(join(cwd, "src/a.js")));
      return { code: build(side), stdout: "" };
    }
    return answer(readFileSync(join(cwd, "dist/a.js"), "utf8"), side, cwd);
  };
}

const command = (argv, exec = execWith()) =>
  controlsCommand(argv, { root, exec, log: (line) => lines.push(line) });
const output = () => lines.join("\n");

/** Every file of the scratch checkout with its content, records and installs included. */
function snapshot(dir = root) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.parentPath.includes(".git/"))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
    .map((path) => [path, readFileSync(path, "utf8")]);
}

describe("counterexample verdicts", () => {
  it("a driver that fails only at the planted fault detects it", async () => {
    expect(await command([])).toBe(0);
    expect(output()).toContain("probe alert: detected");
    expect(lines.at(-1)).toBe("controls: 1 detected, 0 missed, 0 inconclusive");
  });

  it("a driver that passes the changed app missed it", async () => {
    expect(await command([], execWith({ answer: () => OK }))).toBe(1);
    expect(output()).toContain("probe alert: missed");
    expect(lines.at(-1)).toBe("controls: 0 detected, 1 missed, 0 inconclusive");
  });

  const TIMEOUT = "✖ timeout: no verdict after 300 s";
  const LAUNCH = "✖ launch: vite exited 1 before it was ready";
  const onChanged = (result) => (app, side) => (side === "changed" ? result : honest(app));
  it.each([
    ["a red control", { answer: () => failed(FAILURE) }, "the unchanged app did not pass"],
    ["a build that fails", { build: (side) => (side === "changed" ? 2 : 0) }, "its build exited 2"],
    ["a launch that fails", { answer: onChanged(failed(LAUNCH)) }, LAUNCH],
    ["a timeout", { answer: onChanged(failed(TIMEOUT)) }, TIMEOUT],
    [
      "the same words at another step",
      { answer: onChanged(failedAt("an earlier check", FAILURE)) },
      '(after "an earlier check")',
    ],
    [
      "the same words at a later step the driver named after a stop",
      { answer: onChanged(failedAt("stop the timer", FAILURE)) },
      '(after "stop the timer")',
    ],
    [
      "the same words at a later step that stops what its own command names",
      { answer: onChanged(failedRunning("$ docker compose stop", "stop docker", [FAILURE])) },
      '(after "stop docker")',
    ],
    ["another failure", { answer: onChanged(failed("✖ alert: other")) }, "✖ alert: other"],
    [
      "a second failure beside the targeted one",
      { answer: onChanged(failed(FAILURE, "✖ stop: the session did not close")) },
      "✖ stop: the session did not close",
    ],
    [
      "the text only in the skill's own output",
      { answer: onChanged({ code: 1, stdout: `| ${FAILURE}\nverify drive alert: failed\n` }) },
      "gave no verdict (exit 1)",
    ],
    ["a drive that was killed", { answer: onChanged({ code: 124, stdout: "" }) }, "(exit 124)"],
  ])("%s is inconclusive, never a detection", async (_, behaviour, reason) => {
    expect(await command([], execWith(behaviour))).toBe(1);
    expect(output()).toContain("probe alert: inconclusive");
    expect(output()).toContain(reason);
    expect(lines.at(-1)).toBe("controls: 0 detected, 0 missed, 1 inconclusive");
  });

  it("a record holds for its inputs only", async () => {
    expect(await command(["--check-records"])).toBe(1);
    expect(output()).toContain("no record in");

    expect(await command(["--capture"])).toBe(0);
    lines = [];
    runs = [];
    expect(await command(["--check-records"])).toBe(0);
    expect(lines.at(-1)).toBe("controls: 1 detected, 0 missed, 0 inconclusive");
    expect(runs).toEqual([]);

    const stale = async (path, text, what) => {
      const before = readFileSync(join(root, path), "utf8");
      write(path, text);
      lines = [];
      expect(await command(["--check-records"])).toBe(1);
      expect(output()).toContain(`the record is stale: ${what} changed since`);
      write(path, before);
    };
    await stale("app/src/b.js", "other\n", "app");
    await stale("skill/app.mjs", "other\n", "skill");
    const other = JSON.stringify([{ ...FAULT, replace: "x;\n" }]);
    await stale("fixtures/verify-controls/faults.json", other, "fault");
    expect(await command(["--check-records"])).toBe(0);
  });

  it("a record is judged again: an edited observation is no detection", async () => {
    await command(["--capture"]);
    const record = JSON.parse(readFileSync(join(root, RECORDS), "utf8"));
    record.cases.probe.changed = record.cases.probe.control;
    write(RECORDS, JSON.stringify(record));
    lines = [];
    expect(await command(["--check-records"])).toBe(1);
    expect(output()).toContain("probe alert: missed");
  });

  it("a fault without a step is no detection, also against a record without one", async () => {
    await command(["--capture"]);
    const stepless = Object.fromEntries(Object.entries(FAULT).filter(([key]) => key !== "step"));
    writeFaults(stepless);
    await command([]);
    expect(output()).toContain("probe alert: inconclusive");
    const record = JSON.parse(readFileSync(join(root, RECORDS), "utf8"));
    const { inputs, control, changed } = record.cases.probe;
    delete changed.step;
    inputs.fault = createHash("sha256").update(JSON.stringify(stepless)).digest("hex");
    record.cases.probe = { inputs, control, changed };
    write(RECORDS, JSON.stringify(record));
    lines = [];
    expect(await command(["--check-records"])).toBe(1);
    expect(output()).toContain("probe alert: inconclusive");
  });

  it("no fault, an unknown case and mixed options are errors", async () => {
    expect(await command(["--case", "other"])).toBe(1);
    expect(await command(["--capture", "--check-records"])).toBe(1);
    expect(lines.every((line) => line.startsWith("usage: "))).toBe(true);
    writeFaults();
    await expect(command([])).rejects.toThrow("no fault");
  });
});

describe("isolation and targeting", () => {
  it("drives the skill itself on two copies that differ in the fault's file alone", async () => {
    const copies = {};
    const exec = execWith({
      answer: (app, side, cwd) => {
        copies[side] = Object.fromEntries(
          snapshot(cwd).map(([path, text]) => [path.slice(cwd.length + 1), text]),
        );
        return honest(app);
      },
    });
    const before = snapshot();
    expect(await command([], exec)).toBe(0);
    expect(snapshot()).toEqual(before);
    const differing = Object.keys(copies.control).filter(
      (path) => copies.control[path] !== copies.changed[path],
    );
    expect(differing).toEqual(["dist/a.js", "src/a.js"]);
    expect(Object.keys(copies.changed)).toEqual(Object.keys(copies.control));
    expect(copies.changed["src/a.js"]).toBe("start();\n");
    const drives = runs.filter(({ step }) => step === "drive");
    expect(drives).toHaveLength(2);
    for (const { args, cwd } of drives) {
      expect(args.slice(1)).toEqual([
        ...["verify", "drive", "alert", "--skill", join(root, "skill"), "--root", cwd],
      ]);
    }
    for (const { cwd } of runs) expect(existsSync(dirname(cwd))).toBe(false);
  });

  it.each([
    ["missing", "start();\n", "the edit target is in src/a.js 0 times, not once"],
    ["ambiguous", "alert();\nalert();\n", "the edit target is in src/a.js 2 times, not once"],
  ])("a %s target stops the pair before anything runs", async (_, source, reason) => {
    write("app/src/a.js", source);
    expect(await command([])).toBe(1);
    expect(output()).toContain(`inconclusive (no alert)\n  ${reason}`);
    expect(runs).toEqual([]);
  });

  it("an app without its install is not driven", async () => {
    rmSync(join(root, "app/node_modules"), { recursive: true });
    expect(await command([])).toBe(1);
    expect(output()).toContain("app is not installed");
    expect(runs).toEqual([]);
  });

  it("a failing step leaves no copy behind and no record", async () => {
    const before = snapshot();
    const exec = execWith({
      answer: () => {
        throw new Error("spawn failed");
      },
    });
    expect(await command(["--capture"], exec)).toBe(1);
    expect(output()).toContain("spawn failed");
    expect(existsSync(dirname(runs[0].cwd))).toBe(false);
    expect(snapshot()).toEqual(before);
  });

  it("a signal ends the run after the copies are gone", async () => {
    const exec = execWith({ answer: () => ({ code: 130, stdout: "", signal: "SIGINT" }) });
    await expect(command([], exec)).rejects.toMatchObject({ signal: "SIGINT" });
    expect(existsSync(dirname(runs[0].cwd))).toBe(false);
  });

  it("a signal while the app is copied starts nothing, leaves no copy and no handler", async () => {
    const temp = join(top, "tmp");
    mkdirSync(temp);
    vi.stubEnv("TMPDIR", temp);
    const handlers = process.listenerCount("SIGINT");
    // Returns at its first wait, which is the copy.
    const running = command([]);
    expect(readdirSync(temp)).toHaveLength(1);
    process.emit("SIGINT", "SIGINT");
    await expect(running).rejects.toMatchObject({ signal: "SIGINT" });
    expect(runs).toEqual([]);
    expect(readdirSync(temp)).toEqual([]);
    expect(process.listenerCount("SIGINT")).toBe(handlers);
  });

  it("an app or skill edited by the drive, and copies that stay, are inconclusive", async () => {
    const edits = execWith({
      answer: (app) => {
        write("skill/app.mjs", "edited\n");
        return honest(app);
      },
    });
    expect(await command([], edits)).toBe(1);
    expect(output()).toContain("the app or the skill changed during the run");

    let locked;
    const locks = execWith({
      answer: (app, side, cwd) => {
        if (side === "changed") {
          locked = join(cwd, "locked");
          mkdirSync(locked);
          writeFileSync(join(locked, "file"), "");
          chmodSync(locked, 0o500);
        }
        return honest(app);
      },
    });
    lines = [];
    expect(await command([], locks)).toBe(1);
    chmodSync(locked, 0o700);
    rmSync(dirname(dirname(locked)), { recursive: true });
    expect(output()).toContain("cleanup failed: ");
    expect(lines.at(-1)).toBe("controls: 0 detected, 0 missed, 1 inconclusive");
  });

  it("the checked-in faults aim at one place each of the current apps", () => {
    const script = join(ROOT, "tools/verify-controls.mjs");
    const { stdout } = run(process.execPath, [script, "--check-records"]);
    expect(stdout).not.toContain("the edit target");
  });
});
