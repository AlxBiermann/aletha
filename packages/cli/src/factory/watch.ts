// `aletha factory watch`: switches auto-merge off when the level no longer allows it and says why
// (K-4; docs/architecture/factory.md, "The watch"). It never switches anything on.
import {
  DEMOTION_LABEL,
  automation,
  changeRows,
  ciData,
  demotionNotice,
  isDemotionNotice,
  levelAllowsMerge,
  levelWindow,
  recoveryNotice,
} from "@aletha/core";
import type { DemotionCause, OpenPull } from "@aletha/core";
import { readFirstParentLog } from "../metrics/index.ts";
import { acting, actorOf, isRefusal, record } from "./act.ts";
import type { Actor } from "./act.ts";
import type { RemoteOptions } from "./audit.ts";
import { FactoryFailure, headCommit, readAutomations } from "./config.ts";
import type { FactoryContext } from "./config.ts";
import { comment, editIssue, findIssue, notify } from "./issue.ts";
import { readLevel } from "./judged-level.ts";
import type { LevelRead } from "./judged-level.ts";
import { disarm, logLine, openPulls } from "./remote.ts";

export interface WatchOptions extends RemoteOptions {
  readonly github: string;
  readonly dryRun?: true | undefined;
}

/** A level that was read. */
type Judged = Extract<LevelRead, { snapshot: object }>;

interface Watch {
  readonly actor: Actor;
  readonly read: Judged;
  /** The commit judged. */
  readonly commit: string;
  readonly dryRun: boolean;
}

/** What made the numbers what they are: the reverts from git, the flaky attempts from the snapshot. */
function causeOf({ actor, read, commit }: Watch, why: string): DemotionCause {
  const { context, target } = actor;
  const { evaluation, demotions, today } = read.now;
  const first = levelWindow(evaluation, today).start;
  const within = (day: string) => first <= day && day <= today.date;
  const rows = changeRows(readFirstParentLog(commit, context.cwd), () => null);
  const server = context.env.GITHUB_SERVER_URL ?? "https://github.com";
  return {
    why,
    demotions,
    reverted: rows.filter(
      ({ kind, revertedBy, mergedAt }) =>
        kind === "change" && revertedBy !== null && within(mergedAt.slice(0, 10)),
    ),
    flaky: ciData(read.snapshot).attempts.filter(({ flaky, day }) => flaky && within(day)),
    repoUrl: `${server}/${target.repo}`,
  };
}

/**
 * Disarms `pull`, then writes the line: a log that cannot be written must not keep a merge armed. A
 * pull request GitHub refuses to disarm (merged meanwhile, say) keeps no other one armed.
 */
async function disarmed({ actor, dryRun }: Watch, pull: OpenPull, why: string): Promise<boolean> {
  const { context, target } = actor;
  const subject = `#${String(pull.number)}`;
  if (dryRun) {
    context.log(`disarm ${subject}: dry run`);
    return true;
  }
  const act = { action: "disarm" as const, subject, head: pull.head };
  try {
    await disarm(target, pull.id);
  } catch (error) {
    if (!isRefusal(error)) throw error;
    context.error(logLine(`disarm ${subject}: ${error.lines[0] ?? "refused"}`));
    await record(actor, act, "failed", `GitHub refused it with ${String(error.status)}`);
    return false;
  }
  await record(actor, act, "done", why);
  context.log(`disarm ${subject}: ${logLine(why)}`);
  return true;
}

/** Disarms every armed pull request, then opens or updates the issue. */
async function switchOff(watch: Watch, reason: { code: string; text: string }): Promise<number> {
  const { actor, commit, dryRun } = watch;
  const { context, target } = actor;
  let failed = 0;
  for (const pull of (await openPulls(target)).filter(({ armed }) => armed)) {
    // The text can name who confirmed a level: the log gets Aletha's own words only.
    const why = reason.code === "demoted" ? "the demotion rule holds" : "level 3 is not in force";
    if (!(await disarmed(watch, pull, why))) failed += 1;
  }
  context.log(logLine(`auto-merge is off: ${reason.text}`));
  if (dryRun) {
    context.log(`issue ${DEMOTION_LABEL}: dry run`);
    return 0;
  }
  const notice = demotionNotice(causeOf(watch, reason.text));
  const label = DEMOTION_LABEL;
  const told = await notify(actor, { ...notice, label, isOwn: isDemotionNotice, commit });
  if ("refused" in told) throw new FactoryFailure(logLine(`factory watch: ${told.refused}`));
  context.log(`issue ${DEMOTION_LABEL}: #${String(told.value)}`);
  return failed === 0 ? 0 : 1;
}

/** Says once in the open issue that the cause is gone; closing it is a person's. */
async function recovered({ actor, commit, dryRun }: Watch, why: string): Promise<number> {
  const { context, target } = actor;
  const open = await findIssue(target, DEMOTION_LABEL, isDemotionNotice);
  const notice = open === null ? null : recoveryNotice(open.body, why);
  if (open === null || notice === null) return 0;
  const { number } = open;
  if (dryRun) {
    context.log(`issue ${DEMOTION_LABEL}: dry run, the cause is gone`);
    return 0;
  }
  const act = { action: "notify" as const, subject: `#${String(number)}`, head: commit };
  const told = await acting(actor, act, "says that the cause is gone", async () => {
    await comment(target, number, notice.comment);
    await editIssue(target, number, notice.body);
    return { value: number, done: `commented on #${String(number)}` };
  });
  if ("refused" in told) throw new FactoryFailure(logLine(`factory watch: ${told.refused}`));
  context.log(`issue ${DEMOTION_LABEL}: #${String(number)} has a comment, the cause is gone`);
  return 0;
}

/**
 * Judges today's level as `aletha factory merge` does (`levelAllowsMerge`). Exit 1 when it could not
 * be judged or something stayed armed, never because auto-merge had to go off.
 */
export async function runWatch(options: WatchOptions, context: FactoryContext): Promise<number> {
  const { policy, actor } = actorOf("watch", options, context);
  const { state } = automation(readAutomations(context.cwd), "watch");
  if (state !== "on") {
    context.log(`watch is ${state}: nothing was judged`);
    return 0;
  }
  const read = readLevel(options.github, actor.target.repo, context);
  if (read.snapshot === null) {
    const { unread } = read.level;
    throw new FactoryFailure(logLine(`factory watch: the level was not judged: ${unread}`));
  }
  const watch: Watch = {
    actor: { ...actor, level: read.level.level },
    read,
    commit: headCommit(context.cwd, context.env),
    dryRun: options.dryRun === true,
  };
  const on = context.now().toISOString().slice(0, 10);
  const verdict = levelAllowsMerge(policy, read.level, on);
  if (verdict.allowed) {
    context.log(logLine(`auto-merge may stay as it is: ${verdict.why}`));
    return recovered(watch, verdict.why);
  }
  if (!policy.autoMerge.enabled && verdict.code !== "demoted") {
    context.log("autoMerge.enabled is false: nothing to switch off");
    return 0;
  }
  return switchOff(watch, verdict);
}
