import { spawn } from "node:child_process";
import type { ChildProcess, SpawnOptions } from "node:child_process";

/**
 * Sends `signal` (default SIGKILL; 0 only probes) to the process group `pid` leads; true when it
 * was delivered (on Linux also to a group of unreaped zombies only). A group that is gone
 * (`ESRCH`) or holds only zombies (`EPERM` on macOS) needs nothing more.
 */
export function killGroup(
  pid: number | undefined,
  signal: NodeJS.Signals | 0 = "SIGKILL",
): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code !== "ESRCH" && code !== "EPERM") throw error;
    return false;
  }
}

/**
 * The process groups a caller runs now, each registered the moment it is spawned and removed once
 * it ended, so the caller's signal handler (`forwardSignals`) reaches every one of them.
 * `onGroup` hears of each group as it is registered.
 */
export class ProcessGroups {
  readonly groups = new Set<number>();
  readonly #onGroup: (pid: number, command: string) => void;

  constructor(onGroup: (pid: number, command: string) => void = () => undefined) {
    this.#onGroup = onGroup;
  }

  /** Registers the group `pid` leads, spawned for `command`. */
  addGroup(pid: number, command: string): void {
    this.groups.add(pid);
    this.#onGroup(pid, command);
  }

  removeGroup(pid: number): void {
    this.groups.delete(pid);
  }

  /** SIGKILL to every registered group. */
  killAll(): void {
    for (const pid of this.groups) killGroup(pid);
  }
}

/** How a supervised process ended; `error` when it could not be spawned. */
export interface GroupExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly error: string | null;
}

/** A process group being supervised: the leader, its exit, and its end (exit and pipes closed). */
export interface Supervised {
  /** Null only for a process that could not be spawned at all. */
  readonly child: ChildProcess | null;
  /** Resolves at the leader's exit, after the rest of its group was killed. */
  readonly exited: Promise<GroupExit>;
  /** Resolves once the pipes closed after the exit. Never rejects. */
  readonly ended: Promise<GroupExit>;
  /** Whether the leader's exit was seen: from then on its PID may belong to another process. */
  readonly hasExited: () => boolean;
}

/**
 * Where a group runs: the registry it joins, the budget that kills it, and (for a graceful stop)
 * whether the rest of the group may outlive the leader's exit.
 */
interface GroupScope {
  readonly groups: ProcessGroups;
  readonly budget: AbortSignal;
  readonly keepGroup?: () => boolean;
}

/** How long pipes that a process outside the group still holds are read after the leader's exit. */
const READ_GRACE_MS = 1000;

/**
 * Resolves once everything printed before the leader's exit was read: when the group `ended` (its
 * pipes are at their end), or after `READ_GRACE_MS` when a process that left the group keeps them
 * open. The exit alone says nothing about the pipes: any child's exit in this process, a worker
 * thread's included, makes libuv collect every child that ended, also one whose last output came
 * after the loop had looked at its pipes (#1246).
 */
function pipesRead(ended: Promise<GroupExit>): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      resolve();
    };
    AbortSignal.timeout(READ_GRACE_MS).addEventListener("abort", done, { once: true });
    void ended.then(done);
  });
}

/**
 * Spawns `command` as the leader of a new process group, registered in `scope.groups` in the same
 * synchronous step and until it ends; a signal handler runs only from the event loop, so it never
 * misses the group. It ends when its pipes close after its exit; at the exit the rest of its group
 * is killed (unless `keepGroup()` says a graceful stop gives it time), so only a process that left
 * the group can hold the pipes open. At the `budget` the group is killed, and pipes still held
 * after the exit are closed from this side once their output was read. Throws as `spawn` does
 * (`E2BIG`).
 */
export function superviseGroup(
  command: string,
  args: readonly string[],
  options: SpawnOptions,
  scope: GroupScope,
): Supervised & { readonly child: ChildProcess } {
  const child = spawn(command, args, { ...options, detached: true });
  const { pid } = child;
  if (pid !== undefined) scope.groups.addGroup(pid, command);
  let exit: GroupExit | null = null;
  let error: string | null = null;
  let markExited: (value: GroupExit) => void = () => undefined;
  const exited = new Promise<GroupExit>((resolve) => {
    markExited = resolve;
  });
  const ended = new Promise<GroupExit>((resolve) => {
    const closePipes = (): void => {
      child.stdout?.destroy();
      child.stderr?.destroy();
    };
    const onBudget = (): void => {
      killGroup(pid);
      if (exit !== null) void pipesRead(ended).then(closePipes);
    };
    scope.budget.addEventListener("abort", onBudget, { once: true });
    child.on("error", (spawnError) => (error = spawnError.message));
    child.on("exit", (code, signal) => {
      exit = { code, signal, error };
      if (scope.keepGroup?.() !== true) killGroup(pid);
      if (scope.budget.aborted) void pipesRead(ended).then(closePipes);
      markExited(exit);
    });
    // A process that cannot be spawned emits `error` and `close`, never `exit`.
    child.on("close", (code, signal) => {
      scope.budget.removeEventListener("abort", onBudget);
      if (pid !== undefined) scope.groups.removeGroup(pid);
      exit ??= { code, signal, error };
      markExited(exit);
      resolve({ ...exit, error });
    });
  });
  return { child, exited, ended, hasExited: () => exit !== null };
}

/** How a shell command ended, with what it printed (stdout and stderr in the order written). */
export interface ShellRun extends GroupExit {
  readonly output: string;
  readonly timedOut: boolean;
  readonly overflow: boolean;
}

/** Where a shell command runs, and the output beyond which its group is killed. */
interface ShellOptions {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly maxChars: number;
}

/**
 * Runs `command` with `/bin/sh` as the leader of a new group (`superviseGroup`), stderr into
 * stdout, until its shell exits or the budget ends, and collects its output; beyond `maxChars`
 * the group is killed and the output dropped (`overflow`). Everything the shell and the commands it
 * waited for printed is in the pipes before the exit, and it is read before the result is taken
 * (`pipesRead`). The pipes are then closed, so a process that left the group and still holds them
 * is waited for no longer than that.
 */
export async function runShell(
  command: string,
  options: ShellOptions,
  scope: GroupScope,
): Promise<ShellRun> {
  const group = superviseGroup(
    "/bin/sh",
    ["-c", `exec 2>&1\n${command}`],
    { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"] },
    scope,
  );
  const { child } = group;
  const captured = { output: "", overflow: false };
  const collect = (chunk: string): void => {
    if (captured.overflow) return;
    const output = captured.output + chunk;
    if (output.length <= options.maxChars) {
      captured.output = output;
      return;
    }
    // After the exit only a process that left the group still prints: its output judges nothing.
    if (group.hasExited()) return;
    captured.overflow = true;
    captured.output = "";
    killGroup(child.pid);
  };
  child.stdout?.setEncoding("utf8").on("data", collect);
  child.stderr?.setEncoding("utf8").on("data", collect);
  const exit = await group.exited;
  await pipesRead(group.ended);
  child.stdout?.destroy();
  child.stderr?.destroy();
  return { ...exit, ...captured, timedOut: scope.budget.aborted };
}
