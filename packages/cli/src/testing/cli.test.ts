import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { MessageChannel, Worker } from "node:worker_threads";
import { afterAll, describe, expect, it } from "vitest";
import { createCli, runCli } from "./index.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = resolve(import.meta.dirname, "../bin.ts");
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "aletha-cli-")));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

/** The same call as a process of its own. */
function spawned(args: readonly string[], cwd: string, env: NodeJS.ProcessEnv = process.env) {
  const result = spawnSync(process.execPath, [BIN, ...args], { cwd, env, encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function inProcess(args: readonly string[], cwd: string, env?: NodeJS.ProcessEnv) {
  const { status, stdout, stderr } = runCli(args, env === undefined ? { cwd } : { cwd, env });
  return { status, stdout, stderr };
}

/** A program module whose only command does `body`. */
function program(name: string, body: string): URL {
  const file = join(SCRATCH, `${name}.mjs`);
  const command = `{ commands: [], exitOverride() {}, async parseAsync() { ${body} } }`;
  writeFileSync(file, `export const createProgram = () => (${command});\n`);
  return pathToFileURL(file);
}

describe("runCli", () => {
  it.each([
    [["--version"]],
    [["--help"]],
    [["gate", "--help"]],
    [["nope"]],
    [["gate", "run", "--only", "nope"]],
    [["policy", "check"]],
    [["map", "lint"]],
    [["gate", "run", "--only", "skills,corrections,codeowners"]],
  ])("ends and prints as a process of its own does: aletha %j", (args) => {
    expect(inProcess(args, REPO_ROOT)).toEqual(spawned(args, REPO_ROOT));
  });

  it("runs in the call's directory with the call's environment, and restores both", () => {
    const cwd = process.cwd();
    const env = { PATH: process.env.PATH, NO_COLOR: "1", ALETHA_PROBE: undefined };
    process.env.ALETHA_PROBE = "kept";
    try {
      expect(inProcess(["map", "lint"], SCRATCH, env)).toEqual(
        spawned(["map", "lint"], SCRATCH, env),
      );
      expect(inProcess(["map", "lint"], SCRATCH, env).status).toBe(1);
      expect(process.cwd()).toBe(cwd);
      expect(process.env.ALETHA_PROBE).toBe("kept");
    } finally {
      delete process.env.ALETHA_PROBE;
    }
  });

  it("gives stdout and stderr in the order written", () => {
    const cli = createCli(
      program("both", 'console.log("a"); console.error("b"); console.log("c");'),
    );
    expect(cli([])).toEqual({ status: 0, stdout: "a\nc\n", stderr: "b\n", output: "a\nb\nc\n" });
  });

  it("keeps no exit code of an earlier call", () => {
    const cli = createCli(program("code", "process.exitCode = process.argv.length - 2;"));
    expect(cli(["x", "y", "z"]).status).toBe(3);
    expect(cli([]).status).toBe(0);
  });

  it("answers for a command that ends the thread, then starts again", () => {
    const cli = createCli(
      program("exit", 'console.log("before"); process.exit(Number(process.argv[2]));'),
    );
    expect(cli(["3"])).toEqual({ status: 3, stdout: "before\n", stderr: "", output: "before\n" });
    expect(cli(["0"]).status).toBe(0);
  });

  it("is exit 1 with the error on stderr for an error thrown outside the awaited chain", () => {
    const late = 'setTimeout(() => { throw new Error("late"); }, 0); await new Promise(() => {});';
    const result = createCli(program("late", late))([]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^Error: late\n/);
  });

  it("is exit 1 with the error on stderr for a command that throws", () => {
    const result = createCli(program("throws", 'throw new Error("no");'))([]);
    expect(result).toMatchObject({ status: 1, stdout: "" });
    expect(result.stderr).toMatch(/^Error: no\n/);
  });

  it("gives the command the request's directory, whatever the thread's own view of it is", async () => {
    // The test process stays where it is: only the request names SCRATCH (#901).
    expect(process.cwd()).not.toBe(SCRATCH);
    const body =
      'console.log(process.cwd()); console.log((await import("node:path")).resolve("."));';
    const worker = new Worker(new URL("./cli-worker.ts", import.meta.url), {
      execArgv: [],
      workerData: program("cwd", body).href,
    });
    try {
      const done = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
      const { port1, port2 } = new MessageChannel();
      const answer = new Promise<{ stdout: string }>((resolve) => {
        port1.once("message", resolve);
      });
      worker.postMessage({ args: [], cwd: SCRATCH, done, port: port2 }, [port2]);
      expect((await answer).stdout).toBe(`${SCRATCH}\n${SCRATCH}\n`);
      port1.close();
    } finally {
      await worker.terminate();
    }
  });
});
