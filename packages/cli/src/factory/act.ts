// Acting with the audit log around it: the `intended` line before, the outcome after
// (docs/architecture/factory.md, "The audit log").
import { existsSync } from "node:fs";
import { join } from "node:path";
import { AUTOMATIONS_PATH, AuditLogError, printable } from "@aletha/core";
import type { AuditEntry, ListedPull } from "@aletha/core";
import { GithubFailure, RateLimited } from "../github/index.ts";
import { MetricsFailure } from "../metrics/index.ts";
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

/**
 * Refuses rules nobody merged: a policy or automations file that differs from the checked-out commit's,
 * or that is no regular file there. A link's target is an ordinary file, which any change may rewrite.
 */
export function requireCommittedRules({ cwd, env }: Pick<FactoryContext, "cwd" | "env">): void {
  const files = [DEFAULT_POLICY_PATH, AUTOMATIONS_PATH];
  const listed = gitOut(["ls-tree", "HEAD", "--", ...files], cwd, env).split("\n");
  for (const file of files) {
    const entry = listed.find((line) => line.endsWith(`\t${file}`));
    const missing =
      entry === undefined && (file === DEFAULT_POLICY_PATH || existsSync(join(cwd, file)));
    if (!missing && (entry === undefined || entry.startsWith("100"))) continue;
    throw new FactoryFailure(
      `factory: ${file} is no regular file of the checked-out commit; only merged rules count`,
    );
  }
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

/**
 * Why a call to GitHub, git or the log failed, in one line of Aletha's own words; null for an error
 * that is none of these: a bug, which goes on up.
 */
export function failureWords(error: unknown): string | null {
  if (isRefusal(error)) return `GitHub refused it with ${String(error.status)}`;
  if (error instanceof GithubFailure) return "GitHub gave no usable answer";
  if (error instanceof RateLimited) return "GitHub's rate limit is reached";
  if (error instanceof AuditLogError) return "the audit log is invalid";
  if (error instanceof FactoryFailure || error instanceof MetricsFailure) {
    return printable(error.lines[0] ?? "it was refused");
  }
  return null;
}

/** `failureWords`, where any other error is thrown again. */
export function failed(error: unknown): string {
  const words = failureWords(error);
  if (words === null) throw error;
  return words;
}

/** Records what already happened; null, or why the log does not hold it. */
export async function tryRecord(
  actor: Actor,
  act: Act,
  outcome: AuditEntry["outcome"],
  reason: string,
): Promise<string | null> {
  try {
    await record(actor, act, outcome, reason);
    return null;
  } catch (error) {
    return failed(error);
  }
}

/** A pull request as a disarming needs it. */
export type Armed = Pick<ListedPull, "id" | "number" | "head">;

/** How the disarming of one pull request ended. */
export interface Disarmed {
  readonly number: number;
  /** Why it may still be armed; null when it is not. */
  readonly armed: string | null;
  /** Why the log does not hold it; null when it does. */
  readonly unrecorded: string | null;
}

/**
 * Switches off the auto-merge of every one of `pulls`, and only then writes the lines: neither a
 * refusal nor a log that cannot be written keeps another one armed.
 */
export async function disarmAll(
  actor: Actor,
  pulls: readonly Armed[],
  why: string,
): Promise<Disarmed[]> {
  const ends: { pull: Armed; armed: string | null }[] = [];
  for (const pull of pulls) {
    try {
      await disarm(actor.target, pull.id);
      ends.push({ pull, armed: null });
    } catch (error) {
      ends.push({ pull, armed: failed(error) });
    }
  }
  const all: Disarmed[] = [];
  for (const { pull, armed } of ends) {
    const { number, head } = pull;
    const act = { action: "disarm" as const, subject: `#${String(number)}`, head };
    const outcome = armed === null ? ("done" as const) : ("failed" as const);
    const unrecorded = await tryRecord(actor, act, outcome, armed ?? why);
    all.push({ number, armed, unrecorded });
  }
  return all;
}

/**
 * How an act ended. `unrecorded`: why the log lacks the outcome, null when it has it. `unknown`: GitHub
 * gave no usable answer, so it may have happened; the log keeps the `intended` line without an outcome.
 */
export type Acted<T> =
  | { readonly value: T; readonly unrecorded: string | null }
  | { readonly refused: string }
  | { readonly unknown: string };

/**
 * Runs `run` after its `intended` line is in the log and records how it ended. Throws only when that
 * line could not be written, and then nothing was done.
 */
export async function acting<T>(
  actor: Actor,
  act: Act,
  why: string,
  run: () => Promise<{ readonly value: T; readonly done: string }>,
): Promise<Acted<T>> {
  const intended = entryOf(actor, act, { outcome: "intended", reason: why });
  // Chosen on the log's lines, which are parsed for it: a log nobody can read takes no new act.
  await recordAudit(actor.target, intended, () => intended);
  let ended: Awaited<ReturnType<typeof run>>;
  try {
    ended = await run();
  } catch (error) {
    const words = failed(error);
    // A rate limit is an answer as well: the call did nothing.
    if (!isRefusal(error) && !(error instanceof RateLimited)) return { unknown: words };
    await tryRecord(actor, act, "failed", words);
    return { refused: error instanceof GithubFailure ? (error.lines[0] ?? words) : words };
  }
  return { value: ended.value, unrecorded: await tryRecord(actor, act, "done", ended.done) };
}
