// Acting with the audit log around it: the `intended` line before, the outcome after
// (docs/architecture/factory.md, "The audit log").
import { AUTOMATIONS_PATH } from "@aletha/core";
import type { AuditEntry } from "@aletha/core";
import { GithubFailure } from "../github/index.ts";
import { DEFAULT_POLICY_PATH } from "../policy/index.ts";
import { auditTarget, recordAudit } from "./audit.ts";
import type { AuditTarget, RemoteOptions } from "./audit.ts";
import { FactoryFailure, gitOut, readFactoryPolicy, runId } from "./config.ts";
import type { FactoryContext } from "./config.ts";
import { disarm } from "./remote.ts";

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

/** Refuses rules nobody merged: a policy or automations file that is not the checked-out commit's. */
function requireCommittedRules({ cwd, env }: FactoryContext): void {
  const files = [DEFAULT_POLICY_PATH, AUTOMATIONS_PATH];
  const status = ["status", "--porcelain", "--untracked-files=all", "--ignored", "--", ...files];
  if (gitOut(status, cwd, env) === "") return;
  throw new FactoryFailure(
    `factory: ${files.join(" or ")} differs from the checked-out commit; only merged rules count`,
  );
}

/** The actor of `automation` with the policy of the commit checked out at `context.cwd`. */
export function actorOf(
  automation: Actor["automation"],
  options: RemoteOptions,
  context: FactoryContext,
) {
  requireCommittedRules(context);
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

/** What the log says about an error of GitHub's, never its words. */
const failureReason = (error: GithubFailure): string =>
  isRefusal(error)
    ? `GitHub refused it with ${String(error.status)}`
    : "GitHub gave no usable answer";

/**
 * Switches off the auto-merge of one pull request, then records it: a log that cannot be written must
 * not keep a merge armed that nobody allows any more. Returns null, or why it may still be armed: one
 * that GitHub does not disarm (merged meanwhile, say) keeps no other one armed.
 */
export async function disarmed(
  actor: Actor,
  pull: { readonly id: string; readonly number: number; readonly head: string },
  why: string,
): Promise<string | null> {
  const act = { action: "disarm" as const, subject: `#${String(pull.number)}`, head: pull.head };
  try {
    await disarm(actor.target, pull.id);
  } catch (error) {
    if (!(error instanceof GithubFailure)) throw error;
    await record(actor, act, "failed", failureReason(error));
    return error.lines[0] ?? failureReason(error);
  }
  await record(actor, act, "done", why);
  return null;
}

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
    const reason = failureReason(error);
    await record(actor, act, "failed", reason);
    if (!isRefusal(error)) throw error;
    return { refused: error.lines[0] ?? reason };
  }
  await record(actor, act, "done", ended.done);
  return { value: ended.value };
}
