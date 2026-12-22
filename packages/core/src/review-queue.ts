import type { HeadJudgement } from "./cockpit-head.ts";
import type { OpenCheck, OpenPull, OpenSnapshot } from "./cockpit-snapshot.ts";
import { pullUrl } from "./cockpit-snapshot.ts";
import { DEFAULT_BASE } from "./gate-config.ts";
import { GATE_GROUPS, gateGroupName } from "./gate-group.ts";
import { OUTSIDE_AGENT_PATHS, humanMergeFiles, protectedFiles } from "./policy-paths.ts";
import type { ProtectedFile } from "./policy-paths.ts";
import { overrideLevel } from "./policy.ts";
import type { Policy } from "./policy.ts";

// The review queue (K-3): which open pull requests wait for a person, why, and whether one can be
// judged on its evidence alone. Pure, over the snapshot of `cockpit fetch` and what the clone says
// about each head. It decides nothing: GitHub's rules or the merge decision do. The rules are in
// docs/architecture/cockpit-pages.md, "Review queue".

/** The maturity level that unlocks auto-merge (K-1). */
const AUTO_MERGE_LEVEL = 3;

/** Why a person has to look; `text` is one line that may quote a path of the pull request. */
export interface WaitReason {
  readonly kind:
    | "protected-path"
    | "outside-agent-paths"
    | "level"
    | "stranger-ticket"
    | "change-answered"
    | "change-requested";
  readonly text: string;
}

/**
 * `current`: every proof passed on this head's change. `unchecked`: this clone does not hold the
 * head, so nobody compared the two.
 */
export type EvidenceState =
  "none" | "invalid" | "failed" | "incomplete" | "stale" | "unchecked" | "current";

/** What the evidence of a pull request shows. */
export interface QueueEvidence {
  readonly state: EvidenceState;
  /** Frozen criteria, or the proof runs when none are frozen or the clone lacks the head. */
  readonly criteria: number;
  /** Proof runs that passed; on this head's change, once the clone could compare them. */
  readonly passed: number;
  /** Screenshots and videos. */
  readonly media: number;
}

/** One pull request that waits. */
export interface QueueItem {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly headSha: string;
  readonly author: OpenPull["author"];
  /** Whole days since it was opened, on the day of the queue. */
  readonly ageDays: number;
  /** `author`: a change is requested at this head, a check is red or the evidence is broken. */
  readonly waitsFor: "reviewer" | "author";
  /** Why it holds up the main line; null when it does not. */
  readonly blocks: string | null;
  readonly reasons: readonly WaitReason[];
  readonly evidence: QueueEvidence;
  readonly redChecks: readonly string[];
  readonly unresolvedThreads: number;
  /** What is missing for a judgement on the evidence alone; none: it can be judged so. */
  readonly missing: readonly string[];
}

export interface ReviewQueueInput {
  readonly open: OpenSnapshot;
  readonly policy: Policy;
  /** The day, `YYYY-MM-DD` in UTC: ages, and which confirmation and override of the level count. */
  readonly on: string;
  /** What the clone says about the heads it holds, by pull request number. */
  readonly heads?: ReadonlyMap<number, HeadJudgement>;
}

/** Whether a pull request can be judged on its evidence alone: the one rule for all of the cockpit. */
export function onEvidenceAlone(item: Pick<QueueItem, "missing">): boolean {
  return item.missing.length === 0;
}

/**
 * The `files` nobody judges on evidence alone and nothing ever merges by itself. Today these are
 * the policy's protected paths; `NEVER_AUTO_MERGE` (#1216) plugs in here.
 */
export function neverAutomaticFiles(
  files: readonly string[],
  policy: Pick<Policy, "protectedPaths">,
): ProtectedFile[] {
  return protectedFiles(files, policy.protectedPaths);
}

/** `a`, `a, b` or `a, b and 3 more`. */
function few(names: readonly string[]): string {
  const more = names.length - 2;
  return more > 1 ? `${names.slice(0, 2).join(", ")} and ${String(more)} more` : names.join(", ");
}

