// The CLI for tests, in this process (docs/architecture/gate-exec-time.md): `runCli` runs
// `aletha <args>` in a worker thread that keeps the command tree loaded and blocks until the
// command is done, so a test calls it like `spawnSync(process.execPath, [BIN, ...args], { cwd,
// env })` without a Node start per call (362 ms against 4 ms, measured for #670). A call that
// needs a process of its own (stdin, a signal, a timeout, a shell) keeps `spawnSync`, and so does
// one that depends on a fresh process: the thread keeps its modules loaded from call to call, so
// what a module read when it was loaded (an environment variable) and what a command leaves
// behind (a timer, an open handle, module state) live on into the next call of the same test file.
import { MessageChannel, SHARE_ENV, Worker, receiveMessageOnPort } from "node:worker_threads";
import * as upgrade from "./ratchet-upgrade-fixture.ts";

export { configureScratchGit, initScratchGit } from "../../../../fixtures/git/scratch.ts";
export * as consumerFixture from "./consumer-repo.ts";
export * as factoryMainLine from "../../../../fixtures/factory/main-line.ts";
export * as factoryRepo from "../../../../fixtures/factory/repo.ts";
export * as factoryScene from "../../../../fixtures/factory/context.ts";
export * as githubStub from "../../../../fixtures/factory/github-stub.ts";
export * from "./workflow-data.ts";
export * as gatePlanFixture from "./gate-plan-fixture.ts";
export * as metricsApi from "./metrics-api-stub.ts";
export { metricsHistory } from "./metrics-history.ts";
export * as screenReplay from "./screen-replay-fixture.ts";
export * as screenScore from "./screen-replay-score.ts";
export * as suggestReplay from "./suggest-replay-fixture.ts";
export * as transcripts from "./transcript-fixture.ts";

/** Expected manifest order, independent of the file discovery used by init and update. */
export const GENERATOR_FILES = [
  ".agents/skills/create-verification-skill/SKILL.md",
  ".agents/skills/create-verification-skill/references/angular.md",
  ".agents/skills/create-verification-skill/references/electron.md",
  ".agents/skills/create-verification-skill/references/http.md",
  ".agents/skills/create-verification-skill/references/mobile.md",
  ".agents/skills/create-verification-skill/references/next.md",
  ".agents/skills/create-verification-skill/references/no-driver.md",
  ".agents/skills/create-verification-skill/references/python.md",
  ".agents/skills/create-verification-skill/references/spring.md",
  ".agents/skills/create-verification-skill/references/tty.md",
  ".agents/skills/create-verification-skill/references/vue.md",
  ".agents/skills/create-verification-skill/references/web.md",
] as const;

/** The files of every skill `init` installs, in the manifest's order. */
export const TRACKED_SKILL_FILES = [
  ".agents/skills/correct/SKILL.md",
  ".agents/skills/correct/references/proposals.md",
  ".agents/skills/correct/references/triage.md",
  ...GENERATOR_FILES,
] as const;

/** How a call ended: what `spawnSync` reports, plus both streams in the order written. */
interface CliResult {
  /** The exit code the CLI process would have ended with. */
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
  /** stdout and stderr as one text, in the order written (a child run with `2>&1`). */
  readonly output: string;
}

interface CliOptions {
  /** The call's working directory. Default: this process's. */
  readonly cwd?: string;
  /** The call's whole environment. Default: this process's. */
  readonly env?: NodeJS.ProcessEnv;
}

/** Runs `aletha <args>` and returns when the command has ended. */
type Cli = (args: readonly string[], options?: CliOptions) => CliResult;

/** What the worker answers: the result, and whether the worker thread ended with it. */
interface Answer extends CliResult {
  readonly died: boolean;
}

const WORKER = new URL("./cli-worker.ts", import.meta.url);
/**
 * Milliseconds a call may take before it throws: vitest's test timeout cannot end a test that
 * blocks its thread, so a command that hangs would hang the run.
 */
const CALL_LIMIT_MS = 120_000;

/** Makes `process.env` hold exactly `env` (an undefined value is an absent name); returns what it held. */
function replaceEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const before = { ...process.env };
  for (const name of Object.keys(process.env)) {
    if (env[name] === undefined) Reflect.deleteProperty(process.env, name);
  }
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && process.env[name] !== value) process.env[name] = value;
  }
  return before;
}

/**
 * A `Cli` over the module at `program`, which exports `createProgram(): Command` (the CLI's own:
 * `runCli`). One worker thread per `Cli`, started with the first call and replaced after a call
 * that ended it. The worker shares this process's environment and working directory, so a call
 * sets both for its duration and restores them: the command and the processes it starts see what
 * a child started with `cwd` and `env` would see. The directory also goes along with the call,
 * as the worker's `process.cwd()` (cli-worker.ts): Node's own view in the worker can lag behind.
 */
export function createCli(program: URL): Cli {
  let worker: Worker | undefined;
  return (args, options = {}) => {
    worker ??= new Worker(WORKER, { env: SHARE_ENV, execArgv: [], workerData: program.href });
    worker.unref();
    const cwd = process.cwd();
    const env = options.env === undefined ? undefined : replaceEnv(options.env);
    try {
      if (options.cwd !== undefined) process.chdir(options.cwd);
      const done = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
      const { port1, port2 } = new MessageChannel();
      worker.postMessage({ args, cwd: process.cwd(), done, port: port2 }, [port2]);
      Atomics.wait(done, 0, 0, CALL_LIMIT_MS);
      const answer = receiveMessageOnPort(port1)?.message as Answer | undefined;
      port1.close();
      if (answer === undefined) {
        void worker.terminate();
        worker = undefined;
        throw new Error(
          `aletha ${args.join(" ")}: no answer within ${String(CALL_LIMIT_MS / 1000)} s; the worker was ended`,
        );
      }
      if (answer.died) worker = undefined;
      const { status, stdout, stderr, output } = answer;
      return { status, stdout, stderr, output };
    } finally {
      process.chdir(cwd);
      if (env !== undefined) replaceEnv(env);
    }
  };
}

/** `aletha <args>` from this checkout's sources: `packages/cli/src/program.ts`. */
export const runCli: Cli = createCli(new URL("../program.ts", import.meta.url));

/** Only the two upgrade suites build a repository and install its cleanup hooks. */
export function ratchetUpgradeFixture(hooks: upgrade.Hooks) {
  const { setup, ...fixture } = upgrade;
  function run(cwd: string, args: string[], extra: NodeJS.ProcessEnv = {}) {
    return runCli(["ratchet", ...args], { cwd, env: { ...fixture.ENV, ...extra } });
  }
  function accept(cwd: string, args: string[], env?: NodeJS.ProcessEnv) {
    const result = run(cwd, args, env);
    hooks.expect(result.status, result.output).toBe(0);
    return result.stdout;
  }
  return { ...fixture, run, accept, ...setup(accept, hooks) };
}
