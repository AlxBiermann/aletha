// The worker thread of `createCli` (index.ts): runs one CLI command per request in this thread
// and answers with its exit code and what it printed. Node loads this file itself (type
// stripping), never vite: the CLI runs as it does under `node packages/cli/src/bin.ts`.
import { enableCompileCache } from "node:module";
import { fileURLToPath } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import type { MessagePort } from "node:worker_threads";
import { CommanderError } from "commander";
import type { Command } from "commander";

interface Request {
  readonly args: readonly string[];
  /** The call's working directory: the test process's, which the caller set for the call. */
  readonly cwd: string;
  /** Set to 1 and notified once the answer is on `port`. */
  readonly done: Int32Array;
  readonly port: MessagePort;
}

/** What the running command printed so far. */
const captured = { stdout: "", stderr: "", output: "" };
type Written = (error?: Error | null) => void;

/** A `write` that collects instead of writing; its callback, if any, is called at once. */
function collect(stream: "stdout" | "stderr"): typeof process.stdout.write {
  return (chunk: string | Uint8Array, encoding?: BufferEncoding | Written, callback?: Written) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    captured[stream] += text;
    captured.output += text;
    (typeof encoding === "function" ? encoding : callback)?.();
    return true;
  };
}
// For good: nothing this thread prints belongs on the test process's own streams.
process.stdout.write = collect("stdout");
process.stderr.write = collect("stderr");

// The working directory as the request names it, never Node's own view in this thread: a worker
// caches the directory per count of the main thread's `chdir`s, and the main thread counts before
// it changes, so a read in between (this thread's start, while the first call changes to its
// directory) keeps the old directory for the whole call (#901).
let cwd = process.cwd();
process.cwd = () => cwd;

function overrideExits(command: Command): void {
  command.exitOverride();
  command.commands.forEach(overrideExits);
}

// A real CLI process starts with the compile cache of its environment (vitest.config.ts).
const cache = process.env.NODE_COMPILE_CACHE;
if (cache !== undefined && cache !== "") enableCompileCache(cache);
const { createProgram } = (await import(workerData as string)) as {
  createProgram: () => Command;
};
// What `process.argv[1]` is under `node bin.ts`: commands that start the CLI again read it.
const BIN = fileURLToPath(new URL("../bin.ts", import.meta.url));

let pending: Request | undefined;

/** Answers the pending request, if there is one, and wakes its caller. */
function answer(status: number, died: boolean): void {
  const request = pending;
  if (request === undefined) return;
  pending = undefined;
  request.port.postMessage({ status, ...captured, died });
  Atomics.store(request.done, 0, 1);
  Atomics.notify(request.done, 0);
}

/** The exit code and output of `aletha <args>`, as its process would have ended. */
async function run(args: readonly string[]): Promise<number> {
  try {
    const program = createProgram();
    overrideExits(program);
    await program.parseAsync([...args], { from: "user" });
    return typeof process.exitCode === "number" ? process.exitCode : 0;
  } catch (error) {
    if (error instanceof CommanderError) return error.exitCode;
    process.stderr.write(
      `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
    return 1;
  }
}

async function serve(request: Request): Promise<void> {
  pending = request;
  cwd = request.cwd;
  Object.assign(captured, { stdout: "", stderr: "", output: "" });
  process.exitCode = undefined;
  process.argv = [process.execPath, BIN, ...request.args];
  const status = await run(request.args);
  process.exitCode = undefined;
  answer(status, false);
}

// A command that ends the thread (`process.exit`, an error outside the awaited chain) still
// answers: its caller is blocked and hears of nothing else.
process.on("uncaughtException", (error) => {
  process.stderr.write(`${error.stack ?? error.message}\n`);
  process.exit(1);
});
process.on("exit", (code) => {
  answer(code, true);
});

let queue = Promise.resolve();
parentPort?.on("message", (request: Request) => {
  queue = queue.then(() => serve(request));
});
