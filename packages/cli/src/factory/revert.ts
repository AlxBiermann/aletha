// `aletha factory revert`: reverts the one change that turned the main line red, through an ordinary
// pull request, and hands it back to its author (F-2; docs/architecture/factory.md, "The revert
// command"). Everything doubtful goes to a person in one issue.
import { resolve } from "node:path";
import {
  LOOK_BACK,
  MAIN_RED_LABEL,
  REVERT_MINUTES,
  SmokeResultError,
  automation,
  handBackComment,
  isMainRedNotice,
  mainLineStatus,
  mainRedNotice,
  parseDefaultBranch,
  parseMainLineState,
  parseNumber,
  parseSmokeResult,
  revertBranch,
  revertDecision,
  revertPullBody,
  revertTitle,
  revertsLine,
  smokeVerdict,
} from "@aletha/core";
import type {
  AuditEntry,
  MainChange,
  Policy,
  PullState,
  RedResult,
  RevertDecision,
  SmokeVerdict,
} from "@aletha/core";
import { TransientFailure } from "../github/index.ts";
import { acting, actorOf, entryOf, isRefusal, record } from "./act.ts";
import type { Actor } from "./act.ts";
import { recordAudit } from "./audit.ts";
import type { AuditTarget, RemoteOptions } from "./audit.ts";
import { FactoryFailure, readAutomations, readResultFile, runId } from "./config.ts";
import type { FactoryContext } from "./config.ts";
import { commentOnce, notify } from "./issue.ts";
import { READY, logLine, mergePull, readPull } from "./remote.ts";
import { commitRevert, landedChanges, pushRevert, withBench } from "./revert-git.ts";
import type { Bench, Landed } from "./revert-git.ts";

export interface RevertOptions extends RemoteOptions {
  readonly commit: string;
  readonly results: string;
  readonly dryRun?: true | undefined;
  readonly workflowToken?: true | undefined;
}

/** Between two looks at the revert's checks. */
const CHECK_WAIT_MS = 10_000;

/** What was measured on the commit. */
interface Measured {
  readonly verdict: SmokeVerdict;
  readonly failed: readonly string[];
  readonly redSince: Date | null;
}

interface Run {
  readonly actor: Actor;
  readonly policy: Policy;
  readonly options: RevertOptions;
  readonly measured: Measured;
  readonly red: RedResult;
  /** The default branch. */
  readonly branch: string;
  readonly bench: Bench;
}

/** Why the result is not this run's: another commit's, another run's or from another time. */
function foreign(
  result: ReturnType<typeof parseSmokeResult>,
  commit: string,
  { env, now }: FactoryContext,
): string | null {
  if (result.commit !== commit) return `it measured ${result.commit}, not ${commit}`;
  // A re-run of the job that acts keeps the run's id and has a later attempt.
  const [id] = runId(env).split(".");
  if (result.run.split(".")[0] !== id) return `it is of the run ${result.run}`;
  const since = result.redSince === null ? 0 : Date.parse(result.redSince);
  return since > now().getTime() ? "its red result lies in the future" : null;
}

/**
 * The result file of the job that ran the merged code. No file is "not measured"; one that is there
 * and invalid or foreign is a refusal: nothing is asked of GitHub on its word.
 */
function readMeasured({ results, commit }: RevertOptions, context: FactoryContext): Measured {
  const read = readResultFile(resolve(context.cwd, results));
  if ("problem" in read) {
    if (read.problem !== "no result file") {
      throw new FactoryFailure(`factory revert: ${read.problem}`);
    }
    return { verdict: "unmeasured", failed: [], redSince: null };
  }
  let result: ReturnType<typeof parseSmokeResult>;
  try {
    result = parseSmokeResult(read.json);
  } catch (error) {
    if (!(error instanceof SmokeResultError)) throw error;
    const lines = error.issues.slice(0, 20).map((issue) => `  ${logLine(issue)}`);
    throw new FactoryFailure("factory revert: the result file is invalid:", ...lines);
  }
  const problem = foreign(result, commit, context);
  if (problem !== null) {
    throw new FactoryFailure(`factory revert: the result file is not this run's: ${problem}`);
  }
  const redSince = result.redSince === null ? null : new Date(result.redSince);
  return { ...smokeVerdict(result), redSince };
}

