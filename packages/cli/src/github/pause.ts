/**
 * Blocks for `ms` before a call to GitHub is made again, as the ticket tools' polls do (`sleep` in
 * `tools/lib/sh.mjs`): no GitHub event says when a failed call may work again, the client sends
 * one request at a time, and a blocked thread keeps the process alive, where the unref'd timer of
 * an `AbortSignal.timeout` would let it exit.
 */
export function pause(ms: number): Promise<void> {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  return Promise.resolve();
}
