import { withEntry } from "./factory-issue.ts";
import type { Journal } from "./factory-issue.ts";
import { printable } from "./policy.ts";
import type { MainChange } from "./revert-decision.ts";

// F-2: what the revert writes for people (docs/architecture/factory.md, "The revert command"). Only
// step ids, commits, numbers and links; the one text of a commit is its subject in a title. Pure.

export const MAIN_RED_LABEL = "main-red";
const MAIN_RED_MARKER = "<!-- aletha:main-red -->";
const TITLE_MAX = 150;
/** Minutes from the first red result to the merged revert (PRD, F-2). */
export const REVERT_MINUTES = 10;

/** How the branches of the factory's reverts begin: `factory merge` leaves them alone. */
export const REVERT_BRANCHES = "aletha/revert-";

/** The branch of the revert of `commit`; one per commit, never pushed over. */
export const revertBranch = (commit: string) => `${REVERT_BRANCHES}${commit.slice(0, 7)}`;

/** What GitHub reads in a commit message as "start no workflow". */
const SKIP = /\[(skip ci|ci skip|no ci|skip actions|actions skip)\]/gi;

/** `Revert "<subject>"`, on one line, and without the words that would keep its checks from running. */
export function revertTitle(subject: string): string {
  const line = printable(subject).replaceAll(SKIP, "($1)");
  return `Revert "${line.length <= TITLE_MAX ? line : `${line.slice(0, TITLE_MAX - 1)}…`}"`;
}

/** The body line K-2 finds the reverted commit by (`revertTarget`). */
export const revertsLine = (commit: string) => `This reverts commit ${commit}.`;

/** What was measured, and where its log is. */
export interface RedResult {
  readonly commit: string;
  readonly failed: readonly string[];
  readonly logUrl: string | null;
}

/** Steps listed; the rest is counted. */
const LISTED = 20;

const steps = (failed: readonly string[]) => [
  ...failed.slice(0, LISTED).map((id) => `- \`${id}\``),
  ...(failed.length > LISTED ? [`- and ${String(failed.length - LISTED)} more`] : []),
];

const failedList = ({ failed, logUrl }: RedResult): string[] => [
  ...(failed.length === 0 ? [] : ["Failed twice:", "", ...steps(failed), ""]),
  ...(logUrl === null ? [] : [`Log: ${logUrl}`, ""]),
];

/** The body of the revert's pull request. `workflowToken`: its checks wait for a person. */
export function revertPullBody(
  change: Pick<MainChange, "commit" | "pr">,
  red: RedResult,
  workflowToken: boolean,
): string {
  return [
    revertsLine(change.commit),
    "",
    `Reverts #${String(change.pr)}, the first change after the last green one. The main line is red at ${red.commit}.`,
    "",
    ...failedList(red),
    ...(workflowToken
      ? [
          "This pull request was opened with `GITHUB_TOKEN`, so GitHub holds its checks back: a person has",
          "to press **Approve workflows to run**, and to merge it.",
          "",
        ]
      : []),
    "Opened by `aletha factory revert`.",
    "",
  ].join("\n");
}

export interface MainRed {
  readonly red: RedResult;
  /** Why a person decides. */
  readonly reasons: readonly string[];
  readonly candidates: readonly Pick<MainChange, "commit" | "pr">[];
  /** The open pull request of the revert, null for none. */
  readonly pull: number | null;
  /** The revert's branch once it is pushed, null before. */
  readonly branch: string | null;
}

function whatToDo({ pull, branch }: MainRed): string {
  if (pull !== null) {
    // The branch is how a later run knows that this was said.
    const from = branch === null ? "" : ` from \`${branch}\``;
    return `What to do: look at the revert #${String(pull)}${from}; approve its workflows if they wait, then merge or close it.`;
  }
  if (branch !== null) {
    return `What to do: the revert is on the branch \`${branch}\`; open and merge its pull request, or delete it.`;
  }
  return "What to do: fix it forward, or revert the change that caused it with a pull request.";
}

/** The one issue for a person: what is wrong with the main line and what to do, one entry per event. */
export function mainRedNotice(found: MainRed): Journal {
  const { red, reasons, candidates } = found;
  const entry = [
    `The main line needs a person at ${red.commit}:`,
    "",
    ...reasons.map((reason) => `- ${reason}`),
    "",
    ...failedList(red),
    ...(candidates.length === 0
      ? []
      : [
          "Changes to look at, oldest first:",
          "",
          ...candidates.map(
            ({ commit, pr }) => `- ${pr === null ? "" : `#${String(pr)} `}${commit}`,
          ),
          "",
        ]),
    whatToDo(found),
  ].join("\n");
  const frame = {
    marker: MAIN_RED_MARKER,
    intro: "What `aletha factory revert` left for a person, oldest first.",
    end: "Close this issue when the main line is green again and every revert named here is settled.",
  };
  return {
    title: "The main line needs a person",
    body: (open) => withEntry(frame, entry, open),
  };
}

export const isMainRedNotice = (body: string): boolean => body.startsWith(MAIN_RED_MARKER);

/** The comment that hands the change back to its author; its first line is its key. */
export function handBackComment(
  change: Pick<MainChange, "commit">,
  red: RedResult,
  back: {
    readonly pull: number;
    readonly author: string | null;
    readonly issues: readonly number[];
  },
): string {
  const { pull, author, issues } = back;
  const who = author === null ? "" : `@${author} `;
  const tickets = issues.map((issue) => `#${String(issue)}`).join(", ");
  return [
    `<!-- aletha:reverted ${change.commit} -->`,
    `${who}this change was reverted by #${String(pull)}: the main line was red after its merge.`,
    "",
    ...failedList(red),
    "Before it lands again: reproduce the failure, fix it, and add a proof that fails without the fix.",
    ...(issues.length === 0 ? [] : [`The work is open again: ${tickets}.`]),
    "",
  ].join("\n");
}
