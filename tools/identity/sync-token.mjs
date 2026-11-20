// A synchronous getter over an asynchronous token source, for the synchronous ticket tools (#125).
// The source (`appTokenSource` of app-token.mjs, or a test's) runs in a worker thread of this
// process; the caller blocks on `Atomics.wait` until the worker answers on a message port. The
// token therefore never leaves this process: no pipe, no file, no environment variable, no argv.
// The worker keeps one source for the life of the process, so its cache and refresh margin hold.
import {
  MessageChannel,
  Worker,
  isMainThread,
  receiveMessageOnPort,
  workerData,
} from "node:worker_threads";

const ROLE = "trellis-sync-token";
/** Longest wait for one answer: a mint is three HTTPS requests of at most 30 s each. */
export const ANSWER_TIMEOUT_MS = 100_000;

/** Worker side: answers each request with `{ value }` or `{ error }` (the error's message only). */
function serve({ port, signal, module, exportName, options }) {
  let source = null;
  port.on("message", async () => {
    let reply;
    try {
      source ??= (await import(module))[exportName](options);
      reply = { value: await source() };
    } catch (error) {
      reply = { error: error instanceof Error ? error.message : String(error) };
    }
    port.postMessage(reply);
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
  });
}

if (!isMainThread && workerData?.role === ROLE) serve(workerData);

/**
 * A synchronous getter: each call returns what `(await import(module))[exportName](options)()`
 * resolves to, or throws an Error with the source's message. `options` must be cloneable. The
 * worker starts on the first call and does not keep the process alive.
 */
export function syncTokenSource({ module, exportName, options, timeoutMs = ANSWER_TIMEOUT_MS }) {
  let channel = null;
  const start = () => {
    const { port1, port2 } = new MessageChannel();
    const signal = new Int32Array(new SharedArrayBuffer(4));
    const data = { role: ROLE, port: port2, signal, module, exportName, options };
    // execArgv: [] — an inherited `-e`/`-p` would make the worker run that script, not this file.
    const worker = new Worker(new URL(import.meta.url), {
      workerData: data,
      transferList: [port2],
      execArgv: [],
    });
    worker.unref();
    port1.unref();
    return { port: port1, signal };
  };
  return function token() {
    channel ??= start();
    Atomics.store(channel.signal, 0, 0);
    channel.port.postMessage(null);
    Atomics.wait(channel.signal, 0, 0, timeoutMs);
    const answer = receiveMessageOnPort(channel.port)?.message;
    if (answer === undefined) {
      channel = null; // a late answer must not stand in for the next call's
      throw new Error(`no answer within ${timeoutMs / 1000} s`);
    }
    if (Object.hasOwn(answer, "error")) throw new Error(answer.error);
    return answer.value;
  };
}
