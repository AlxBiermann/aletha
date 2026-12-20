import { LocalError, workTreeTop } from "../local/index.ts";
import { bindAdvisoryUsage, type AdvisoryBinding } from "../usage/index.ts";
import type { DispatchObserver } from "./usage.ts";

// The accounting of one explicit CLI invocation (#1133; docs/architecture/usage.md): the work
// context is bound once, before the first dispatch, and each dispatch the decision client reports
// (#1127) is staged for that context's ticket (#1126), for `aletha usage record` to import. The
// workspace `decide` stays without it: only a command that asks for an invocation stages.

/**
 * What became of the invocation's dispatches: `idle` (none left the process), `staged` (each one
 * staged for the bound ticket), `unattached` (no ticket context: nothing written), `failed`
 * (at least one could not be staged). Never a reason, a path or a value of a call.
 */
export type AccountingStatus = "idle" | "staged" | "unattached" | "failed";

/** Where and for what an explicit command runs. Read from the caller, never from a request. */
export interface InvocationContext {
  /** The command's working directory: the work tree around it is bound, not a guess from input. */
  readonly cwd: string;
  /** The command's environment: `ALETHA_HOME`, and git's without its `GIT_*` variables. */
  readonly env: NodeJS.ProcessEnv;
  /** The home folder holding `.aletha/` when `ALETHA_HOME` is unset. Default: the user's. */
  readonly home?: string;
  /**
   * The work ticket the caller names explicitly: an issue number, never a PR, a reviewed change
   * or a queue entry. A checked-out ticket other than this one leaves the calls unattached.
   */
  readonly ticket?: number;
}

export interface Accounting {
  /** Binds the context on the first call, before any dispatch; every later call reuses it. */
  readonly observer: () => DispatchObserver;
  readonly status: () => AccountingStatus;
}

/** A ticket context to stage for, or why there is none; final for the invocation once read. */
type Bound = AdvisoryBinding | "unattached" | "failed";

/**
 * The ticket context of the work tree around `cwd`: `unattached` when there is none, `failed`
 * when the file system or the OS refused to tell (nothing is staged).
 */
function workContext({ cwd, env: callerEnv, home }: InvocationContext): Bound {
  // Git variables of the caller (a hook's `GIT_DIR`) would bind another repository than the work
  // tree the command resolved; `workTreeTop` drops them for the same reason.
  const env = Object.fromEntries(
    Object.entries(callerEnv).filter(([key]) => !key.startsWith("GIT_")),
  );
  try {
    const top = workTreeTop(cwd, { env });
    return bindAdvisoryUsage({ cwd: top, env, ...(home && { home }) }) ?? "unattached";
  } catch (error) {
    if (error instanceof LocalError) return "unattached";
    // A folder gone between git's answer and its real path, a home the OS cannot name.
    if (error instanceof Error && "code" in error) return "failed";
    throw error;
  }
}

/** The work context, `unattached` when an explicit ticket is invalid or not the checked-out one. */
function bind(context: InvocationContext): Bound {
  const { ticket } = context;
  if (ticket !== undefined && !(Number.isSafeInteger(ticket) && ticket > 0)) return "unattached";
  const bound = workContext(context);
  if (typeof bound === "string" || ticket === undefined || bound.issue === ticket) return bound;
  return "unattached";
}

/**
 * The accounting of one invocation in `context`. Nothing is read before `observer()` runs, and
 * nothing is written before a dispatch settles. The context is read once: an unattached
 * invocation stays unattached, whatever is checked out later, and a bound one keeps its ticket. A
 * staging refusal or failure only sets `failed`: the decision client never awaits the observer
 * and never sees its outcome.
 */
export function accounting(context: InvocationContext): Accounting {
  let bound: Bound | undefined;
  let status: AccountingStatus = "idle";
  const observe: DispatchObserver = (usage) => {
    if (bound === undefined || typeof bound === "string") {
      status = bound ?? "unattached";
      return;
    }
    const before = status;
    // A throw of `stage` leaves this, and the observer's caller discards the throw.
    status = "failed";
    if (bound.stage(usage) === "staged" && before !== "failed") status = "staged";
  };
  return {
    observer() {
      bound ??= bind(context);
      return observe;
    },
    status: () => status,
  };
}