/** The log of this run on GitHub; null outside of Actions. */
function logUrl(repo: string, { env }: FactoryContext): string | null {
  const id = env.GITHUB_RUN_ID;
  if (id === undefined || !/^[1-9][0-9]*$/.test(id)) return null;
  return `${env.GITHUB_SERVER_URL ?? "https://github.com"}/${repo}/actions/runs/${id}`;
}

const stateOf = async ({ api, path }: AuditTarget, commit: string) =>
  (await api.get(api.url(`${path}/commits/${commit}/status`), parseMainLineState)).value;

/** `landed` with the recorded results: from the measured commit back to a green one, and after it. */
async function withStates(run: Run, landed: readonly Landed[]): Promise<MainChange[]> {
  const { actor, options, measured } = run;
  const at = landed.findIndex(({ commit }) => commit === options.commit);
  const states = new Map<string, MainChange["state"]>();
  if (measured.verdict === "red" && at >= 0) {
    states.set(options.commit, "red");
    for (const { commit } of landed.slice(at + 1).slice(-LOOK_BACK)) {
      states.set(commit, await stateOf(actor.target, commit));
    }
    for (const { commit } of landed.slice(Math.max(0, at - LOOK_BACK), at).reverse()) {
      const state = await stateOf(actor.target, commit);
      states.set(commit, state);
      if (state === "green") break;
    }
  }
  return landed.map((change) => ({ ...change, state: states.get(change.commit) ?? "unknown" }));
}

type HandOver = Pick<Parameters<typeof mainRedNotice>[0], "reasons" | "candidates" | "pull">;

/** Tells a person in the one issue; always exit 1. */
async function handOver(run: Run, how: HandOver): Promise<number> {
  const { actor, options, red } = run;
  const { context } = actor;
  for (const reason of how.reasons) context.error(logLine(`a person decides: ${reason}`));
  if (options.dryRun === true) return 1;
  const notice = { ...mainRedNotice({ red, ...how }), label: MAIN_RED_LABEL };
  const told = await notify(actor, { ...notice, isOwn: isMainRedNotice, commit: options.commit });
  if ("refused" in told) throw new FactoryFailure(logLine(`factory revert: ${told.refused}`));
  context.error(`issue ${MAIN_RED_LABEL}: #${String(told.value)}`);
  return 1;
}

/** Takes the change up in the log, once ever: a second run finds the line and stops. */
async function claim({ actor }: Run, change: MainChange): Promise<void> {
  const act = { action: "revert" as const, subject: change.commit, head: change.commit };
  const reason = "first red change after a green one, failed twice";
  const intended = entryOf(actor, act, { outcome: "intended", reason });
  await recordAudit(actor.target, intended, (log: readonly AuditEntry[]) => {
    const taken = log.findIndex(
      ({ action, subject }) => action === "revert" && subject === change.commit,
    );
    if (taken < 0) return intended;
    throw new FactoryFailure(
      `factory revert: ${change.commit} was taken up before, on ${log[taken]?.at ?? ""}; nothing is reverted twice`,
      `a person looks at the pull request from ${revertBranch(change.commit)} and merges or closes it`,
    );
  });
}

/** Closes the claim as failed and hands over. */
async function stopped(run: Run, change: MainChange, reason: string, pull: number | null) {
  const act = { action: "revert" as const, subject: change.commit, head: change.commit };
  await record(run.actor, act, "failed", reason);
  return handOver(run, { reasons: [reason], candidates: [change], pull });
}

