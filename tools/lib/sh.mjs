import { spawn, spawnSync } from "node:child_process";
import { constants } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Absolute repo root, derived from this file's location (tools/lib/sh.mjs). */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

function childEnv(opts) {
  if (opts.replaceEnv) return opts.env ?? {};
  return opts.env ? { ...process.env, ...opts.env } : process.env;
}

/** `run`'s result: the exit `code`, each stream, and `out`, stdout then stderr then `note`. Pure. */
function result({ stdout, stderr }, code, note = "") {
  return { code, stdout, stderr, out: `${stdout}${stderr}${note}` };
}

/** `note` on a line of its own when the child printed anything, else `note` alone. Pure. */
function afterOutput({ stdout, stderr }, note) {
  return stdout + stderr ? `\n${note}` : note;
}

/** The note for a child of `cmd` that ran past `opts.timeout`: always on a line of its own. Pure. */
function timeoutNote(cmd, opts) {
  return `\n${cmd}: timed out after ${opts.timeout} ms`;
}

/**
 * How a `spawnSync` child of `cmd` ended, as `[code, note]`: its exit status, 124 with a note on
 * timeout, 1 with a note on spawn error or signal. Pure.
 */
function syncEnding(cmd, opts, { error, status, signal }, printed) {
  if (error?.code === "ETIMEDOUT") return [124, timeoutNote(cmd, opts)];
  if (error) return [1, afterOutput(printed, `${cmd}: ${error.message}`)];
  if (status === null) return [1, afterOutput(printed, `${cmd}: killed by ${signal}`)];
  return [status, ""];
}

/**
 * Runs a command synchronously and never throws. Returns `{ code, stdout, stderr, out }`:
 * parsers read `stdout`; `out` is stdout followed by stderr (plus a note on timeout, spawn error
 * or signal) for messages. `code` is the exit status, 124 on timeout, 1 on spawn error or signal.
 * `opts.env` is merged over `process.env`; with `opts.replaceEnv` it is the child's whole
 * environment instead.
 */
