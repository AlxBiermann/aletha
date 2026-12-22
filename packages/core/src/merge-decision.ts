import { automation } from "./automations.ts";
import type { Automations } from "./automations.ts";
import { GATE_GROUPS, gateGroupName } from "./gate-group.ts";
import type { RequiredChecks } from "./github-snapshot.ts";
import { neverAutomatic } from "./never-auto-merge.ts";
import { OUTSIDE_AGENT_PATHS, humanMergeFiles } from "./policy-paths.ts";
import { AUTO_MERGE_LEVEL, printable } from "./policy.ts";
import type { Policy } from "./policy.ts";
import type { PullCheck, PullState } from "./pull-state.ts";

// F-1, the merge decision (docs/architecture/factory.md, "The merge decision"): whether a pull
// request merges without a person. Pure and fail-closed: what was not read counts against it, and
// every reason is named, not the first.

/** What the factory knows of the maturity level on the day it acts. */
export interface FactoryLevel {
  /** The level in force; null when none is. */
  readonly level: number | null;
  /** Why that one is, in one line. */
  readonly why: string;
  /** The demotion rule holds: beats every override. */
  readonly demoted: boolean;
}

/** The level, or why it was not evaluated. */
export type JudgedLevel = FactoryLevel | { readonly unread: string };

export type MergeReasonCode =
  | "automation"
  | "auto-merge-off"
  | "switched-off"
  | "level"
  | "demoted"
  | "state"
  | "base"
  | "files-unread"
  | "outside-agent-paths"
  | "protected-path"
  | "never-automatic"
  | "checks-unread"
  | "check"
  | "changes-requested"
  | "open-thread"
  | "reviews-unread";

/** One reason; `text` is one printable line and may hold file and check names. */
export interface MergeReason {
  readonly code: MergeReasonCode;
  readonly text: string;
}

export interface MergeInput {
  /** The policy and the automations file of the default branch. */
  readonly policy: Policy;
  readonly automations: Automations | null;
  readonly level: JudgedLevel;
  readonly pull: PullState;
  /** The changed files, a renamed one under both names; null when GitHub did not list them all. */
  readonly files: readonly string[] | null;
  readonly defaultBranch: string;
  /** What the default branch requires, from the metrics snapshot; undefined when it has none. */
  readonly required: RequiredChecks | undefined;
  /** The open issue of the watch (K-4): switched off until a person closes it. Null: none. */
  readonly demotionIssue: number | "unread" | null;
  /** The day, `YYYY-MM-DD` in UTC. */
  readonly on: string;
}

export interface MergeDecision {
  readonly merge: boolean;
  /** Without `merge` every reason against it; with it the one line that says what allows it. */
  readonly reasons: readonly MergeReason[];
}

const reason = (code: MergeReasonCode, text: string): MergeReason => ({
  code,
  text: printable(text),
});

/** `autoMerge.override` when it holds on the day `on`: it counts as level 3 and does not expire. */
function mergeOverride({ autoMerge }: Policy, on: string) {
  const { override } = autoMerge;
  return override !== undefined && override.grantedAt <= on ? override : null;
}

/**
 * Whether the level lets anything merge by itself on the day `on`: the one answer the merge
 * decision and the watch (K-4) both act on. A demotion refuses whatever an override says.
 */
export function levelAllowsMerge(
  policy: Policy,
  level: JudgedLevel,
  on: string,
): { readonly allowed: true; readonly why: string } | (MergeReason & { readonly allowed: false }) {
  const no = (code: MergeReasonCode, text: string) => ({
    ...reason(code, text),
    allowed: false as const,
  });
  if ("unread" in level) return no("level", `the level was not evaluated: ${level.unread}`);
  if (level.demoted) return no("demoted", "the demotion rule holds");
  const override = mergeOverride(policy, on);
  if (override !== null) {
    const who = `autoMerge.override by ${override.grantedBy} on ${override.grantedAt}`;
    return { allowed: true, why: printable(who) };
  }
  if (level.level !== null && level.level >= AUTO_MERGE_LEVEL) {
    return { allowed: true, why: printable(`level ${String(level.level)}: ${level.why}`) };
  }
  const force = level.level === null ? "no level" : `level ${String(level.level)}`;
  const needs = `level ${String(AUTO_MERGE_LEVEL)} is not in force`;
  return no("level", `${needs}, ${force} is: ${level.why}`);
}

function switchedOff(issue: MergeInput["demotionIssue"]): MergeReason[] {
  if (issue === null) return [];
  return [
    issue === "unread"
      ? reason("switched-off", "whether the watch switched it off was not read")
      : reason("switched-off", `switched off until a person closes #${String(issue)}`),
  ];
}

function switchReasons({ policy, automations, demotionIssue }: MergeInput): MergeReason[] {
  const { state } = automation(automations, "merge");
  return [
    ...(state === "on" ? [] : [reason("automation", `the automation merge is ${state}`)]),
    ...(policy.autoMerge.enabled
      ? []
      : [reason("auto-merge-off", "autoMerge.enabled is false in the policy")]),
    ...switchedOff(demotionIssue),
  ];
}

/** Aletha's checks the base branch does not require of `pull`: GitHub would merge a later head without. */
export function unrequiredChecks(pull: PullState): string[] {
  const required = pull.checks.filter((check) => check.required && check.head === pull.head);
  return GATE_GROUPS.map(gateGroupName).filter(
    (name) => !required.some((check) => check.name === name),
  );
}

