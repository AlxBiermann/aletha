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
import type { DemotionCause } from "@aletha/core";
import { readFirstParentLog } from "../metrics/index.ts";
import { actorOf, disarmAll, failed, tryRecord } from "./act.ts";
import type { Actor, Disarmed } from "./act.ts";
import type { RemoteOptions } from "./audit.ts";
import { FactoryFailure, headCommit, readAutomations } from "./config.ts";
import type { FactoryContext } from "./config.ts";
import { comment, editIssue, findIssue, notify } from "./issue.ts";
import { readLevel } from "./judged-level.ts";
import type { LevelRead } from "./judged-level.ts";
import { logLine, onDefaultBranch, openPulls } from "./remote.ts";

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
function causeOf({ actor, read, commit }: Watch, why: string): Omit<DemotionCause, "stillArmed"> {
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

/** Disarms every armed pull request, prints how each ended, and returns that. */
async function disarmArmed({ actor, dryRun }: Watch, why: string): Promise<Disarmed[]> {
  const { context, target } = actor;
  const armed = (await openPulls(target)).filter((pull) => pull.armed);
  if (dryRun) {
    for (const { number } of armed) context.log(`disarm #${String(number)}: dry run`);
    return [];
  }
  const ends = await disarmAll(actor, armed, why);
  for (const { number, armed: still, unrecorded } of ends) {
    const subject = `disarm #${String(number)}`;
    if (still === null) context.log(`${subject}: ${why}`);
    else context.error(logLine(`${subject}: it may still be armed: ${still}`));
    if (unrecorded !== null) context.error(logLine(`${subject}: not recorded: ${unrecorded}`));
  }
  return ends;
}

/** The pull requests to disarm, or none known: the issue is opened all the same. */
async function disarmKnown(watch: Watch, why: string): Promise<Disarmed[] | null> {
  try {
    return await disarmArmed(watch, why);
  } catch (error) {
    watch.actor.context.error(logLine(`factory watch: nothing was disarmed: ${failed(error)}`));
    return null;
  }
}

/** Opens or updates the issue; false when the log lacks that. */
async function tell(watch: Watch, why: string, stillArmed: DemotionCause["stillArmed"]) {
  const { actor, commit } = watch;
  const notice = demotionNotice({ ...causeOf(watch, why), stillArmed });
  const label = DEMOTION_LABEL;
  const told = await notify(actor, { ...notice, label, isOwn: isDemotionNotice, commit });
  actor.context.log(`issue ${label}: #${String(told.number)}`);
  if (told.unrecorded === null) return true;
  actor.context.error(logLine(`factory watch: ${told.unrecorded}`));
  return false;
}

/** Disarms every armed pull request, then opens or updates the issue, whatever failed before it. */
async function switchOff(watch: Watch, reason: { code: string; text: string }): Promise<number> {
  const { context } = watch.actor;
  // The text can name who confirmed a level: the log gets Aletha's own words only.
  const why = reason.code === "demoted" ? "the demotion rule holds" : "level 3 is not in force";
  const ends = await disarmKnown(watch, why);
  context.log(logLine(`auto-merge is off: ${reason.text}`));
  if (watch.dryRun) {
    context.log(`issue ${DEMOTION_LABEL}: dry run`);
    return ends === null ? 1 : 0;
  }
  const still = ends?.filter(({ armed }) => armed !== null).map(({ number }) => number) ?? null;
  const recorded = await tell(watch, reason.text, still);
  const settled = ends?.every(({ armed, unrecorded }) => armed === null && unrecorded === null);
  return recorded && settled === true ? 0 : 1;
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
  await editIssue(target, number, notice.body);
  await comment(target, number, notice.comment);
  context.log(`issue ${DEMOTION_LABEL}: #${String(number)} says that the cause is gone`);
  const act = { action: "notify" as const, subject: `#${String(number)}`, head: commit };
  const unrecorded = await tryRecord(actor, act, "done", "says that the cause is gone");
  if (unrecorded === null) return 0;
  context.error(logLine(`factory watch: ${unrecorded}`));
  return 1;
}

/**
 * Whether the checkout is a commit of the default branch: false when GitHub did not say. Then the watch
 * still switches off, which only stops something, and does nothing else. Refuses a foreign one.
 */
async function standsOnDefault({ target, context }: Actor, commit: string): Promise<boolean> {
  let on: boolean;
  try {
    on = await onDefaultBranch(target, commit);
  } catch (error) {
    context.error(logLine(`factory watch: the default branch was not read: ${failed(error)}`));
    return false;
  }
  if (on) return true;
  throw new FactoryFailure("factory watch: the checkout is not on the default branch");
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
  const commit = headCommit(context.cwd, context.env);
  const known = await standsOnDefault(actor, commit);
  const read = readLevel(options.github, actor.target.repo, context);
  if (read.snapshot === null) {
    const { unread } = read.level;
    throw new FactoryFailure(logLine(`factory watch: the level was not judged: ${unread}`));
  }
  const watch: Watch = {
    actor: { ...actor, level: read.level.level },
    read,
    commit,
    dryRun: options.dryRun === true,
  };
  const on = context.now().toISOString().slice(0, 10);
  const verdict = levelAllowsMerge(policy, read.level, on);
  if (verdict.allowed) {
    context.log(logLine(`auto-merge may stay as it is: ${verdict.why}`));
    return known ? recovered(watch, verdict.why) : 1;
  }
  if (!policy.autoMerge.enabled && verdict.code !== "demoted") {
    context.log("autoMerge.enabled is false: nothing to switch off");
    return known ? 0 : 1;
  }
  const code = await switchOff(watch, verdict);
  return known ? code : 1;
}