/** The highest level confirmed or put in force by an override on the day `on`; null: none. */
function policyLevel({ level, overrides = [] }: Policy, on: string): number | null {
  const confirmed = level !== undefined && level.confirmedAt <= on ? [level.confirmed] : [];
  const raised = overrides
    .filter(({ grantedAt, until }) => grantedAt <= on && on <= until)
    .flatMap(({ rule }) => overrideLevel(rule) ?? []);
  const levels = [...confirmed, ...raised];
  return levels.length === 0 ? null : Math.max(...levels);
}

/** Why nothing merges by itself in this repository; none when green pull requests do. */
function levelReasons(policy: Policy, on: string): WaitReason[] {
  // The policy admits `enabled` only with a named override, which counts in place of the level.
  if (policy.autoMerge.enabled) return [];
  const level = policyLevel(policy, on);
  const known =
    level === null ? "no level is confirmed" : `level ${String(level)} is in the policy`;
  const text =
    level !== null && level >= AUTO_MERGE_LEVEL
      ? "auto-merge is switched off in the policy"
      : `${known}; only level ${String(AUTO_MERGE_LEVEL)} merges by itself`;
  return [{ kind: "level", text }];
}

/** Every path the pull request touches, as far as the snapshot and the clone know. */
function pathsOf(pull: OpenPull, head: HeadJudgement | undefined): string[] {
  return [...new Set([...pull.files, ...(head?.paths ?? [])])];
}

function pathReasons(pull: OpenPull, head: HeadJudgement | undefined, policy: Policy) {
  const hits = humanMergeFiles(pathsOf(pull, head), policy);
  const outside = hits.filter(({ pattern }) => pattern === OUTSIDE_AGENT_PATHS);
  const guarded = hits.filter(({ pattern }) => pattern !== OUTSIDE_AGENT_PATHS);
  const names = (files: readonly ProtectedFile[]) => few(files.map(({ file }) => file));
  const reasons: WaitReason[] = [];
  if (guarded.length > 0) {
    reasons.push({ kind: "protected-path", text: `protected: ${names(guarded)}` });
  } else if (head === undefined && pull.renamed.length > 0) {
    const text = `renamed, from a path this clone does not know: ${few(pull.renamed)}`;
    reasons.push({ kind: "protected-path", text });
  }
  if (outside.length > 0) {
    reasons.push({ kind: "outside-agent-paths", text: `outside agentPaths: ${names(outside)}` });
  }
  return reasons;
}

/** The reasons an approval of this head settles. */
function openReasons(
  pull: OpenPull,
  head: HeadJudgement | undefined,
  { policy, on }: Pick<ReviewQueueInput, "policy" | "on">,
): WaitReason[] {
  const author = pull.ticket?.author;
  const stranger = author === "stranger" || author === "unknown";
  const ticket = String(pull.ticket?.number ?? "");
  const text = `ticket #${ticket} was written by ${author === "stranger" ? "someone without write access" : "an unknown account"}`;
  return [
    ...pathReasons(pull, head, policy),
    ...levelReasons(policy, on),
    ...(stranger ? [{ kind: "stranger-ticket" as const, text }] : []),
  ];
}

/** A change a person asked for: still open at this head, or answered by a newer one. */
function requestReasons({ reviews, headSha }: OpenPull): WaitReason[] {
  const requests = reviews.filter(({ state }) => state === "CHANGES_REQUESTED");
  if (requests.some(({ commit }) => commit === headSha)) {
    return [{ kind: "change-requested", text: "a change is requested at this head" }];
  }
  return requests.length === 0
    ? []
    : [{ kind: "change-answered", text: "a requested change was answered by a new head" }];
}

/** The reasons that still hold: an approval counts for the head it was given for, no other. */
function reasonsOf(pull: OpenPull, head: HeadJudgement | undefined, input: ReviewQueueInput) {
  const approved = pull.reviews.some(
    ({ state, commit }) => state === "APPROVED" && commit === pull.headSha,
  );
  return [...(approved ? [] : openReasons(pull, head, input)), ...requestReasons(pull)];
}

/** The order in which a problem of the head names the state of the evidence. */
const BROKEN = ["invalid", "failed", "incomplete", "stale"] as const;