function pullReasons({ pull, defaultBranch }: MergeInput): MergeReason[] {
  const found: MergeReason[] = [];
  if (pull.state !== "OPEN") found.push(reason("state", `it is ${pull.state.toLowerCase()}`));
  if (pull.draft) found.push(reason("state", "it is a draft"));
  if (pull.crossRepository) found.push(reason("state", "its head is in another repository"));
  if (pull.base !== defaultBranch) {
    found.push(reason("base", `its base is not the default branch ${defaultBranch}`));
  }
  return found;
}

/** `<first> and <n> more`. */
function firstOf(files: readonly string[]): string {
  const [first = "", ...more] = files;
  return more.length === 0 ? first : `${first} and ${String(more.length)} more`;
}

function fileReasons({ policy, files }: MergeInput): MergeReason[] {
  if (files === null) {
    return [reason("files-unread", "GitHub did not list every changed file")];
  }
  const found: MergeReason[] = [];
  const named = humanMergeFiles(files, policy);
  const outside = named.filter(({ pattern }) => pattern === OUTSIDE_AGENT_PATHS);
  const guarded = named.filter(({ pattern }) => pattern !== OUTSIDE_AGENT_PATHS);
  if (policy.agentPaths === undefined) {
    found.push(reason("outside-agent-paths", "the policy has no agentPaths, so it allows nothing"));
  } else if (outside.length > 0) {
    const list = firstOf(outside.map(({ file }) => file));
    found.push(reason("outside-agent-paths", `outside agentPaths: ${list}`));
  }
  if (guarded.length > 0) {
    const list = firstOf(guarded.map(({ file }) => file));
    found.push(reason("protected-path", `protected by the policy: ${list}`));
  }
  return [...found, ...neverReasons(files)];
}

function neverReasons(files: readonly string[]): MergeReason[] {
  const hits = neverAutomatic(files);
  return [...new Set(hits.map(({ kind }) => kind))].map((kind) => {
    const list = firstOf(hits.filter((hit) => hit.kind === kind).map(({ file }) => file));
    return reason("never-automatic", `never automatic (${kind}): ${list}`);
  });
}

/** A check that must be green; `app`: the GitHub App that must report it, null for any. */
interface Needed {
  readonly name: string;
  readonly app: number | null;
}

/** What is wrong with `needed` at `head`; null when every report of it there is a success. */
function checkProblem(needed: Needed, checks: readonly PullCheck[], head: string): string | null {
  const reports = checks.filter(
    ({ name, app }) => name === needed.name && (needed.app === null || app === needed.app),
  );
  const here = reports.filter((check) => check.head === head);
  if (here.length === 0) return reports.length > 0 ? "judged another commit" : "is missing";
  if (here.some(({ state }) => state === "not green")) return "is not a success";
  return here.some(({ state }) => state === "running") ? "is still running" : null;
}

function neededChecks(required: RequiredChecks | undefined): Needed[] {
  const own = GATE_GROUPS.map((group) => ({ name: gateGroupName(group), app: null }));
  const ruled = (required?.checks ?? []).map(({ context, integrationId }) => ({
    name: context,
    app: integrationId,
  }));
  const all = [...own, ...ruled].map((check) => [JSON.stringify(check), check] as const);
  return [...new Map(all).values()];
}

function checkReasons({ pull, required, defaultBranch }: MergeInput): MergeReason[] {
  const found: MergeReason[] = [];
  if (required?.branch !== defaultBranch || required.unread.length > 0) {
    found.push(reason("checks-unread", "which checks the default branch requires was not read"));
  }
  if (pull.unread.includes("checks")) {
    found.push(reason("checks-unread", "GitHub did not list every check of the head"));
  }
  const names = new Set<string>();
  for (const needed of neededChecks(required)) {
    const problem = checkProblem(needed, pull.checks, pull.head);
    if (problem === null || names.has(needed.name)) continue;
    names.add(needed.name);
    found.push(reason("check", `the check ${needed.name} ${problem}`));
  }
  return found;
}

function reviewReasons({ pull }: MergeInput): MergeReason[] {
  const found: MergeReason[] = [];
  if (pull.changesRequested > 0) {
    found.push(reason("changes-requested", "a reviewer requests changes"));
  }
  if (pull.openThreads > 0) {
    found.push(reason("open-thread", `${String(pull.openThreads)} review thread(s) are open`));
  }
  if (pull.unread.some((list) => list !== "checks")) {
    found.push(reason("reviews-unread", "GitHub did not list every review"));
  }
  return found;
}

/**
 * Whether the pull request of `input` merges at its head without a person. It does only with no
 * reason against it: see the table in docs/architecture/factory.md, "The merge decision".
 */
export function mergeDecision(input: MergeInput): MergeDecision {
  const level = levelAllowsMerge(input.policy, input.level, input.on);
  const against = [
    ...switchReasons(input),
    ...(level.allowed ? [] : [{ code: level.code, text: level.text }]),
    ...pullReasons(input),
    ...fileReasons(input),
    ...checkReasons(input),
    ...reviewReasons(input),
  ];
  if (against.length > 0 || !level.allowed) return { merge: false, reasons: against };
  return { merge: true, reasons: [{ code: "level", text: level.why }] };
}