/** Minutes since the first red result, one decimal. */
function minutesSince({ measured, actor }: Run): number {
  const since = measured.redSince ?? actor.context.now();
  return Math.round((actor.context.now().getTime() - since.getTime()) / 6000) / 10;
}

/** What no waiting changes, null for nothing. */
function objection(pull: PullState, head: string): string | null {
  if (pull.state !== "OPEN") return `the revert is ${pull.state.toLowerCase()} already`;
  if (pull.head !== head) return "someone pushed to the revert's branch";
  return pull.changesRequested + pull.openThreads > 0 ? "a reviewer objects to the revert" : null;
}

/** What still stands against merging the revert `number` at `head`: null: nothing; `wait`: not yet. */
async function standing(run: Run, number: number, head: string) {
  const { pull } = await readPull(run.actor.target, number);
  const stop = objection(pull, head);
  if (stop !== null) return { stop };
  const required = pull.checks.filter((check) => check.required && check.head === head);
  if (required.some(({ state }) => state === "not green")) {
    return { stop: "a required check of the revert is red" };
  }
  if (!READY.has(pull.mergeState) || pull.unread.length > 0) {
    return { wait: "the revert's required checks or rules were not met" };
  }
  if (required.length === 0) return { wait: "no required check judged the revert" };
  const running = required.some(({ state }) => state === "running");
  return running ? { wait: "a required check of the revert did not end" } : null;
}

/** `standing`, where GitHub giving no answer is one more thing to wait for. */
async function standingNow(run: Run, number: number, head: string) {
  try {
    return await standing(run, number, head);
  } catch (error) {
    if (!(error instanceof TransientFailure)) throw error;
    return { wait: "GitHub did not say how the revert stands" };
  }
}

/** Waits until the revert may merge; why it may not within the ten minutes. */
async function waitForChecks(run: Run, number: number, head: string): Promise<string | null> {
  for (;;) {
    const against = await standingNow(run, number, head);
    if (against === null) return null;
    if ("stop" in against) return against.stop;
    if (minutesSince(run) >= REVERT_MINUTES) {
      return `${against.wait} within ${String(REVERT_MINUTES)} minutes`;
    }
    await run.actor.context.wait(CHECK_WAIT_MS);
  }
}

/** Opens the pull request of the pushed branch; its number, or why GitHub refused it. */
async function openPull(run: Run, change: MainChange, title: string, head: string) {
  const { actor, options, red, branch } = run;
  const { api, path } = actor.target;
  const act = { action: "open-pr" as const, subject: change.commit, head };
  return acting(actor, act, "opens the revert", async () => {
    const body = revertPullBody(change, red, options.workflowToken === true);
    const pull = { title, body, head: revertBranch(change.commit), base: branch };
    const number = await api.post(api.url(`${path}/pulls`), pull, parseNumber);
    return { value: number, done: `opened #${String(number)}` };
  });
}

/** Tells the author on the change's own pull request, once. */
async function handBack(run: Run, change: MainChange, pull: number): Promise<void> {
  const { actor, red } = run;
  if (change.pr === null) return;
  const { pull: original } = await readPull(actor.target, change.pr);
  const { author, issues } = original;
  const text = handBackComment(change, red, { pull, author, issues });
  await commentOnce(actor.target, change.pr, text);
  actor.context.log(`#${String(change.pr)} went back to its author`);
}

/** Merges the revert at the head whose checks were read; GitHub's no goes to a person. */
async function mergeRevert(run: Run, change: MainChange, pull: Pull): Promise<number> {
  const { actor, policy } = run;
  const { number, head, title } = pull;
  const how = {
    method: policy.autoMerge.method,
    title: `${title} (#${String(number)})`,
    message: revertsLine(change.commit),
  };
  try {
    await mergePull(actor.target, { number, head }, how);
  } catch (error) {
    if (!isRefusal(error)) throw error;
    const reason = `GitHub refused to merge the revert with ${String(error.status)}`;
    return stopped(run, change, reason, number);
  }
  const act = { action: "revert" as const, subject: change.commit, head };
  const took = `${minutesSince(run).toFixed(1)} minutes after the first red result`;
  await record(actor, act, "done", `reverted by #${String(number)}, ${took}`);
  actor.context.log(`reverted ${change.commit} by #${String(number)}, ${took}`);
  await handBack(run, change, number);
  return 0;
}