function evidenceOf(pull: OpenPull, head: HeadJudgement | undefined): QueueEvidence {
  const { evidence } = pull;
  const none = { criteria: 0, passed: 0, media: 0 };
  if (evidence.state !== "valid") return { state: evidence.state, ...none };
  const { proofs } = evidence;
  const media = proofs.reduce((sum, proof) => sum + proof.media, 0);
  const green = proofs.filter(({ exitCode, expectExit }) => exitCode === expectExit).length;
  if (head === undefined) {
    // The clone cannot compare, yet a red exit code or a run without a key is broken for sure.
    const old = proofs.some(({ changeHash }) => changeHash === null);
    const state = green < proofs.length ? "failed" : old ? "stale" : "unchecked";
    return { state, criteria: proofs.length, passed: green, media };
  }
  const broken = BROKEN.find((kind) => head.problems.some((problem) => problem.kind === kind));
  // Fail closed: the clone holds fewer proofs than GitHub showed, and nothing says why.
  const whole = head.proofs.length === proofs.length;
  return {
    state: broken ?? (whole ? "current" : "invalid"),
    criteria: Math.max(head.criteria.length, proofs.length),
    passed: head.proofs.filter(({ failure, stale }) => failure === null && !stale).length,
    media,
  };
}

/** What `state` lacks in words when the clone could not say it proof by proof. */
const EVIDENCE_GAPS: Readonly<Partial<Record<EvidenceState, string>>> = {
  none: "there is no evidence at this head",
  failed: "a proof failed",
  stale: "a proof does not say which change it ran on",
};

/** The command that brings the head and a current base into this clone. */
export function fetchHeadsCommand(numbers: readonly number[], policy: Pick<Policy, "base">) {
  const [, remote = "origin", branch] =
    /^refs\/remotes\/([^/]+)\/(.+)$/.exec(policy.base ?? DEFAULT_BASE) ?? [];
  const heads = numbers.map((number) => `pull/${String(number)}/head`);
  return ["git fetch", remote, ...(branch === undefined ? [] : [branch]), ...heads].join(" ");
}

function evidenceGaps(
  pull: OpenPull,
  { state }: QueueEvidence,
  head: HeadJudgement | undefined,
  policy: Policy,
): string[] {
  if (pull.evidence.state === "invalid") {
    return [`the evidence is invalid: ${pull.evidence.problem}`];
  }
  const gap = EVIDENCE_GAPS[state];
  if (head !== undefined) {
    const problems = head.problems.map(({ text }) => text);
    if (state === "none") return [...(gap === undefined ? [] : [gap]), ...problems];
    const unread = state === "invalid" && problems.length === 0;
    return unread ? ["this clone does not hold the evidence GitHub shows at this head"] : problems;
  }
  const fetch = `this clone lacks the head, so its evidence was not compared: ${fetchHeadsCommand([pull.number], policy)}`;
  return [...(gap === undefined ? [] : [gap]), ...(state === "none" ? [] : [fetch])];
}

const GROUP_CHECKS: readonly string[] = GATE_GROUPS.map(gateGroupName);

/** Conclusions that neither passed nor failed: they say nothing about the change. */
const SILENT: readonly OpenCheck["conclusion"][] = ["neutral", "skipped"];

const isRed = ({ conclusion }: OpenCheck) =>
  conclusion !== null && conclusion !== "success" && !SILENT.includes(conclusion);

/** `name (1 of 4 failed)` or `name (timed out)`. */
function redText({ name, conclusion, counts }: OpenCheck): string {
  const why =
    counts === null || counts.passed === counts.total
      ? String(conclusion).replaceAll("_", " ")
      : `${String(counts.total - counts.passed)} of ${String(counts.total)} failed`;
  return `${name} (${why})`;
}

/**
 * Why the checks at the head do not carry a judgement. A skipped job of a repository's own is
 * left out, since workflows skip by design; a neutral one, and an `aletha/*` group that did not
 * run, judged nothing.
 */