export function run(cmd, args = [], opts = {}) {
  const spawned = spawnSync(cmd, args, {
    cwd: opts.cwd ?? ROOT,
    input: opts.input,
    timeout: opts.timeout,
    env: childEnv(opts),
    shell: opts.shell ?? false,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  const printed = { stdout: spawned.stdout ?? "", stderr: spawned.stderr ?? "" };
  const [code, note] = syncEnding(cmd, opts, spawned, printed);
  return result(printed, code, note);
}

/** Signals a launcher passes on to the child it started (#532). */
const FORWARDED = ["SIGINT", "SIGTERM", "SIGHUP"];
/** Milliseconds a child may take to end after a passed-on signal before it gets SIGKILL. */
const GRACE_MS = 5000;

/**
 * Installs SIGINT, SIGTERM and SIGHUP handlers that pass the first signal on to `target.child`
 * and, when `grace()` (an AbortSignal made at that moment) aborts, send SIGKILL to the child's pid
 * and close its pipes. Later signals do nothing: a second one could reach the child while its own
 * handler, already removed, is still ending its checks, and end it by default. The caller installs
 * them before it spawns: a handler runs only from the event loop, after the synchronous spawn set
 * `target.child`, so a signal that arrives before the child has a pid is passed on the moment it
 * has one, never lost (#217's handlers-before-spawn). Returns `received()`, the first signal or
 * null, and `release()`, which removes the handlers and the pending SIGKILL.
 */
function forwardSignals(target, grace) {
  let received = null;
  let deadline = null;
  const kill = () => {
    target.child?.kill("SIGKILL");
    target.child?.stdout?.destroy();
    target.child?.stderr?.destroy();
  };
  const handler = (signal) => {
    if (received !== null) return;
    received = signal;
    target.child?.kill(signal);
    deadline = grace();
    if (deadline.aborted) kill();
    else deadline.addEventListener("abort", kill, { once: true });
  };
  for (const signal of FORWARDED) process.on(signal, handler);
  const release = () => {
    for (const signal of FORWARDED) process.removeListener(signal, handler);
    deadline?.removeEventListener("abort", kill);
  };
  return { received: () => received, release };
}

/** `run`'s result for a child that ended as `ending` says, with what it printed. Pure. */
function settle(cmd, opts, printed, ending) {
  if (ending.received !== null) {
    return {
      ...result(printed, 128 + constants.signals[ending.received]),
      signal: ending.received,
    };
  }
  if (ending.deadline?.aborted) return result(printed, 124, timeoutNote(cmd, opts));
  if (ending.error !== null) {
    return result(printed, 1, afterOutput(printed, `${cmd}: ${ending.error.message}`));
  }
  if (ending.code === null) {
    return result(printed, 1, afterOutput(printed, `${cmd}: killed by ${ending.signal}`));
  }
  return result(printed, ending.code);
}

/**
 * Spawns `cmd` as `run` does, but asynchronously and as the leader of its own process group
 * (`detached`: a new session), so a signal sent to the caller's group (Ctrl-C in a terminal, a
 * harness that ends a hook's group) reaches it once, passed on by the caller: delivered twice, the
 * second could end the bundle by default while its handler is still ending its checks (measured
 * with a SIGINT to the pre-push hook's group, #532). At `opts.timeout` ms (`ending.deadline`) it
 * gets SIGTERM, as `spawnSync`'s timeout sends. Null with `ending.error` if `spawn` threw.
 */
function start(cmd, args, opts, ending) {
  try {
    const options = { cwd: opts.cwd ?? ROOT, env: childEnv(opts), shell: opts.shell ?? false };
    if (opts.timeout !== undefined) ending.deadline = AbortSignal.timeout(opts.timeout);
    return spawn(cmd, args, { ...options, stdio: "pipe", detached: true, signal: ending.deadline });
  } catch (error) {
    ending.error = error;
    return null;
  }
}

/**
 * `run` for a launcher (`pnpm gate`, the stop hook): the same result, as a promise, while the
 * first SIGINT, SIGTERM or SIGHUP to this process is passed on to the child, which ends on it; one
 * that has not ended 5 s later gets SIGKILL to its pid (its own children are its business: the
 * bundle's checks lead their own groups, which only the bundle ends). `opts.killAfter`, an
 * AbortSignal, replaces those 5 s (tests). `spawnSync` blocks the event loop, so no handler could
 * run while `run` waits. The handlers exist from before the spawn until the child ended; when
 * `spawn` throws they are removed at once, and a signal not yet dispatched then is dropped (no
 * child runs). When this process got such a signal, the result names it as `signal` and `code` is
 * its conventional exit code (128 + its number); the caller ends with `raise`. The result differs
 * from `run`'s only in a spawn error's wording (`spawn` for `spawnSync`) and in having no
 * `maxBuffer`.
 */
export function runForwarding(cmd, args = [], opts = {}) {
  const target = { child: null };
  const grace = () => opts.killAfter ?? AbortSignal.timeout(GRACE_MS);
  const signals = forwardSignals(target, grace);
  const ending = { error: null, deadline: undefined };
  const collected = { stdout: "", stderr: "" };
  return new Promise((resolve) => {
    const finish = (code, signal) => {
      signals.release();
      resolve(
        settle(cmd, opts, collected, { ...ending, code, signal, received: signals.received() }),
      );
    };
    const child = start(cmd, args, opts, ending);
    if (child === null) {
      finish(null, null);
      return;
    }
    target.child = child;
    child.stdout.setEncoding("utf8").on("data", (chunk) => (collected.stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (collected.stderr += chunk));
    child.stdin.on("error", () => undefined);
    child.stdin.end(opts.input ?? "");
    child.on("error", (error) => (ending.error = error));
    child.on("close", finish);
  });
}

/**
 * Ends this process by `signal`, as it would have ended without a handler, once what it wrote to
 * stdout and stderr is flushed: a shell that waits for it then sees the signal (bash stops a loop
 * on a child's SIGINT). A write that fails now (a caller that closed the pipes) is dropped.
 */
export function raise(signal) {
  let pending = 2;
  const end = () => {
    pending -= 1;
    if (pending === 0) process.kill(process.pid, signal);
  };
  for (const stream of [process.stdout, process.stderr]) {
    stream.on("error", () => undefined);
    stream.write("", end);
  }
}

/** Blocks this process for `ms` milliseconds (the ticket tools' polls and re-reads). */
export function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