/** The revert's pull request. */
interface Pull {
  readonly number: number;
  readonly head: string;
  readonly title: string;
}

async function revertChange(run: Run, change: MainChange, subject: string): Promise<number> {
  const { actor, bench, options } = run;
  const title = revertTitle(subject);
  if (options.dryRun === true) {
    actor.context.log(`dry run: would revert ${change.commit} (#${String(change.pr)})`);
    return 0;
  }
  await claim(run, change);
  const head = commitRevert(bench, change.commit, title);
  if (head === null) return stopped(run, change, "the revert does not apply cleanly", null);
  const unpushed = pushRevert(bench, change.commit);
  if (unpushed !== null) return stopped(run, change, unpushed, null);
  const opened = await openPull(run, change, title, head);
  if ("refused" in opened) {
    actor.context.error(logLine(opened.refused));
    return stopped(run, change, "GitHub refused to open the revert's pull request", null);
  }
  const number = opened.value;
  if (options.workflowToken === true) {
    const reason = "the revert was opened with GITHUB_TOKEN: a person approves its workflows";
    return stopped(run, change, reason, number);
  }
  const against = await waitForChecks(run, number, head);
  if (against !== null) return stopped(run, change, against, number);
  return mergeRevert(run, change, { number, head, title });
}

/** Records the measured result on the commit: the next run looks for the last green one. */
async function recordState({ actor, options, measured, red }: Run): Promise<void> {
  if (options.dryRun === true) return;
  const { api, path } = actor.target;
  const url = red.logUrl === null ? {} : { target_url: red.logUrl };
  const body = { ...mainLineStatus(measured.verdict), ...url };
  await api.post(api.url(`${path}/statuses/${options.commit}`), body, () => true);
}

async function decide(run: Run): Promise<number> {
  const { actor, policy, options, measured, bench } = run;
  const { context } = actor;
  await recordState(run);
  const landed = landedChanges(bench);
  const decision: RevertDecision = revertDecision({
    commit: options.commit,
    verdict: measured.verdict,
    changes: await withStates(run, landed),
    policy,
    now: context.now(),
  });
  if (decision.action === "none") {
    context.log(`nothing to revert: ${decision.why}`);
    return 0;
  }
  if (decision.action === "human") return handOver(run, { ...decision, pull: null });
  const { change } = decision;
  const subject = landed.find(({ commit }) => commit === change.commit)?.subject ?? change.commit;
  return revertChange(run, change, subject);
}

/** Exit 0: the main line is green, or is again by the revert; 1: a person has to look. */
export async function runRevert(options: RevertOptions, context: FactoryContext): Promise<number> {
  const measured = readMeasured(options, context);
  const { policy, actor } = actorOf("revert", options, context);
  const { state } = automation(readAutomations(context.cwd), "revert");
  if (state !== "on") {
    context.log(`revert is ${state}: nothing was done`);
    return 0;
  }
  const { api, path, repo } = actor.target;
  const { value: branch } = await api.get(api.url(path), parseDefaultBranch);
  const { commit } = options;
  const red = { commit, failed: measured.failed, logUrl: logUrl(repo, context) };
  // `auditTarget` refused already when there is none.
  const token = context.env.GITHUB_TOKEN ?? context.env.GH_TOKEN ?? "";
  return withBench(context, { repo, branch, token }, (bench) =>
    decide({ actor, policy, options, measured, red, branch, bench }),
  );
}