function checkGaps(checks: readonly OpenCheck[]): string[] {
  const names = (wanted: (check: OpenCheck) => boolean) => [
    ...new Set(checks.filter(wanted).map(({ name }) => name)),
  ];
  const pending = names(({ conclusion }) => conclusion === null);
  const silent = names(
    ({ name, conclusion }) =>
      conclusion === "neutral" || (conclusion === "skipped" && GROUP_CHECKS.includes(name)),
  );
  const red = checks.filter(isRed).map(redText);
  const green = checks.some(({ conclusion }) => conclusion === "success");
  return [
    ...(red.length === 0 ? [] : [`red: ${few(red)}`]),
    ...(pending.length === 0 ? [] : [`not finished: ${few(pending)}`]),
    ...(silent.length === 0 ? [] : [`judged nothing: ${few(silent)}`]),
    ...(green ? [] : ["no check passed at this head"]),
  ];
}

function pathGaps(pull: OpenPull, head: HeadJudgement | undefined, policy: Policy): string[] {
  const never = neverAutomaticFiles(pathsOf(pull, head), policy);
  if (never.length === 0) return [];
  return [`needs a look at the diff: ${few(never.map(({ file }) => file))}`];
}

/** GitHub names the branch of its Revert button so. */
const REVERT_BRANCH = /^revert-\d+-/;

/** Why `pull` holds up the main line: it takes a change back, or others are built on its branch. */
function blocksOf(pull: OpenPull, { pulls, defaultBranch }: OpenSnapshot): string | null {
  if (pull.base === defaultBranch && REVERT_BRANCH.test(pull.headBranch)) {
    return `takes a change on ${defaultBranch} back`;
  }
  const built = pulls.filter(
    ({ number, base }) => base === pull.headBranch && number !== pull.number,
  );
  return built.length === 0 || pull.headBranch === defaultBranch
    ? null
    : `${few(built.map(({ number }) => `#${String(number)}`))} waits for it`;
}

/** Evidence its author has to repair before anyone else can use it. */
const FOR_AUTHOR: readonly EvidenceState[] = ["invalid", "failed", "incomplete", "stale"];

function itemOf(pull: OpenPull, input: ReviewQueueInput): QueueItem | null {
  const head = input.heads?.get(pull.number);
  const reasons = reasonsOf(pull, head, input);
  if (pull.draft || reasons.length === 0) return null;
  const evidence = evidenceOf(pull, head);
  const redChecks = pull.checks.filter(isRed).map(redText);
  const requested = reasons.some(({ kind }) => kind === "change-requested");
  const forAuthor = requested || redChecks.length > 0 || FOR_AUTHOR.includes(evidence.state);
  const opened = Date.parse(`${pull.createdAt.slice(0, 10)}T00:00:00Z`);
  const days = Math.round((Date.parse(`${input.on}T00:00:00Z`) - opened) / 86_400_000);
  return {
    number: pull.number,
    title: pull.title,
    url: pullUrl(input.open, pull.number),
    headSha: pull.headSha,
    author: pull.author,
    ageDays: Math.max(0, days),
    waitsFor: forAuthor ? "author" : "reviewer",
    blocks: blocksOf(pull, input.open),
    reasons,
    evidence,
    redChecks,
    unresolvedThreads: pull.unresolvedThreads,
    missing: [
      ...(requested ? ["a change is requested at this head"] : []),
      ...evidenceGaps(pull, evidence, head, input.policy),
      ...checkGaps(pull.checks),
      ...pathGaps(pull, head, input.policy),
    ],
  };
}

/** What holds up the main line first, then what a reviewer can take, then what waits for authors. */
const tierOf = ({ blocks, waitsFor }: QueueItem) =>
  blocks !== null ? 0 : waitsFor === "reviewer" ? 1 : 2;

/**
 * The open pull requests that wait for a person, in the order to work them: tier (`tierOf`), then
 * the oldest, then the lowest number. Left out: a draft, and one no reason holds for, which merges
 * by itself or has its approval. An approval settles the paths, the level and the ticket's author
 * for the head it was given for; a requested change stays until its reviewer takes it back.
 */
export function reviewQueue(input: ReviewQueueInput): QueueItem[] {
  const opened = new Map(input.open.pulls.map(({ number, createdAt }) => [number, createdAt]));
  const time = ({ number }: QueueItem) => Date.parse(opened.get(number) ?? "");
  return input.open.pulls
    .flatMap((pull) => itemOf(pull, input) ?? [])
    .sort((a, b) => tierOf(a) - tierOf(b) || time(a) - time(b) || a.number - b.number);
}
