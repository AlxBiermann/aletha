/** Signals that end the CLI; the process groups it runs, each its own, get killed first. */
const FORWARDED: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

/**
 * Installs SIGINT, SIGTERM and SIGHUP handlers: a signal removes them, runs `onSignal` (kill the
 * caller's groups, remove its temp dirs) and is raised again, so the CLI ends as it would have.
 * A caller installs them once, before its first spawn, and removes them after its last (#217):
 * removing the last listener stops libuv's signal handle, and a signal it caught but has not yet
 * dispatched is then dropped, so handlers per spawn would leave that window between two spawns.
 * Returns the handlers' remover.
 */
export function forwardSignals(onSignal: () => void): () => void {
  function release(): void {
    for (const signal of FORWARDED) process.removeListener(signal, handler);
  }
  function handler(signal: NodeJS.Signals): void {
    release();
    try {
      onSignal();
    } finally {
      process.kill(process.pid, signal);
    }
  }
  for (const signal of FORWARDED) process.on(signal, handler);
  return release;
}
