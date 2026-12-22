// Acting with the audit log around it: the `intended` line before, the outcome after
// (docs/architecture/factory.md, "The audit log").
import type { AuditEntry } from "@aletha/core";
import { GithubFailure } from "../github/index.ts";
import { auditTarget, recordAudit } from "./audit.ts";
import type { AuditTarget, RemoteOptions } from "./audit.ts";
import { readFactoryPolicy, runId } from "./config.ts";
import type { FactoryContext } from "./config.ts";

/** Who acts, where, and what every line of this run says. */
export interface Actor {
  readonly target: AuditTarget;
  readonly context: FactoryContext;
  readonly automation: "merge" | "watch" | "revert";
  /** The level in force; null when none is or none was evaluated. */
  readonly level: number | null;
  /** The sha256 of the policy judged with. */
  readonly policy: string;
}

export type Act = Pick<AuditEntry, "action" | "subject" | "head">;

/** The actor of `automation` with the policy of the checkout at `context.cwd`. */
export function actorOf(
  automation: Actor["automation"],
  options: RemoteOptions,
  context: FactoryContext,
) {
  const { policy, sha256 } = readFactoryPolicy(context.cwd);
  const target = auditTarget(options, policy, context);
  return { policy, actor: { target, context, automation, level: null, policy: sha256 } };
}

/** The log takes at most this many characters of a reason; an override's in the policy can be longer. */
const REASON_MAX = 300;

/** The line for `act` with its outcome. */
export function entryOf(
  { context, automation, level, policy }: Actor,
  act: Act,
  { outcome, reason: words }: Pick<AuditEntry, "outcome" | "reason">,
): AuditEntry {
  const at = context.now().toISOString();
  const run = runId(context.env);
  // Never half of a surrogate pair at the cut.
  const reason = words.slice(0, REASON_MAX).replace(/[\uD800-\uDBFF]$/, "");
  return { schema: 1, at, run, automation, ...act, level, policy, outcome, reason };
}

export function record(
  actor: Actor,
  act: Act,
  outcome: AuditEntry["outcome"],
  reason: string,
): Promise<AuditEntry> {
  return recordAudit(actor.target, entryOf(actor, act, { outcome, reason }));
}

/** GitHub's complete no: nothing was done. */
export const isRefusal = (error: unknown): error is GithubFailure =>
  error instanceof GithubFailure &&
  error.status !== null &&
  error.status >= 400 &&
  error.status < 500;

/** What `run` gave, or GitHub's refusal in its own words. */
export type Acted<T> = { readonly value: T } | { readonly refused: string };

/**
 * Runs `run` after its `intended` line is in the log and records how it ended. GitHub's refusal is
 * an answer and is returned. No usable answer is recorded as failed and thrown. A rate limit is
 * thrown as it is: the log could not be written either, and an `intended` line without an outcome
 * says that nobody knows.
 */
export async function acting<T>(
  actor: Actor,
  act: Act,
  why: string,
  run: () => Promise<{ readonly value: T; readonly done: string }>,
): Promise<Acted<T>> {
  await record(actor, act, "intended", why);
  let ended: Awaited<ReturnType<typeof run>>;
  try {
    ended = await run();
  } catch (error) {
    if (!(error instanceof GithubFailure)) throw error;
    const refused = isRefusal(error);
    const reason = refused
      ? `GitHub refused it with ${String(error.status)}`
      : "GitHub gave no usable answer";
    await record(actor, act, "failed", reason);
    if (!refused) throw error;
    return { refused: error.lines[0] ?? reason };
  }
  await record(actor, act, "done", ended.done);
  return { value: ended.value };
}
