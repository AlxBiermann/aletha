import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanTemps, expectOneLine, tempDir } from "./drive-web-harness.ts";

const CLI = resolve(import.meta.dirname, "../..");
const BIN = join(CLI, "src/bin.ts");
/** Folders whose session a test opened: closed again even when the test failed. */
const opened: string[] = [];

/** Runs `aletha drive tty <args>` in `cwd` in a process of its own: it changes its directory. */
function tty(cwd: string, args: readonly string[], env: NodeJS.ProcessEnv = process.env) {
  const command = [BIN, "drive", "tty", ...args];
  const result = spawnSync(process.execPath, command, { cwd, env, encoding: "utf8" });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

function folder(): string {
  const cwd = tempDir();
  opened.push(cwd);
  return cwd;
}

afterEach(() => {
  for (const cwd of opened.splice(0)) tty(cwd, ["close"]);
  cleanTemps();
});

/** Expects that `args` exits 0; returns what it printed. */
function ok(cwd: string, ...args: string[]): string {
  const { code, out, err } = tty(cwd, args);
  expect([code, err], args.join(" ")).toEqual([0, ""]);
  return out;
}

const sh = (cwd: string, script: string, ...options: string[]) =>
  ok(cwd, "start", ...options, "--", "sh", "-c", script);

const session = (cwd: string) => join(cwd, ".aletha/.cache/drive/aletha");

/** A full-screen program: it shows size and key presses, and leaves with `q`. */
const FULL_SCREEN = `
const out = process.stdout;
let keys = [];
const draw = () => out.write("\\x1b[H\\x1b[2Jsize " + out.columns + "x" + out.rows + "\\r\\nkeys " + keys.join(" ") + "\\r\\n");
process.stdin.setRawMode(true);
out.write("\\x1b[?1049h\\x1b[?1h");
draw();
out.on("resize", draw);
process.stdin.on("data", (bytes) => {
  if (String(bytes) === "q") { out.write("\\x1b[?1049l"); process.exit(4); }
  keys.push(JSON.stringify(String(bytes)));
  draw();
});
`;

describe("aletha drive tty: a command line", () => {
  it("shows output and prompt, types the answer and reports the exit code", () => {
    const cwd = folder();
    expect(sh(cwd, 'printf "name? "; read name; echo "hello $name"; exit 3')).toMatch(
      /^started: sh -c .* \(session aletha, 80x24\)\n$/,
    );
    ok(cwd, "wait", "^name\\?");
    expect(ok(cwd, "screen")).toBe("| name?\ncursor: row 1, column 7 of 80x24\n");
    ok(cwd, "send", "Zoë");
    ok(cwd, "press", "Enter");
    expect(ok(cwd, "exit-code", "--expect", "3")).toBe("exit: 3\n");
    expect(ok(cwd, "screen", "--expect", "^hello Zoë$")).toContain("ended: with exit 3\n");
    const wrong = tty(cwd, ["exit-code", "--expect", "0"]);
    expect([wrong.code, wrong.err]).toEqual([
      1,
      "drive tty: expected exit 0, the command ended with exit 3\n",
    ]);
  });

  it("gives the command a terminal, a fixed TERM and no token of the caller", () => {
    const cwd = folder();
    const env = { ...process.env, GH_TOKEN: "s3cret", TERM: "dumb" };
    const script = 'test -t 0 && test -t 1 && echo "tty $TERM [$GH_TOKEN$SCRIPT]"';
    expect(tty(cwd, ["start", "--", "sh", "-c", script], env).code).toBe(0);
    ok(cwd, "wait", "^tty xterm-256color \\[\\]$");
  });

  it("interrupts the command with Ctrl-C and leaves the shell around it usable", () => {
    const cwd = folder();
    ok(cwd, "start", "--", "sh", "-i");
    ok(cwd, "send", "sleep 600");
    ok(cwd, "press", "Enter");
    ok(cwd, "press", "Ctrl-C");
    ok(cwd, "send", "echo $((40+2))");
    ok(cwd, "press", "Enter");
    ok(cwd, "wait", "^42$");
  });
});

describe("aletha drive tty: a full-screen program", () => {
  it("reads the visible screen, sends keys as the program asked for them, and follows a resize", () => {
    const cwd = folder();
    writeFileSync(join(cwd, "app.mjs"), FULL_SCREEN);
    ok(cwd, "start", "--cols", "40", "--rows", "10", "--", process.execPath, "app.mjs");
    ok(cwd, "wait", "^size 40x10$");
    ok(cwd, "press", "ArrowDown");
    ok(cwd, "wait", "x1b|u001bOB");
    expect(ok(cwd, "screen")).toBe(
      '| size 40x10\n| keys "\\u001bOB"\ncursor: row 3, column 1 of 40x10, full-screen view\n',
    );
    ok(cwd, "resize", "60", "12");
    ok(cwd, "wait", "^size 60x12$");
    ok(cwd, "press", "q");
    expect(ok(cwd, "exit-code")).toBe("exit: 4\n");
    expect(ok(cwd, "screen")).not.toContain("full-screen view");
  });
});

describe("aletha drive tty: what fails", () => {
  it("ends a wait that never matches after its time, with the screen and one line", () => {
    const cwd = folder();
    sh(cwd, "echo ready; read x");
    const { code, out, err } = tty(cwd, ["wait", "never", "--timeout", "1"]);
    expect([code, out]).toEqual([1, "| ready\ncursor: row 2, column 1 of 80x24\n"]);
    expectOneLine(err, "drive tty: 1 s went by and the screen above does not match /never/");
    const still = tty(cwd, ["exit-code", "--timeout", "1"]);
    expectOneLine(still.err, "drive tty: the command still runs after 1 s");
  });

  it("refuses input to a finished command, and a wait on its last screen that cannot match", () => {
    const cwd = folder();
    sh(cwd, "echo bye; exit 2");
    ok(cwd, "exit-code", "--expect", "2");
    expectOneLine(
      tty(cwd, ["send", "x"]).err,
      'drive tty: send "x": the command has ended with exit 2',
    );
    expectOneLine(
      tty(cwd, ["wait", "never"]).err,
      "drive tty: the command ended with exit 2 and the screen above does not match /never/",
    );
  });

  it("refuses a call without a session, an unknown key, a bad pattern and a bad size", () => {
    const cwd = folder();
    expectOneLine(
      tty(cwd, ["screen"]).err,
      'drive tty: session "aletha" is not open; run `aletha drive tty start --session aletha -- <command>`',
    );
    expect(tty(cwd, ["press", "Return"]).err).toMatch(/^drive tty: no key "Return"; keys: Enter, /);
    expect(tty(cwd, ["wait", "("]).err).toMatch(/^drive tty: wait: Invalid regular expression/);
    expect(tty(cwd, ["start", "--cols", "0", "--", "sh"]).err).toMatch(
      /--cols takes a whole number/,
    );
  });

  it("names the install of a missing @xterm/headless and of a missing script", () => {
    const cwd = folder();
    const copy = tempDir();
    cpSync(join(CLI, "src/verify/tty-holder.mjs"), join(copy, "tty-holder.mjs"));
    const start = `import { startHolder } from ${JSON.stringify(join(CLI, "src/verify/tty-start.ts"))};
await startHolder("out", { command: ["true"], cols: 80, rows: 24 }, process.argv[1]).catch((error) => console.log(error.message));`;
    const run = (cliDir: string, env: NodeJS.ProcessEnv) =>
      spawnSync(process.execPath, ["--input-type=module", "-e", start, cliDir], {
        cwd,
        env,
        encoding: "utf8",
      }).stdout;
    expect(run(copy, process.env)).toMatch(
      /^@xterm\/headless not found in .*; install it: `pnpm add -D @xterm\/headless@6\.0\.0`\n$/,
    );
    mkdirSync(join(copy, "bin"));
    expect(run(join(CLI, "src/verify"), { ...process.env, PATH: join(copy, "bin") })).toMatch(
      /^`script` is not on the PATH; it opens the terminal/,
    );
  });
});

describe("aletha drive tty: the session", () => {
  /** The PIDs a script wrote into `file`, once it did. */
  const alive = (pid: string) =>
    spawnSync("ps", ["-o", "stat=", "-p", pid], { encoding: "utf8" }).stdout.trim();

  it("ends every process of the terminal on close, also one that ignores the hang-up", () => {
    const cwd = folder();
    sh(cwd, "sh -c 'trap \"\" HUP TERM; echo child $$; while :; do sleep 1; done' & wait");
    ok(cwd, "wait", "^child \\d+$");
    const child = /child (\d+)/.exec(ok(cwd, "screen"))?.[1] ?? "";
    const state = JSON.parse(readFileSync(join(session(cwd), "tty-state.json"), "utf8")) as {
      pid: number;
    };
    expect(alive(child)).not.toBe("");
    expect(statSync(join(session(cwd), "tty.sock")).mode & 0o777).toBe(0o600);
    expect(statSync(join(session(cwd), "tty-state.json")).mode & 0o777).toBe(0o600);
    expect(ok(cwd, "close")).toBe("closed: session aletha\n");
    expect([alive(child), alive(String(state.pid))]).toEqual(["", ""]);
    expect(readdirSync(session(cwd))).toEqual([]);
    expect(ok(cwd, "close")).toBe("closed: session aletha was not open\n");
  });

  it("ends a command that ignores the hang-up although the session's holder was killed", () => {
    const cwd = folder();
    sh(cwd, "trap '' HUP TERM; echo pid $$; while :; do sleep 1; done");
    ok(cwd, "wait", "^pid \\d+$");
    const pid = /pid (\d+)/.exec(ok(cwd, "screen"))?.[1] ?? "";
    const file = join(session(cwd), "tty-state.json");
    process.kill((JSON.parse(readFileSync(file, "utf8")) as { pid: number }).pid, "SIGKILL");
    expect(alive(pid)).not.toBe("");
    expect(ok(cwd, "close")).toBe("closed: session aletha\n");
    expect(alive(pid)).toMatch(/^Z?$/);
  });

  it("ends a background process that outlived its command", () => {
    const cwd = folder();
    sh(cwd, "trap '' HUP; sleep 600 >/dev/null 2>&1 & echo pid $!");
    ok(cwd, "exit-code", "--expect", "0");
    const pid = /pid (\d+)/.exec(ok(cwd, "screen"))?.[1] ?? "";
    expect(alive(pid)).not.toBe("");
    ok(cwd, "close");
    expect(alive(pid)).toMatch(/^Z?$/);
  });

  it("leaves a process alone that has the shell's PID by now", () => {
    const cwd = folder();
    sh(cwd, "true");
    ok(cwd, "exit-code");
    const other = spawn("sleep", ["600"], { detached: true, stdio: "ignore" });
    const file = join(session(cwd), "tty-state.json");
    const state = JSON.parse(readFileSync(file, "utf8")) as { terminal: object };
    const terminal = { ...state.terminal, shell: other.pid, started: "Thu Jan 1 00:00:00 1970" };
    writeFileSync(file, JSON.stringify({ ...state, terminal }));
    ok(cwd, "close");
    const survived = alive(String(other.pid));
    other.kill("SIGKILL");
    expect(survived).not.toBe("");
  });

  it("ends itself and its command once nobody called it for the idle time", () => {
    const cwd = folder();
    const xterm = join(CLI, "node_modules/@xterm/headless/lib-headless/xterm-headless.mjs");
    const command = ["sh", "-c", "echo $$ > pid; sleep 600"];
    const spec = JSON.stringify({ command, cwd, xterm, cols: 80, rows: 24, idleMs: 1000 });
    const holder = join(CLI, "src/verify/tty-holder.mjs");
    const env = { ...process.env, SHELL: "/bin/sh" };
    const run = spawnSync(process.execPath, [holder, spec], { cwd, env, encoding: "utf8" });
    expect([run.status, run.stdout]).toEqual([0, '{"ok":true}\n']);
    expect(alive(readFileSync(join(cwd, "pid"), "utf8").trim())).toBe("");
  });

  it("closes a session of the same name before it starts a new one", () => {
    const cwd = folder();
    sh(cwd, "echo first; read x");
    expect(sh(cwd, "echo second; read x")).toMatch(
      /^drive tty: closed stale session "aletha" before starting\nstarted: /,
    );
    ok(cwd, "wait", "^second$");
    expect(ok(cwd, "screen")).not.toContain("first");
  });
});
